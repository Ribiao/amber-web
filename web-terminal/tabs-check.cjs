// Run with Playwright and optionally BROWSER_PATH. All HC requests are mocked.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const screenshot=async(page,name)=>{
  if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,name+'.png'),scale:'css'});
};
async function check(browser,touch){
  const viewport=touch?{width:375,height:756}:{width:1200,height:720};
  const page=await browser.newPage({viewport,hasTouch:touch,isMobile:touch,colorScheme:'dark'});
  const errors=[],actions=[],wire=[],external=[];
  await page.route('**/*',route=>{
    external.push(route.request().url());
    return route.abort();
  });
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(4000);
  const now=Date.now();
  let records=[
    {Address:'t10',Created:now-360000,State:'working',Title:'测试终端标签 | Demo_Space',Group:'Demo_Space',Program:'codex',Agent:'codex',Folder:'/Users/demo/Projects/Demo_Space'},
    {Address:'t11',Created:now-450000,State:'live',Title:'zsh',Group:'Demo_Space',Program:'zsh',Folder:'/Users/demo/Projects/Demo_Space/web'},
    {Address:'t12',Created:now-900000,State:'idle',Title:'工作区布局',Group:'Amber',Program:'codex',Agent:'codex',Folder:'/Users/demo/Projects/Amber'}
  ];
  const click=selector=>touch?page.tap(selector):page.click(selector);
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}));
  await page.route('http://localhost/**',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(file==='missing-agent.png')return route.fulfill({status:404,body:''});
    if(file==='api'){
      const data=route.request().postDataJSON();
      if(data.op==='list')return route.fulfill({json:records});
      actions.push(data);
      if(data.op==='kill')records=records.filter(t=>t.Address!==data.address||t.Created!==data.created);
      return route.fulfill({json:{}});
    }
    if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
    return route.fulfill({path:path.join(ui,file==='surface'?'surface.html':file)});
  });
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',ws=>ws.onMessage(msg=>{
    const data=typeof msg==='string'?JSON.parse(msg):msg;
    if(data.op==='credit')return;
    wire.push(data);
    if(data.address)ws.send(JSON.stringify('ready'));
  }));
  await page.goto('http://localhost/');
  await click('.recent');
  await page.waitForFunction(()=>active?.active());
  const tab=await page.evaluateHandle(()=>active);
  await page.evaluate(()=>active.frame.contentWindow.receive(new TextEncoder().encode(
    '\x1b[32m~/Projects/Demo_Space\x1b[0m  ❯  git status --short\r\n M src/workspace.js\r\n M src/tabs.css\r\n\r\n\x1b[32m~/Projects/Demo_Space\x1b[0m  ❯  ')));
  const stage=page.locator('#stage iframe'),menu=page.locator('#tabMenu');
  const dims=await stage.boundingBox();
  assert.equal(await page.locator('#add,.tabOptions,.tabClose').count(),0);
  const trigger='.tab.active .tabTarget';
  assert.equal(await page.innerText(trigger+' code'),'t10');
  assert.match(await page.getAttribute(trigger,'title'),/测试终端标签.*t10.*运行中/);
  assert.equal(await page.locator(trigger+' img[data-agent=codex]').count(),1);
  assert.equal(await page.locator(trigger+' i.working').count(),1);
  assert.match(await page.innerText('.tab:not(.active) .tabTarget'),/zsh|shell/i);
  assert.equal(await page.locator('.tab:not(.active) i.live').count(),1);
  assert.equal(await page.locator('#copyTerminal').textContent(),'');
  assert.equal(await page.getAttribute('#copyTerminal','aria-label'),'复制终端文字');
  // Exercise a real status refresh with two instances of the same agent,
  // long terminal numbers and names, and a failed image fetch.
  const agents=['antigravity','kimi','claude','codex','gemini','opencode','aider','future-cli'];
  const extra=agents.map((name,i)=>({
    Address:['t3','t1k','t21','t33','t4','t5','t6','t12345'][i],Created:now-99999-i,
    Title:'title never used as the label',Group:'Demo_Space',Agent:name,
    Program:name==='codex'?'gpt-test':name,State:['working','idle','waiting','working','done','error','live','blocked'][i]
  }));
  records.push(...extra);
  await page.evaluate(()=>refresh());
  await page.waitForFunction(()=>document.querySelectorAll('#tabs img').length===7);
  const icons=await page.locator('#tabs img').evaluateAll(async imgs=>{
    await Promise.all(imgs.map(i=>i.decode()));
    return imgs.map(i=>[i.dataset.agent,new URL(i.src).pathname]);
  });
  assert.deepEqual(icons,['codex',...agents.slice(0,6)].map(k=>[k,'/agent-'+k+'.png']));
  assert.deepEqual(await page.locator('.tabTarget code').allInnerTexts(),['t10','t11',...extra.map(t=>t.Address)]);
  assert.doesNotMatch(await page.innerText('#tabs'),/title never|测试终端|gpt-test/);
  assert.match(await page.innerText('#tabs'),/aider/i);
  assert.match(await page.innerText('#tabs'),/future-cli/i);
  assert.equal(await page.locator('.tabTarget i').count(),10);
  for(const theme of ['light','dark']){
    await page.emulateMedia({colorScheme:theme});
    await page.waitForFunction(s=>document.documentElement.dataset.mode===s,theme);
    if(process.env.AMBER_NAV_SHOTS)await page.locator('main>header').screenshot({
      path:path.join(process.env.AMBER_NAV_SHOTS,(touch?'touch':'desktop')+'-agents-'+theme+'.png'),scale:'css'
    });
  }
  assert.ok(await page.locator('.tabTarget code').evaluateAll(nodes=>nodes.every(n=>n.scrollWidth<=n.clientWidth)));
  assert.deepEqual(external,[]);
  extra[1].State='working';
  await page.evaluate(()=>refresh());
  const kimi=page.locator('.tabTarget').filter({hasText:'t1k'});
  // Use a distinct URL so Chromium cannot reuse the already decoded icon.
  await kimi.locator('img').evaluate(img=>{img.src='/missing-agent.png'});
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.tabTarget')).some(b=>b.innerText.includes('t1k')&&/kimi/i.test(b.innerText)));
  assert.equal(await kimi.locator('i.working').count(),1);
  const agy=page.locator('.tabTarget').filter({has:page.locator('code',{hasText:/^t3$/})});
  await agy.locator('img').evaluate(img=>{img.src='/missing-agent.png?agy'});
  await agy.locator('.agentName').waitFor();
  assert.equal(await agy.locator('.agentName').innerText(),'agy');
  assert.equal(await agy.locator('i.working').count(),1);
  records.splice(-extra.length);
  await page.evaluate(()=>refresh());
  await page.waitForFunction(()=>document.querySelectorAll('.tabTarget').length===2);
  await screenshot(page,touch?'touch-tabs':'desktop-tabs');
  const cdp=touch?await page.context().newCDPSession(page):null;
  const finger=(type,touchPoints=[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  async function hold(selector,move=false){
    const box=await page.locator(selector).boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await finger('touchStart',[{x,y}]);
    if(move)await finger('touchMove',[{x:x+32,y}]);
    await page.waitForTimeout(570);
    await finger('touchEnd');
    await page.waitForTimeout(65);
  }
  const show=()=>touch?hold(trigger):page.click(trigger,{button:'right'});
  if(touch){
    const other='.tab:not(.active) .tabTarget';
    await hold(other,true);
    assert.equal(await menu.isVisible(),false);
    await hold(other);
    await page.waitForSelector('#tabMenu[open]');
    assert.match(await page.innerText('#tabId'),/t11/);
    await page.tap('#menuDismiss');
    assert.equal(await page.evaluate(old=>active===old,tab),true);
  }else{
    await page.locator(trigger).press('Shift+F10');
    await page.waitForSelector('#tabMenu[open]');
    await page.keyboard.press('Escape');
  }
  const command=name=>click('#tabCommands [data-action='+name+']');
  await show();
  assert.equal(await page.innerText('#tabName'),'测试终端标签');
  assert.equal(await page.locator('#tabMenu input,#tabMenu select').count(),0);
  const box=await menu.boundingBox();
  assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width&&box.y+box.height<=viewport.height);
  if(touch)assert.equal(box.y+box.height,viewport.height);
  else assert.ok(Math.abs(box.x-(await page.locator('.tab.active').boundingBox()).x)<40);
  await screenshot(page,touch?'touch-actions':'desktop-actions');
  if(touch)await page.touchscreen.tap(20,60);
  else await page.mouse.click(695,220);
  assert.equal(await menu.isVisible(),false);
  await show();
  await command('copy');
  assert.equal(await page.evaluate(()=>window.copied),records[0].Folder);
  await show();
  await command('rename');
  await page.fill('#fields input','未保存');
  await click('#cancel');
  assert.match(await page.getAttribute(trigger,'title'),/测试终端标签/);
  if(!touch){
    await page.locator('#tabs .tab').nth(1).click({button:'right'});
    assert.equal(await page.innerText('#tabId'),'t11');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'move');
    await page.keyboard.press('Escape');
    await page.locator('#tabs .tab').nth(1).click({button:'right'});
    await command('rename');
    await page.fill('#fields input','新名称');
    await click('#confirm');
    assert.match(await page.getAttribute('.tab:not(.active) .tabTarget','title'),/新名称/);
    assert.match(await page.getAttribute(trigger,'title'),/测试终端标签/);
  }else{
    await page.tap('#toggle');
    await page.tap('#spaces .row:has-text("t11") .edit');
    assert.equal(await page.innerText('#tabId'),'t11');
    await page.tap('#menuDismiss');
    assert.ok(await page.locator('#drawer').isVisible());
    await page.tap('#collapse');
  }
  await show();
  await command('move');
  assert.equal(await page.innerText('#tabCommands [aria-current=true]'),'Demo_Space');
  await click('#menuBack');
  await command('move');
  await command('newGroup');
  await page.fill('#fields input','独立分组');
  await click('#confirm');
  assert.equal(await page.evaluate(()=>workspace()),'独立分组');
  assert.equal(await page.locator('#tabs .tab').count(),1);
  await show();
  await command('move');
  await click('#tabCommands button:has-text("Amber")');
  assert.equal(await page.evaluate(()=>workspace()),'Amber');
  assert.equal(await page.locator('#tabs .tab').count(),2);
  await show();
  await command('newTab');
  assert.equal(await page.locator('#fields select').nth(1).inputValue(),'Amber');
  await click('#cancel');
  await show();
  await command('end');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'cancel');
  await page.keyboard.press('Enter');
  assert.deepEqual(actions,[]);
  assert.equal(await page.evaluate(old=>active===old&&active.active(),tab),true);
  assert.deepEqual(await stage.boundingBox(),dims);
  assert.equal(wire.length,1,'opening menus does not resize, send input or reconnect');
  await tab.dispose();
  await show();
  await command('hide');
  await page.waitForFunction(()=>active?.active()&&current.startsWith('t12#'));
  assert.equal(await page.locator('.tab').count(),1);
  assert.deepEqual(actions,[]);
  if(touch)await click('#toggle');
  const target=page.locator('#spaces .row').filter({hasText:'t10'}).first();
  if(!touch)await target.hover();
  await click('#spaces .row:has-text("t10") .edit');
  await command('reopen');
  await page.waitForFunction(()=>active?.active()&&current.startsWith('t10#'));
  await show();
  await command('end');
  records[0].Created+=100;
  await page.evaluate(()=>refresh());
  await click('#confirm');
  assert.match(await page.innerText('#fields .problem'),/已经结束/);
  assert.deepEqual(actions,[]);
  await click('#cancel');
  await click('.homeEdit');
  assert.match(await page.innerText('#tabId'),/t12/);
  records[2].Created+=100;
  await page.evaluate(()=>refresh());
  assert.equal(await menu.isVisible(),false);
  assert.deepEqual(actions,[]);
  await click('.homeEdit');
  await command('end');
  const victim=records.find(t=>t.Address==='t12');
  assert.match(await page.innerText('#heading'),/t12/);
  await click('#confirm');
  await page.waitForSelector('#dialog',{state:'hidden'});
  assert.deepEqual(actions,[{op:'kill',address:victim.Address,created:victim.Created}]);
  assert.deepEqual(errors,[]);
  console.log('PASS',touch?'touch':'desktop','tab controls, menu, copy, rename, workspace, hide/reopen, stale target, confirmed termination');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{await check(browser,false);await check(browser,true)}finally{await browser.close()}
})();
