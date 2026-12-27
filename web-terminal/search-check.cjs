// Synthetic terminals and settings. IME events never reach a live HC or auth service.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const terminals=[
  {Address:'t1',Created:1,Title:'终端甲',Program:'shell',Group:'默认',Folder:'/demo/alpha',State:'live'},
  {Address:'t2',Created:2,Title:'终端乙',Program:'codex',Group:'默认',Folder:'/demo/beta',State:'error'},
  {Address:'t3',Created:3,Title:'后端构建',Program:'shell',Group:'后端',Folder:'/demo/api',State:'blocked'},
  {Address:'t4',Created:4,Title:'接口服务',Program:'shell',Group:'后端',Folder:'/demo/api',State:'working'},
  {Address:'t5',Created:5,Title:'文档检查',Program:'shell',Group:'文档',Folder:'/demo/docs',State:'waiting'},
];

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    for(const [mode,width,height,touch] of [['desktop',1100,760,false],['phone',361,713,true]]){
      const page=await browser.newPage({viewport:{width,height},isMobile:touch,hasTouch:touch,colorScheme:'dark'});
      page.setDefaultTimeout(4500);
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('http://localhost/**',route=>{
        const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
        if(file==='api')return route.fulfill({json:terminals});
        if(file==='auth/manage')return route.fulfill({json:{disabled:true}});
        if(file==='updates')return route.fulfill({json:{phase:'idle',current:'1.0.5',auto:false}});
        if(file==='version.json')return route.fulfill({json:{version:'1.0.5',build:'1',os:'darwin',arch:'arm64'}});
        if(file==='surface')return route.fulfill({path:path.join(ui,'surface.html')});
        if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
        return route.fulfill({path:path.join(ui,file)});
      });
      await page.routeWebSocket('**/events',()=>{});
      await page.routeWebSocket('**/attach',socket=>socket.onMessage(message=>{
        if(typeof message==='string'&&JSON.parse(message).address)socket.send(JSON.stringify('ready'));
      }));
      await page.goto('http://localhost/');
      await page.waitForSelector('#homeAttention:visible');
      assert.equal(await page.textContent('#homeCount'),'2');
      assert.equal(await page.textContent('#homeAttention'),'1 项需关注');
      assert.equal(await page.locator('#homeAttention').evaluate(el=>el.classList.contains('error')),true);
      const backend=page.locator('#spaceLinks button').filter({hasText:'后端'});
      assert.match(await backend.textContent(),/2 个终端/);
      assert.match(await backend.textContent(),/1 项需关注/);
      assert.equal(await backend.locator('.attention').evaluate(el=>el.classList.contains('error')),false);
      assert.match(await page.locator('#spaceLinks button').filter({hasText:'文档'}).textContent(),/1 项需关注/);
      assert.deepEqual(await page.locator('#spaceLinks .clip').allTextContents(),['后端','文档']);
      if(touch){
        await page.setViewportSize({width:320,height:568});
        const overflow=await page.evaluate(()=>{
          const bad=[];
          if(document.documentElement.scrollWidth>innerWidth)bad.push('page');
          for(const el of document.querySelectorAll('#homeAttention,#homeCount,#homeRefresh,#spaceLinks button,#spaceLinks .clip,#spaceLinks .attention,#spaceLinks small')){
            const rect=el.getBoundingClientRect();
            if(rect.left<0||rect.right>innerWidth+1)bad.push(el.id||el.className);
          }
          return bad;
        });
        assert.deepEqual(overflow,[],'320px home attention labels stay inside their rows');
        await page.setViewportSize({width:361,height:713});
      }
      const openSearch=async()=>{
        if(await page.locator('#searchBox').isVisible())return;
        const home=page.locator('#homeSearch');
        if(!await page.evaluate(()=>get('drawer').open)&&await home.isVisible())await home.click();else await page.click('#searchBtn');
        await page.waitForSelector('#filter:focus');
      };
      await openSearch();
      await page.fill('#filter','终端');
      assert.equal(await page.textContent('#searchCount'),'2 个结果');
      await page.fill('#filter','不存在');
      assert.equal(await page.textContent('#searchCount'),'无匹配');
      assert.match(await page.textContent('#spaces'),/没有匹配的终端/);
      await page.click('#clear');
      assert.equal(await page.inputValue('#filter'),'');
      assert.ok(await page.locator('#searchBox').isHidden());
      assert.ok(await page.locator('#searchCount').isHidden());

      await openSearch();
      await page.fill('#filter','终端');
      for(const key of ['Enter','ArrowDown','ArrowUp','Escape']){
        const allowed=await page.locator('#filter').evaluate((el,key)=>{
          el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
          const allowed=el.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,keyCode:229,isComposing:true,bubbles:true,cancelable:true}));
          el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
          return allowed;
        },key);
        assert.equal(allowed,true,'composition '+key+' keeps the native IME action');
        assert.equal(await page.inputValue('#filter'),'终端',mode+' composing '+key+' preserves search');
        assert.equal(await page.evaluate(()=>current),null,mode+' composing '+key+' does not open a terminal');
        assert.equal(await page.evaluate(()=>selection),0,mode+' composing '+key+' does not move selection');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'filter');
      }
      if(touch){
        const guarded=await page.evaluate(()=>{
          const input=get('filter');input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
          const event=new Event('cancel',{cancelable:true});get('drawer').dispatchEvent(event);
          input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
          return event.defaultPrevented&&get('drawer').open;
        });
        assert.ok(guarded,'composing Esc cannot dismiss the workspace drawer');
      }
      await page.press('#filter','ArrowDown');
      assert.equal(await page.evaluate(()=>selection),1);
      await page.press('#filter','ArrowUp');
      assert.equal(await page.evaluate(()=>selection),0);
      await page.press('#filter','Escape');
      assert.equal(await page.inputValue('#filter'),'');
      assert.ok(await page.locator('#searchBox').isHidden());
      await openSearch();
      await page.fill('#filter','终端');
      await page.evaluate(()=>{
        window.homeSearchClicks=0;window.enterPrevented=null;
        get('homeSearch').addEventListener('click',()=>window.homeSearchClicks++);
        get('filter').addEventListener('keydown',event=>{if(event.key==='Enter')window.enterPrevented=event.defaultPrevented});
      });
      await page.press('#filter','Enter');
      await page.waitForFunction(()=>current==='t1#1'&&!get('drawer').open);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal(await page.inputValue('#filter'),'');
      assert.equal(await page.evaluate(()=>window.enterPrevented),true,'normal Enter prevents native reactivation');
      assert.equal(await page.evaluate(()=>window.homeSearchClicks),0,'Enter must not reactivate homeSearch');
      assert.equal(await page.evaluate(()=>get('drawer').open),false);
      assert.ok(await page.locator('#searchBox').isHidden());

      if(!await page.locator('#preferencesBtn').isVisible())await page.click('#toggle');
      await page.click('#preferencesBtn');
      await page.waitForSelector('#preferences[open]');
      if(await page.locator('#findPref').isVisible())await page.click('#findPref');
      await page.fill('#prefSearch','构建');
      await page.waitForSelector('#prefResults button');
      for(const key of ['Enter','ArrowDown','Escape']){
        const allowed=await page.locator('#prefSearch').evaluate((el,key)=>{
          el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
          const allowed=el.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,keyCode:229,isComposing:true,bubbles:true,cancelable:true}));
          el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
          return allowed;
        },key);
        assert.equal(allowed,true,'settings composition '+key+' keeps the native IME action');
        assert.equal(await page.inputValue('#prefSearch'),'构建',mode+' settings composing '+key);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'prefSearch');
        assert.ok(await page.locator('#aboutPanel').isHidden());
        assert.ok(await page.locator('#prefResults').isVisible(),mode+' settings results remain after '+key);
        assert.ok(await page.locator('#preferences').isVisible());
      }
      const guarded=await page.evaluate(()=>{
        const input=get('prefSearch');input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        const event=new Event('cancel',{cancelable:true});get('preferences').dispatchEvent(event);
        input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
        return event.defaultPrevented&&get('preferences').open;
      });
      assert.ok(guarded,'composing Esc cannot cancel settings search');
      await page.press('#prefSearch','ArrowDown');
      const resultFocus=await page.evaluate(()=>({inside:document.activeElement.closest('#prefResults')!==null,
        active:document.activeElement.id,resultsHidden:get('prefResults').hidden}));
      assert.equal(resultFocus.inside,true,JSON.stringify(resultFocus));
      await page.locator('#prefSearch').focus();
      await page.press('#prefSearch','Escape');
      assert.equal(await page.inputValue('#prefSearch'),'');
      assert.ok(await page.locator('#preferences').isVisible());
      if(await page.locator('#findPref').isVisible())await page.click('#findPref');
      await page.fill('#prefSearch','构建');
      await page.evaluate(()=>{window.settingsEnterPrevented=null;get('prefSearch').addEventListener('keydown',event=>{
        if(event.key==='Enter')window.settingsEnterPrevented=event.defaultPrevented;
      })});
      await page.press('#prefSearch','Enter');
      await page.waitForSelector('#aboutPanel:not([hidden])');
      assert.equal(await page.evaluate(()=>window.settingsEnterPrevented),true);
      assert.equal(await page.inputValue('#prefSearch'),'');
      assert.deepEqual(errors,[]);
      console.log('PASS',mode,width+'x'+height,'live match count, clear, IME guards and confirmed Enter in workspace and settings');
      await page.close();
    }
  }finally{await browser.close()}
})();
