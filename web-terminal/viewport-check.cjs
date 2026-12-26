// Run with Playwright, optionally setting BROWSER_PATH. No live HC access.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = path.resolve(__dirname, '../tunnel/internal/desktop/ui');
const host = path.resolve(__dirname, 'fixtures/legacy-host.js');
const load = file => fs.readFileSync(path.join(ui, file), 'utf8');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.BROWSER_PATH, headless:true});
  try {
    const page = await browser.newPage({viewport:{width:361,height:713}, isMobile:true, hasTouch:true});
    const errors = [];
    const inputs = [], sizes=[];
    async function shot(page,name){
      if(!process.env.AMBER_NAV_SHOTS)return;
      await page.waitForTimeout(240);
      await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,name+'.png'),scale:'css'});
    }
    async function connect(page) {
      let state='live',failOnce=true,attempts=0;
      page.on('pageerror', e => errors.push(e.message));
      page.setDefaultTimeout(4000);
      await page.route('http://localhost/**', route => {
        const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
        if (file === 'amber.svg')return route.fulfill({contentType:'image/svg+xml',body:load(file)});
        if (file === 'ghostty-vt.wasm') return route.fulfill({path:path.join(ui,file),contentType:'application/wasm'});
        if (file === 'api') return route.fulfill({json:[{Address:'t1', Created:1, State:state, Program:'shell'}]});
        if (file === 'surface') return route.fulfill({contentType:'text/html',
          body:load('surface.html')});
        if (file.endsWith('.css')) return route.fulfill({contentType:'text/css',
          body:load(file).replace(/[0-9.]+dvh/g, '0px')});
        if (file.endsWith('.js')) return route.fulfill({contentType:'text/javascript', body:load(file)});
        if (file === 'index.html') return route.fulfill({contentType:'text/html',body:load(file)});
        return route.fulfill({status:204});
      });
      await page.routeWebSocket('**/events', () => {});
      await page.routeWebSocket('**/attach', socket => {
        socket.onMessage(msg => {
          if (typeof msg !== 'string') inputs.push(msg);
          else if (JSON.parse(msg).op==='size')sizes.push(JSON.parse(msg));
          else if (JSON.parse(msg).address) {
            attempts++;
            if(failOnce){failOnce=false;socket.close({code:4004,reason:'attach failed'});return}
            socket.send(JSON.stringify('ready'));
          }
        });
      });
      await page.goto('http://localhost/');
      await page.waitForSelector('#recents .recent');
      if(await page.locator('#spacePicker').isVisible()){
        assert.ok(await page.locator('main > header').isHidden());
        assert.ok(await page.locator('main > footer').isHidden());
        assert.equal(await page.locator('#homeSignal').innerText(),'已同步');
        assert.ok((await page.locator('.recent').first().boundingBox()).y<190);
        await page.tap('#spacePicker');
        await page.waitForSelector('aside');
        await page.tap('#collapse');
        await page.tap('#homeSearch');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'filter');
        await page.tap('#clear');
        await page.tap('#collapse');
        await page.tap('#create');
        await page.waitForSelector('#dialog[open]');
        await page.tap('#cancel');
        await page.tap('.homeEdit');
        await page.waitForSelector('#tabMenu[open]');
        assert.equal(await page.locator('#tabMenu input,#tabMenu select').count(),0);
        await page.tap('#menuDismiss');
        await page.tap('#recents .recent');
      }else{
        const row=page.locator('#recents .recent').first();
        const box=await row.boundingBox();
        await page.mouse.move(box.x+64,box.y+26);
        await page.mouse.down();
        state='working';
        await page.evaluate(()=>refresh());
        await page.waitForFunction(()=>rows[0].State==='working');
        await page.mouse.up();
      }
      await page.waitForSelector('#notice button');
      assert.match(await page.innerText('#notice'),/HC 未能接入 t1/);
      assert.equal(attempts,1);
      await page.getByRole('button',{name:'重新连接',exact:true}).click();
      await page.waitForFunction(() => active?.active());
      assert.equal(attempts,2);
      if(!await page.evaluate(()=>touchMode)){
        await page.click('#overview');
        await page.locator('#tabs .tab button').first().click();
        await page.waitForFunction(()=>active?.active());
        assert.equal(attempts,2,'returning from the workspace must reuse the attachment');
      }
      await page.waitForFunction(() => active?.active());
    }
    await connect(page);
    const stage = page.locator('#stage');
    const frame = page.locator('#stage iframe');
    await frame.waitFor();
    assert.equal((await page.locator('main>header').boundingBox()).height,42);
    for(const selector of ['#toggle','#copyTerminal','.tab.active .tabTarget']){
      const box=await page.locator(selector).boundingBox();
      assert.ok(box.width>=36&&box.height>=36,selector+' actual touch target '+JSON.stringify(box));
    }
    await page.setViewportSize({width:320,height:568});
    const copyBox=await page.locator('#copyTerminal').boundingBox();
    assert.ok(copyBox.x>=0&&copyBox.x+copyBox.width<=320,'copy remains on screen at 320px');
    const tabScroll=await page.locator('#tabs').evaluate(el=>{
      const original=[...el.children];
      for(let i=0;i<6;i++){
        const clone=original[0].cloneNode(true);clone.classList.remove('active');el.append(clone);
      }
      const clones=[...el.children].slice(original.length);
      const overflow=el.scrollWidth>el.clientWidth;
      el.scrollLeft=el.scrollWidth;
      const scrollLeft=el.scrollLeft;
      for(const clone of clones)clone.remove();
      el.scrollLeft=0;
      return {overflow,scrollLeft};
    });
    assert.ok(tabScroll.overflow&&tabScroll.scrollLeft>0,'320px tabs scroll horizontally');
    await page.setViewportSize({width:361,height:713});
    async function check(height) {
      await page.waitForFunction(h => document.body.clientHeight === h, height);
      const box = await stage.boundingBox();
      assert.ok(box.height > height - 110);
      assert.deepEqual(await frame.boundingBox(), box);
      assert.ok(await page.locator('#keyStrip').isHidden());
      assert.ok(await page.locator('#keysToggle').isHidden());
      assert.ok(box.height >= height - 44);
      assert.match(await page.locator('.tabTarget').getAttribute('aria-label'), /t1/);
    }
    await check(713);
    async function testDrawer(p,mode) {
      const touch=mode!=='desktop';
      const click=selector=>touch?p.tap(selector):p.click(selector);
      await p.waitForTimeout(220);
      const screen=p.locator('#stage iframe');
      const grid=()=>p.locator('#dims').textContent();
      const before=await screen.boundingBox(),dims=await grid();
      const previous=await p.evaluateHandle(()=>active);
      sizes.length=0;
      if(touch){
        assert.ok(await p.evaluate(()=>window.amberWorkspace('files')));
        await p.waitForSelector('#files[open]');
        assert.ok(await p.evaluate(()=>window.amberWorkspace('terminal')));
        await p.waitForSelector('#files',{state:'hidden'});
        assert.equal(await p.evaluate(()=>window.amberWorkspace('back')),false);
        await click('#toggle');
        assert.ok(await p.evaluate(()=>window.amberWorkspace('back')));
        await p.waitForSelector('#drawer',{state:'hidden'});
        assert.ok(await p.evaluate(a=>a===active&&a.active(),previous));
        assert.deepEqual(sizes,[]);
      }
      await click('#toggle');
      await p.waitForSelector('#drawer[open]');
      await p.waitForTimeout(230);
      if(touch){
        for(const selector of ['#newSpace','.row.active .edit','.section .expand']){
          const box=await p.locator('#drawer '+selector).boundingBox();
          assert.ok(box.width>=36&&box.height>=36,'drawer '+selector+' actual touch target '+JSON.stringify(box));
        }
      }
      assert.ok(await p.locator('#sidebarResize').isHidden());
      assert.deepEqual(await screen.boundingBox(),before);
      assert.equal(await grid(),dims);
      await shot(p,mode+'-drawer');
      if(touch)await p.touchscreen.tap(p.viewportSize().width-5,90);
      else await p.keyboard.press('Escape');
      await p.waitForSelector('#drawer',{state:'hidden'});
      await click('#toggle');
      await click('#spaces .row.active button:first-child');
      await p.waitForSelector('#drawer',{state:'hidden'});
      await click('#toggle');
      await click('#preferencesBtn');
      await p.waitForSelector('#preferences[open]');
      await shot(p,mode+'-settings');
      const saveBox=await p.locator('#applyPrefs').boundingBox();
      assert.ok(saveBox.y+saveBox.height<=p.viewportSize().height);
      assert.equal(await p.locator('#preferences').evaluate(el=>el.scrollHeight<=el.clientHeight),true);
      assert.equal(await p.locator('#font').textContent(),touch?'10':'14');
      await click('#larger');await click('#larger');
      assert.equal(await p.locator('#font').textContent(),touch?'12':'16');
      await click('#keyPrefs');
      await p.waitForSelector('#preferences[open] #keyPanel');
      assert.equal(await p.locator('dialog[open]').count(),1);
      assert.ok(await p.locator('#sheet').isHidden());
      await click('#appearancePrefs');
      assert.equal(await p.locator('#font').textContent(),touch?'12':'16');
      await click('#cancelPrefs');
      await p.waitForTimeout(160);
      assert.equal(await p.evaluate(()=>fontSize()),touch?10:14);
      assert.equal(await p.evaluate(old=>active===old&&active.active(),previous),true);
      await previous.dispose();
      assert.deepEqual(await screen.boundingBox(),before);
      assert.equal(await grid(),dims);
      assert.deepEqual(sizes,[]);
      console.log(mode,dims,'drawer + settings: no resize or reattach');
    }
    await page.emulateMedia({colorScheme:'dark'});
    await testDrawer(page,'phone');
    await page.setViewportSize({width:844,height:390});
    await testDrawer(page,'landscape');
    await page.tap('#toggle');
    await page.tap('#preferencesBtn');
    await page.tap('#larger');
    await page.tap('#applyPrefs');
    await page.waitForTimeout(180);
    assert.equal(sizes.length,1);
    assert.equal(await page.evaluate(()=>read('layout',{}).touchFont),11);
    await page.tap('#toggle');
    await page.tap('#preferencesBtn');
    await page.tap('#defaultSize');
    await page.tap('#applyPrefs');
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(()=>fontSize()),10);
    await page.setViewportSize({width:361,height:713});
    await check(713);await page.waitForTimeout(180);
    const stageHeight = (await stage.boundingBox()).height;
    const terminal = page.frameLocator('#stage iframe');
    // A real touch gesture on the inline graphic must not reach the IME,
    // hidden editor, double-tap handler, or a mouse-aware TUI.
    await page.waitForFunction(()=>active?.active());
    await page.evaluate(()=>active.frame.contentWindow.receive(new TextEncoder().encode(
      '\x1b[?1000h\x1b[?1006h\x1b[3;4H\x1b_Ga=T,f=24,i=8,c=6,r=3,C=1,s=1,v=1,q=2;AP8A\x1b\\')));
    const tile=terminal.locator('.kitty-graphics canvas');
    await tile.waitFor();
    const imgBox=await tile.boundingBox();
    await page.touchscreen.tap(imgBox.x+4,imgBox.y+4);
    const preview=terminal.locator('#kitty-preview');
    await preview.waitFor();
    const fit=await preview.locator('canvas').boundingBox();
    assert.equal(fit.width,1);
    assert.match(await preview.locator('span').textContent(),/终端小图/);
    await preview.locator('[aria-label="放大"]').tap();
    assert.ok((await preview.locator('canvas').boundingBox()).width>fit.width);
    assert.ok(await page.evaluate(()=>active.frame.contentWindow.dismissKeyPanel()));
    await preview.waitFor({state:'detached'});
    assert.equal(await terminal.locator('#direct').getAttribute('aria-pressed'),'false');
    assert.deepEqual(inputs,[]);
    await page.evaluate(()=>active.frame.contentWindow.receive(new TextEncoder().encode(
      '\x1b_Ga=d,d=A;\x1b\\\x1b[?1000l\x1b[?1006l')));
    // Touch the lower part of the key so a synthetic compatibility click
    // would land on the newly visible container just outside the textarea.
    await terminal.locator('#grip').tap();
    await page.waitForTimeout(250);
    await terminal.locator('#draft').tap({position:{x:30,y:43}});
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'draftText');
    await page.fill('#draftText', 'pending');
    assert.ok(await page.locator('#compose').isVisible());
    assert.equal((await stage.boundingBox()).height, stageHeight);
    const anchor = (await page.locator('#tools').boundingBox()).y;
    await page.setViewportSize({width:361,height:410});
    await check(410);
    assert.equal((await page.locator('#tools').boundingBox()).y, anchor);
    assert.equal(await page.inputValue('#draftText'), 'pending');
    await page.tap('#discard');
    assert.ok(await page.locator('#tools').isHidden());
    await page.addScriptTag({path:host});
    await page.waitForSelector('html[data-amber-active=true]');
    await page.setViewportSize({width:361,height:713});
    await check(713);
    await terminal.locator('#grip').tap();
    await terminal.locator('#direct').waitFor();
    const layer=terminal.locator('#layer');
    await page.waitForTimeout(250);
    const shift=terminal.locator('#main #shift');
    const left=terminal.locator('#main [data-key=left]');
    const bounds=await layer.boundingBox();
    await shot(page,'dock');
    await shift.tap();
    assert.equal(await shift.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await layer.boundingBox(),bounds);
    await shot(page,'dock-shift');
    await left.tap();
    assert.equal(await shift.getAttribute('aria-pressed'),'false');
    assert.ok(await terminal.locator('#edit').isHidden());
    await left.tap();
    await page.waitForTimeout(100);
    assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x1b[1;2D','\x1b[D']);
    const x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.waitForTimeout(390);
    await page.mouse.move(x,y-50);
    await page.mouse.up();
    assert.ok((await layer.boundingBox()).y < bounds.y-35);
    assert.ok(await page.locator('#sheet').isHidden());
    await layer.tap();
    await terminal.getByRole('button',{name:'常用快捷操作'}).tap();
    await page.waitForSelector('#sheet[open]');
    await page.waitForTimeout(120);
    assert.deepEqual(inputs,[]);
    assert.equal(await terminal.locator('#grip').getAttribute('aria-expanded'),'false');
    assert.ok(await page.locator('#keyBody [data-code=history]').isVisible());
    assert.equal(await page.locator('#sheet #manageKeys').count(),0);
    await page.tap('#closeKeys');
    assert.ok(await page.locator('#sheet').isHidden());
    await page.tap('#toggle');
    await page.tap('#preferencesBtn');
    await page.tap('#keyPrefs');
    await page.waitForSelector('#preferences[open] #keyPanel');
    await page.tap('#cancelPrefs');
    await terminal.locator('#grip').tap();
    await terminal.locator('#direct').tap();
    assert.equal(await terminal.locator('#direct').getAttribute('aria-pressed'),'true');
    assert.ok(await page.locator('#sheet').isHidden());
    const desktop=await browser.newPage({viewport:{width:1160,height:760},deviceScaleFactor:1.5});
    await connect(desktop);
    assert.equal(await desktop.locator('#keysToggle,#keyStrip,#imageTray').count(),0);
    // Read the painted cursor pixels independently of the IME anchor. The
    // backing canvas can have a different scale from the CSS grid.
    const frameEl=desktop.frameLocator('#stage iframe');
    const editor=frameEl.locator('#term textarea');
    const canvas=frameEl.locator('#term canvas');
    // No browser chrome in headless mode. Verify that reload remains
    // uncancelled and no text reaches the terminal, even with Shift.
    await editor.focus();
    const defaults=await editor.evaluate(el=>[false,true].map(shiftKey=>
      el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,
        code:'KeyR',key:shiftKey?'R':'r',metaKey:true,shiftKey}))));
    assert.deepEqual(defaults,[true,true]);
    await desktop.keyboard.press('Meta+Shift+r');
    await desktop.keyboard.press('Meta+r');
    await desktop.keyboard.press('Control+r');
    await desktop.keyboard.press('Control+Shift+r');
    await desktop.keyboard.press('r');
    await desktop.keyboard.press('Meta+k');
    await desktop.waitForSelector('#filter:focus');
    await desktop.click('#clear');
    await desktop.waitForTimeout(80);
    assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x12','\x12','r']);
    async function output(data){
      await desktop.evaluate(text=>active.frame.contentWindow.receive(new TextEncoder().encode(text)), data);
    }
    async function checkIME(label){
      await desktop.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      const [caret,box,block]=await Promise.all([editor.boundingBox(),canvas.boundingBox(),canvas.evaluate(c=>{
        const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let left=c.width,top=c.height,bottom=0;
        for(let i=0;i<data.length;i+=4){
          if(data[i]!==255||data[i+1]!==194||data[i+2]!==132)continue;
          const y=Math.floor(i/4/c.width);
          left=Math.min(left,i/4%c.width);top=Math.min(top,y);bottom=Math.max(bottom,y+1);
        }
        return {x:left/c.width,y:top/c.height,bottom:bottom/c.height};
      })]);
      assert.ok(block.y<block.bottom,label+' missing cursor');
      const delta=[caret.x-box.x-block.x*box.width,caret.y-box.y-block.y*box.height,
        caret.y+caret.height-box.y-block.bottom*box.height];
      console.log(label,'anchor offset (x, top, bottom)',delta.map(Math.round));
      assert.ok(delta.every(d=>Math.abs(d)<=1),label+' IME position '+delta);
    }
    await output('\x1b[2J\x1b[26;57H');
    await checkIME('lower row');
    await output('\x1b[26;9H中文');
    await checkIME('same row, wide characters');
    await shot(desktop,'pinned');
    const nav=desktop.locator('#navigation'),divider=desktop.locator('#sidebarResize');
    const navWidth=async()=>Math.round((await nav.boundingBox()).width);
    const saved=()=>desktop.evaluate(()=>read('layout',{}).sidebarWidth);
    const startWidth=await navWidth();
    const sameTab=await desktop.evaluateHandle(()=>active);
    const initialGrid=await canvas.boundingBox();
    const startDrag=async x=>{
      const b=await divider.boundingBox();
      await desktop.mouse.move(b.x+b.width/2,260);
      await desktop.mouse.down();
      await desktop.mouse.move(x,260,{steps:12});
      await desktop.waitForTimeout(150);
    };
    assert.ok(await divider.isVisible());
    sizes.length=0;
    await startDrag(397);
    assert.equal(await navWidth(),startWidth);
    assert.deepEqual(await canvas.boundingBox(),initialGrid);
    assert.equal(await divider.getAttribute('data-width'),'397 px');
    assert.deepEqual(sizes,[]);
    await shot(desktop,'resize');
    await desktop.mouse.up();
    await desktop.waitForTimeout(220);
    assert.equal(await navWidth(),397);
    assert.equal(await saved(),397);
    assert.equal(sizes.length,1,'only one resize after pointer release');
    assert.equal((await canvas.boundingBox()).x-initialGrid.x,397-startWidth);
    sizes.length=0;
    await startDrag(120);
    assert.equal(await divider.getAttribute('data-width'),'200 px');
    await desktop.keyboard.press('Escape');
    await desktop.mouse.up();
    await desktop.waitForTimeout(120);
    assert.equal(await navWidth(),397);
    assert.equal(await saved(),397);
    assert.deepEqual(sizes,[]);
    await desktop.click('#collapse');
    assert.ok(await nav.isHidden());
    await desktop.click('#toggle');
    assert.ok(await desktop.locator('body.pinned>aside').isVisible());
    assert.ok(await desktop.locator('#drawer').isHidden());
    assert.equal(await navWidth(),397);
    await desktop.setViewportSize({width:800,height:740});
    await desktop.waitForFunction(()=>get('navigation').offsetWidth===320);
    assert.equal(await navWidth(),320);
    assert.equal(await saved(),397);
    await desktop.setViewportSize({width:700,height:740});
    await testDrawer(desktop,'desktop');
    await desktop.setViewportSize({width:1160,height:760});
    await desktop.waitForTimeout(140);
    assert.equal(await navWidth(),397);
    await divider.press('ArrowRight');
    assert.equal(await saved(),405);
    await divider.press('End');
    assert.equal(await navWidth(),520);
    await divider.press('Home');
    assert.equal(await navWidth(),200);
    await divider.dblclick();
    assert.equal(await saved(),undefined);
    assert.equal(await navWidth(),startWidth);
    await desktop.waitForTimeout(180);
    assert.equal(await desktop.evaluate(old=>active===old&&active.active(),sameTab),true);
    await sameTab.dispose();
    assert.deepEqual(inputs,[]);
    console.log('PASS fixed desktop, single HC resize on release, Esc, width memory, responsive limits, arrow keys and double-click reset');
    assert.equal(await desktop.locator('main header #zoom').count(),0);
    sizes.length=0;
    await desktop.click('#preferencesBtn');
    await desktop.click('#larger');
    await desktop.click('#larger');
    await desktop.click('#smaller');
    assert.deepEqual(sizes,[]);
    await desktop.click('#applyPrefs');
    await desktop.waitForTimeout(200);
    assert.equal(sizes.length,1);
    assert.equal(await desktop.evaluate(()=>read('layout',{}).font),15);
    await desktop.click('#collapse');
    await desktop.waitForTimeout(180);
    await output('\x1b[2J\x1b[20;42H');
    await checkIME('font and sidebar');
    await canvas.click({button:'right',position:{x:24,y:28}});
    await desktop.waitForTimeout(40);
    await canvas.click({position:{x:24,y:28}});
    await checkIME('after context menu');
    // Match a full-screen HC paint. Keep the hidden IME focused while
    // wheeling directly over its cursor row. No synthetic arrow keys.
    await output('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1007l\x1b[5;10H');
    await editor.focus();
    await checkIME('full-screen application');
    const imeBox=await editor.boundingBox();
    await desktop.mouse.move(imeBox.x+4,imeBox.y+5);
    for(const [delta,code] of [[-120,64],[120,65]]){
      await desktop.mouse.wheel(0,delta);
      await desktop.waitForTimeout(100);
      const report=inputs.splice(0).map(b=>b.toString()).join('');
      const unit='\x1b[<'+code+';10;5M';
      assert.ok(report.length>0&&report.length<=4*unit.length&&report.split(unit).every(s=>!s),JSON.stringify(report));
    }
    await output('\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l');
    await desktop.mouse.wheel(0,-120);
    await frameEl.locator('#hint').waitFor();
    assert.deepEqual(inputs,[]);
    await output('\x1b[?1049l');
    await output('row\r\n'.repeat(70));
    await canvas.hover();
    await desktop.mouse.wheel(0,-360);
    await frameEl.locator('#latest').waitFor();
    await editor.focus();
    const session=await desktop.context().newCDPSession(desktop);
    const composition=async(text,caret=text.length)=>{
      await session.send('Input.imeSetComposition',{text,selectionStart:caret,selectionEnd:caret});
    };
    const checkPreedit=async(text,caret=text.length)=>{
      const state=await editor.evaluate(el=>{
        const s=getComputedStyle(el),r=el.getBoundingClientRect();
        const pane=el.closest('#term').getBoundingClientRect();
        return {value:el.value.replace(/^\u200b/,''),caret:el.selectionEnd-(el.value.startsWith('\u200b')?1:0),
          visible:s.opacity==='1'&&Number(s.zIndex)>0&&s.color!==s.backgroundColor,
          inBounds:r.x>=pane.x-1&&r.right<=pane.right+1&&r.top>=pane.top-1&&r.bottom<=pane.bottom+1,
          scroll:[el.scrollLeft,el.scrollTop],hit:s.pointerEvents};
      });
      assert.deepEqual(state,{value:text,caret,visible:true,inBounds:true,scroll:[0,0],hit:'none'});
      assert.deepEqual(inputs,[]);
    };
    const checkHidden=async()=>{
      assert.ok(await editor.evaluate(el=>!el.hasAttribute('data-preedit')&&getComputedStyle(el).opacity==='0'));
    };
    await composition('zhongwen');
    await frameEl.locator('#latest').waitFor({state:'hidden'});
    await checkIME('composition from scrollback');
    await checkPreedit('zhongwen');
    await composition('中 wen',3);
    await checkPreedit('中 wen',3);
    await composition('中 we');
    await checkPreedit('中 we');
    await session.send('Input.insertText',{text:'中文'});
    await desktop.waitForTimeout(100);
    assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['中文']);
    await checkHidden();
    await desktop.setViewportSize({width:980,height:625});
    await desktop.waitForTimeout(180);
    await output('\x1b[2J\x1b[999;999H');
    await checkIME('bottom right after resize');
    await composition('shurufaceshi');
    await checkPreedit('shurufaceshi');
    await composition('');
    await checkHidden();
    assert.deepEqual(inputs,[]);
    await checkIME('anchor restored after cancellation');
    await output('\x1b[2J\x1b[6;4H\x1b[38;5;108m~/Amber\x1b[0m  ❯  echo ');
    await composition('zhongwen');
    await checkPreedit('zhongwen');
    await checkIME('inline preedit');
    if(process.env.AMBER_NAV_SHOTS){
      const rect=await editor.boundingBox();
      await desktop.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,'preedit.png'),
        clip:{x:rect.x-196,y:rect.y-41,width:460,height:100}});
    }
    await composition('');
    await checkHidden();
    assert.deepEqual(inputs,[]);
    console.log('PASS desktop native preedit, mixed selection, editing, commit once, right edge, cancel and anchor');
    const grip=frameEl.locator('#grip');
    const dims=await canvas.boundingBox();
    const old=await grip.boundingBox();
    await desktop.mouse.move(old.x+23,old.y+23);
    await desktop.mouse.down();
    await desktop.mouse.move(old.x+23,old.y-42,{steps:6});
    await desktop.mouse.up();
    assert.ok((await grip.boundingBox()).y<old.y-50);
    assert.equal(await grip.getAttribute('aria-expanded'),'false');
    await grip.click();
    await frameEl.locator('#main #shift').waitFor();
    assert.ok(await frameEl.locator('#mouse').isHidden());
    assert.ok(await frameEl.locator('#direct').isHidden());
    assert.ok(await frameEl.locator('[data-code=clip]').isVisible());
    assert.deepEqual(await canvas.boundingBox(),dims);
    await frameEl.locator('#ctrl').click();
    await desktop.keyboard.press('c');
    await desktop.waitForTimeout(100);
    assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x03']);
    await frameEl.locator('#layer').click();
    await frameEl.locator('#keyActions').click();
    await desktop.waitForSelector('#sheet[open]');
    assert.equal(await grip.getAttribute('aria-expanded'),'false');
    await desktop.click('#closeKeys');
    await grip.click();
    await frameEl.locator('[data-code=reply]').click();
    await desktop.waitForSelector('#sheet[open]');
    await desktop.locator('#keyBody .snippet .option').first().click();
    await desktop.waitForFunction(()=>document.activeElement.id==='draftText');
    assert.equal(await desktop.inputValue('#draftText'),'继续');
    assert.deepEqual(await canvas.boundingBox(),dims);
    await desktop.click('#discard');
    assert.equal(await grip.getAttribute('aria-expanded'),'false');
    await grip.click();
    await desktop.waitForFunction(()=>active.frame.contentDocument.getElementById('dock').dataset.parked==='true',null,{timeout:5500});
    assert.deepEqual(await canvas.boundingBox(),dims);
    assert.deepEqual(inputs, []);
    await desktop.click('#toggle');
    await divider.press('End');
    const preferred=await saved();
    assert.equal(preferred,441);
    // Desktop pinch zoom does not change innerWidth. Pan past where the
    // old toggle lived and verify that the menu is still on screen.
    const attachment=await desktop.evaluateHandle(()=>active);
    await desktop.click('#collapse');
    const scale=pageScaleFactor=>session.send('Emulation.setPageScaleFactor',{pageScaleFactor});
    await scale(1.2);
    await desktop.waitForFunction(()=>document.documentElement.classList.contains('zoomed'));
    // The desktop context has no touch device. Use the horizontal wheel
    // path shared with a trackpad, outside the terminal's scroll handler.
    await desktop.mouse.move(420,20);
    await desktop.mouse.wheel(86,8);
    await desktop.waitForFunction(()=>visualViewport.offsetLeft>42);
    const within=async selector=>desktop.waitForFunction(s=>{
      const r=document.querySelector(s).getBoundingClientRect(),v=visualViewport;
      return r.width>0&&r.left>=v.offsetLeft-1&&r.top>=v.offsetTop-1&&
        r.right<=v.offsetLeft+v.width+1&&r.bottom<=v.offsetTop+v.height+1;
    },selector);
    for(const s of ['#toggle','main>footer','#stage iframe'])await within(s);
    await desktop.evaluate(()=>get('toggle').click());
    await within('#navigation');
    assert.ok(await navWidth()<=338);
    await desktop.evaluate(()=>get('preferencesBtn').click());
    await within('#preferences');
    await desktop.evaluate(()=>get('cancelPrefs').click());
    await scale(1.5);
    await desktop.waitForFunction(()=>get('navigation').parentElement.id==='drawer');
    await within('#toggle');
    await desktop.evaluate(()=>get('toggle').click());
    await within('#drawer');
    await desktop.evaluate(()=>get('collapse').click());
    await scale(1);
    await desktop.waitForFunction(()=>document.body.classList.contains('pinned')&&!document.documentElement.classList.contains('zoomed'));
    assert.equal(await saved(),preferred);
    assert.equal(await navWidth(),preferred);
    assert.ok(await desktop.evaluate(a=>active===a&&active.active(),attachment));
    console.log('PASS desktop pinch, pan, menu, settings, drawer, reset and attachment identity');
    await desktop.reload();
    await desktop.waitForFunction(()=>active?.active());
    assert.ok(await desktop.locator('body.pinned>aside').isVisible());
    assert.equal(await navWidth(),preferred);
    assert.ok(await desktop.locator('#drawer').isHidden());
    console.log('PASS reload restores the saved desktop width and terminal');
    assert.deepEqual(errors, []);
    console.log('PASS Command reload, terminal Ctrl+R, click during HC refresh, failed attach and retry, zero dvh, standalone resize and Amber WebView resize, touch settings, direct input and desktop toolbar');
  } finally {
    await browser.close();
  }
})();
