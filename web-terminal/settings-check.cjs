// Playwright, with a synthetic HC workspace and separate browser contexts.
// No real terminal, browser profile, permission prompt or system clipboard.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
async function check(browser,mode,width,height,touch){
  const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch,colorScheme:'dark'});
  page.setDefaultTimeout(3800);
  const errors=[],inputs=[],licenses=[];
  const release={version:'2.7.15',build:'905',os:'darwin',arch:'arm64',commit:'abcdef123456',
    assets:'a'.repeat(32),config:'/private/deployment',session:'private-session',host:'127.0.0.1'};
  let versionRequests=0,failVersion=false;
  page.on('pageerror',e=>{errors.push(e.message);console.error(mode,e.message)});
  const click=selector=>touch?page.tap(selector):page.click(selector);
  const shot=async tag=>{
    if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,mode+'-'+tag+'.png'),scale:'css'});
  };
  const mock=[{Address:'t10',Created:1234,Group:'Amber',Folder:'/Users/demo/Projects/Amber',Program:'zsh',State:'live'}];
  await page.route('http://localhost/**',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(file==='api')return route.fulfill({json:mock});
    if(file==='updates')return route.fulfill({json:{phase:'idle',current:release.version,auto:false}});
    if(file==='version.json'){
      versionRequests++;
      return failVersion?route.fulfill({status:503}):route.fulfill({json:release});
    }
    if(/^LICENSE-(ghostty|ghostty-web|zstd)$/.test(file)){
      licenses.push(file);
      return route.fulfill({path:path.join(ui,file),contentType:'text/plain'});
    }
    if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
    return route.fulfill({path:path.join(ui,file==='surface'?'surface.html':file)});
  });
  await page.addInitScript(()=>{
    window.alertLog=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=text}});
    class Notice{
      static permission='default';
      static async requestPermission(){return this.permission=window.grant?'granted':'denied'}
      constructor(title,{body}){window.alertLog.push(body)}
    }
    Object.defineProperty(window,'Notification',{value:Notice});
  });
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',ws=>ws.onMessage(m=>{
    if(typeof m==='string'&&JSON.parse(m).address)ws.send(JSON.stringify('ready'));
    else if(typeof m!=='string')inputs.push(m);
  }));
  await page.goto('http://localhost/');
  await click('.recent');
  await page.waitForFunction(()=>active?.active());
  // Exercise Ghostty's actual viewport, not just the value in the dialog.
  const checkWheel=async expected=>{
    await page.waitForFunction(()=>typeof active?.frame.contentWindow.receive==='function');
    const label=await page.evaluate(async()=>{
      const f=active.frame.contentWindow,d=f.document;
      f.receive(new TextEncoder().encode('history\r\n'.repeat(160)));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      const canvas=d.querySelector('#term canvas'),latest=d.getElementById('latest');
      canvas.dispatchEvent(new f.WheelEvent('wheel',{bubbles:true,cancelable:true,
        deltaMode:1,deltaY:-4,clientX:25,clientY:25}));
      const result=latest.hidden?'':latest.textContent;
      latest.click();
      return result;
    });
    assert.equal(label,'↓ 回到底部 · '+expected+' 行');
  };
  await checkWheel(4);
  const open=async()=>{
    if(!await page.locator('#preferencesBtn').isVisible())await click('#toggle');
    await click('#preferencesBtn');
    await page.waitForSelector('#preferences[open]');
    assert.equal(await page.evaluate(()=>document.activeElement.tagName),'BUTTON');
    assert.equal(await page.locator('dialog[open]').count(),1);
  };
  const fits=async()=>{
    const bad=await page.evaluate(()=>['preferences','prefContent','prefNav','keyGroups','keyPreview','customList','prefSearchBox'].filter(id=>{
      const e=get(id);
      return e.clientWidth&&e.scrollWidth>e.clientWidth+1;
    }));
    assert.deepEqual(bad,[]);
    const box=await page.locator('#applyPrefs').boundingBox();
    assert.ok(box.y>=0&&box.y+box.height<=height+1,mode+' footer');
  };
  await open();await fits();await shot('appearance');
  const storage=()=>page.evaluate(()=>JSON.stringify(localStorage));
  const initialStorage=await storage();
  assert.equal(versionRequests,0);
  await page.press('#appearancePrefs','End');
  await page.waitForSelector('#buildRow');
  assert.equal(await page.textContent('#aboutVersion'),'版本 2.7.15');
  assert.equal(await page.textContent('#aboutCommit'),release.commit);
  assert.equal(await page.textContent('#applyPrefs'),'完成');
  assert.equal(await page.isVisible('#defaultSize'),false);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'aboutPrefs');
  assert.deepEqual(licenses,[]);
  await fits();await shot('about');
  await click('#copyVersion');
  assert.equal(await page.evaluate(()=>window.copied),'Amber Web 2.7.15 (build 905) · macOS ARM64 · abcdef123456');
  await click('[data-license="ghostty"] summary');
  await page.waitForFunction(()=>document.querySelector('[data-license="ghostty"] pre')?.textContent.includes('MIT License'));
  await fits();
  assert.deepEqual(licenses,['LICENSE-ghostty']);
  await click('#applyPrefs');assert.equal(await storage(),initialStorage);
  await open();await page.press('#appearancePrefs','ArrowLeft');
  await page.waitForSelector('#buildRow');
  assert.equal(await page.textContent('#aboutVersion'),'版本 2.7.15');
  assert.equal(await page.locator('details[open]').count(),0);
  await page.press('#aboutPrefs','ArrowRight');
  assert.ok(await page.isVisible('#appearancePanel'));
  if(await page.isVisible('#findPref'))await click('#findPref');
  failVersion=true;await page.fill('#prefSearch','构建');
  await click('#prefResults button');
  await page.waitForSelector('#retryVersion');
  assert.ok(!await page.isVisible('#copyVersion'));
  assert.ok(!await page.isVisible('#buildRow'));
  failVersion=false;delete release.commit;release.os='linux';release.arch='amd64';
  await click('#retryVersion');await page.waitForSelector('#buildRow');
  assert.equal(await page.textContent('#aboutPlatform'),'Linux · x86_64');
  assert.ok(!await page.isVisible('#commitRow'));
  await click('#copyVersion');
  assert.equal(await page.evaluate(()=>window.copied),'Amber Web 2.7.15 (build 905) · Linux x86_64');
  assert.equal(versionRequests,4);
  await click('#appearancePrefs');
  await click('[data-choice=mint]');await click('[data-theme=light]');await click('#larger');
  assert.equal(await page.getAttribute('html','data-mode'),'dark');
  assert.equal(await page.getAttribute('#preferences','data-mode'),'light');
  await shot('light');
  await click('#inputPrefs');await fits();
  const speed=()=>page.evaluate(()=>active.frame.contentWindow.amberTerminal.wheelSpeed());
  const touchScroll=()=>page.evaluate(()=>active.frame.contentWindow.amberTerminal.touchScroll());
  const defaults={tuiSpeed:1,historySpeed:1,tuiImmediate:false};
  const tuned={tuiSpeed:1.5,historySpeed:.75,tuiImmediate:true};
  assert.deepEqual(await touchScroll(),defaults);
  assert.equal(await page.isVisible('#touchScrollCard'),touch);
  if(touch){
    await click('#tuiFaster');await click('#immediateRow');await click('#historySlower');
    assert.equal(await page.textContent('#tuiValue'),'1.25×');
    assert.equal(await page.textContent('#historyValue'),'0.75×');
    assert.deepEqual(await touchScroll(),defaults);
  }
  assert.equal(await speed(),1);
  assert.equal(await page.inputValue('#wheelSpeed'),'1');
  await click('#wheelSlower');assert.equal(await page.textContent('#wheelValue'),'0.75×');
  await shot('wheel');
  assert.equal(await speed(),1);
  await click('#attachRow');await click('#addReply');
  await page.locator('#replyFields textarea').last().fill('请运行测试');
  await click('#keyPrefs');
  await fits();await shot('light-keys');
  const pins=()=>page.locator('#keyPreview button').evaluateAll(items=>items.map(b=>b.dataset.code));
  const prev=await pins();
  await click('#keyGroups [data-code=alt]');
  assert.deepEqual(await pins(),prev.concat('alt'));
  await click('#undoKey');assert.deepEqual(await pins(),prev);
  await click('#redoKey');assert.deepEqual(await pins(),prev.concat('alt'));
  await click('#keyPreview [data-code=ctrl]');await click('#pinRight');
  assert.deepEqual((await pins()).slice(0,2),['esc','ctrl']);await fits();
  await click('#pinLeft');await click('#keyPreview [data-code=ctrl]');
  await click('#alertsPrefs');await click('#appearancePrefs');
  assert.equal(await page.textContent('#font'),touch?'11':'15');
  await click('#cancelPrefs');
  assert.deepEqual(await touchScroll(),defaults);
  assert.deepEqual(await page.evaluate(()=>[fontSize(),read('tools',null),read('replies',null)]),[touch?10:14,null,null]);
  await checkWheel(4);
  assert.deepEqual(inputs,[]);
  // Changing speed alone must leave the session layout and replies intact.
  const layout=()=>page.evaluate(()=>localStorage.getItem('amber.layout'));
  const beforeSpeed=await layout();
  if(touch){
    await open();
    if(await page.isVisible('#findPref'))await click('#findPref');
    await page.fill('#prefSearch','Kimi 速度');await click('#prefResults button');
    await click('#tuiFaster');await click('#immediateRow');await click('#applyPrefs');
    assert.deepEqual(await touchScroll(),{...defaults,tuiSpeed:1.25,tuiImmediate:true});
    assert.equal(await speed(),1);
    assert.equal(await layout(),beforeSpeed);
  }
  await open();
  if(await page.isVisible('#findPref'))await click('#findPref');
  await page.fill('#prefSearch','滚轮');await click('#prefResults button');
  await page.press('#wheelSpeed','Home');await click('#applyPrefs');
  await checkWheel(1);
  assert.equal(await layout(),beforeSpeed);
  assert.equal(await page.evaluate(()=>read('replies',null)),null);
  await open();await click('#inputPrefs');await click('#defaultSize');await click('#applyPrefs');
  assert.deepEqual(await touchScroll(),defaults);
  await checkWheel(4);
  assert.equal(await layout(),beforeSpeed);
  assert.equal(await page.evaluate(()=>read('replies',null)),null);
  await open();await click('#keyPrefs');assert.deepEqual(await pins(),prev);
  await shot('keys');
  await page.locator('#keyPreview').scrollIntoViewIfNeeded();
  const start=await page.locator('#keyPreview [data-code=ctrl]').boundingBox();
  const end=await page.locator('#keyPreview [data-code=esc]').boundingBox();
  const a={x:start.x+14,y:start.y+15},b={x:end.x+16,y:end.y+15};
  if(touch){
    await page.evaluate(()=>{
      window.keyTouches=[];
      for(const type of ['pointerdown','pointerup','pointercancel','click']){
        document.addEventListener(type,e=>{
          const button=e.target.closest('button');
          keyTouches.push([type,button?.id||button?.dataset.code||e.target.tagName,
            Math.round(e.clientX),Math.round(e.clientY),get('prefContent').scrollTop]);
        },true);
      }
    });
    const cdp=await page.context().newCDPSession(page);
    // Reorder with a controlled drag. End stationary on the destination
    // so Linux Chromium does not consume the next tap to cancel a fling.
    const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a]});
    for(let i=1;i<=4;i++){
      await frame();
      const point={x:a.x+(b.x-a.x)*i/4,y:a.y+(b.y-a.y)*i/4};
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point]});
    }
    await page.waitForTimeout(150);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  }else{
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:4});await page.mouse.up();
  }
  assert.deepEqual((await pins()).slice(0,2),['esc','ctrl']);
  await click('#addCustom');await fits();
  if(touch&&!await page.isVisible('.customFields input')){
    console.error(mode,await page.evaluate(()=>({
      events:keyTouches,active:document.activeElement.id,scroll:get('prefContent').scrollTop,
      target:get('addCustom').getBoundingClientRect().toJSON()
    })));
  }
  await page.fill('.customFields input','中断');
  await page.selectOption('.customFields select','KeyC');
  await click('.modifierOptions button:first-child');
  await shot('custom');
  await click('#inputPrefs');
  assert.equal(await page.inputValue('#wheelSpeed'),'1');
  await page.press('#wheelSpeed','End');assert.ok(await page.isDisabled('#wheelFaster'));
  await page.press('#wheelSpeed','Home');assert.ok(await page.isDisabled('#wheelSlower'));
  await click('#defaultSize');assert.equal(await page.inputValue('#wheelSpeed'),'1');
  if(touch){
    await page.press('#tuiSpeed','End');assert.ok(await page.isDisabled('#tuiFaster'));
    await page.press('#historySpeed','Home');assert.ok(await page.isDisabled('#historySlower'));
    await click('#defaultSize');
    await click('#tuiFaster');await click('#tuiFaster');await click('#immediateRow');await click('#historySlower');
    await shot('touch-scroll');
  }
  await click('#wheelFaster');await page.press('#wheelSpeed','ArrowRight');
  assert.equal(await page.textContent('#wheelValue'),'1.5×');
  assert.equal(await speed(),1);
  await click('#attachRow');
  await click('#addReply');await page.locator('#replyFields textarea').last().fill('先运行测试');
  await shot('input');
  if(touch&&height>=560){
    const stage=await page.locator('#stage iframe').boundingBox();
    await page.evaluate(()=>{
      Object.defineProperty(window.visualViewport,'height',{configurable:true,value:314});
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(()=>document.documentElement.classList.contains('shortOverlay'));
    assert.deepEqual(await page.locator('#stage iframe').boundingBox(),stage);
    const bounds=await page.locator('#applyPrefs').boundingBox();
    assert.ok(bounds.y+bounds.height<=314);
    const input=await page.locator('#replyFields textarea').last().boundingBox();
    assert.ok(input.y+input.height<=bounds.y+1);
    await shot('ime');
    await page.evaluate(()=>{
      delete window.visualViewport.height;
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(()=>!document.documentElement.classList.contains('shortOverlay'));
  }
  if(await page.isVisible('#findPref'))await click('#findPref');
  await page.fill('#prefSearch','字号');
  await page.waitForSelector('#prefResults button');
  await shot('search');
  await click('#prefResults button');
  assert.ok(await page.isVisible('#appearancePanel'));
  await click('#larger');await click('[data-choice=sky]');await click('[data-theme=light]');
  await click('#aboutPrefs');await page.waitForSelector('#buildRow');await fits();
  assert.equal(await page.textContent('#applyPrefs'),'保存');
  assert.equal(await page.textContent('#prefState'),'未保存');
  await shot('about-light');
  await click('#alertsPrefs');await click('#notifyRow');
  await click('#applyPrefs');
  assert.match(await page.textContent('#notifyHint'),/未获得/);assert.ok(await page.isVisible('#preferences'));
  await page.evaluate(()=>{Notification.permission='default';window.grant=true});
  await click('#inputPrefs');await click('#alertsPrefs');
  await page.evaluate(()=>{Notification.permission='granted'});
  await click('#applyPrefs');
  const data=await page.evaluate(()=>[fontSize(),read('tools',{}),read('replies',[]),read('layout',{}).tone]);
  assert.equal(data[0],touch?11:15);
  assert.equal(data[1].attach,false);assert.equal(data[1].custom[0].code,'KeyC');
  assert.equal(data[1].wheelSpeed,1.5);assert.equal(await speed(),1.5);
  assert.deepEqual(await touchScroll(),touch?tuned:defaults);
  await checkWheel(6);
  assert.deepEqual(data[1].custom[0].mods,[true,false,false]);
  assert.equal(data[2].at(-1),'先运行测试');assert.equal(data[3],'sky');
  assert.equal(await page.getAttribute('html','data-mode'),'light');
  assert.deepEqual(inputs,[]);
  await page.reload();await page.waitForFunction(()=>active?.active());
  await checkWheel(6);
  assert.deepEqual(await touchScroll(),touch?tuned:defaults);
  assert.equal(await page.getAttribute('html','data-mode'),'light');
  await open();await click('#inputPrefs');
  assert.equal(await speed(),1.5);assert.equal(await page.inputValue('#wheelSpeed'),'1.5');
  assert.equal(await page.isChecked('#prefAttach'),false);
  await click('#keyPrefs');
  assert.deepEqual((await pins()).slice(0,2),['esc','ctrl']);
  assert.match(await page.textContent('#customList'),/中断/);
  await click('#alertsPrefs');await click('#notifyRow');
  await page.evaluate(()=>window.grant=true);
  await click('[data-kind=done]');
  await shot('alerts');
  await click('#applyPrefs');
  assert.deepEqual(await page.evaluate(()=>{notifyTask('t99','done');notifyTask('t99','error');return alertLog}),['任务出错']);
  await open();
  await click('#keyPrefs');await click('#addCustom');
  await click('#applyPrefs');
  assert.ok(await page.isVisible('#preferences'));
  assert.equal(await page.evaluate(()=>document.activeElement.parentElement.textContent),'按键名称');
  await click('#cancelPrefs');
  assert.deepEqual(errors,[]);assert.deepEqual(inputs,[]);
  console.log('PASS',mode,width+'x'+height,'one dialog, build info, private copy, licenses, retry, draft, reorder, custom key, search, notifications, wheel 4→6 rows, reload, no input');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    for(const args of [['wide',1280,800,false],['phone',390,812,true],['small',320,568,true],['landscape',844,390,true]])
      await check(browser,...args);
  }finally{await browser.close()}
})();
