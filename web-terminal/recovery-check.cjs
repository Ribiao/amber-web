// Real browser surfaces, deterministic HC peers. Never touches a user session.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test){
  for(let i=0;i<200;i++){if(test())return;await wait(20)}
  assert.fail('timeout: '+test);
}
async function fixture(browser,{phone=false,memory=8,legacy=false,resources=false,realNavigation=false,start=true}={}){
  const page=await browser.newPage({
    viewport:phone?{width:390,height:842}:{width:1200,height:810},
    isMobile:phone,hasTouch:phone,deviceScaleFactor:phone?2.625:1,
  });
  page.setDefaultTimeout(6500);
  const terminals=Array.from({length:8},(_,i)=>({
    Address:'t'+(i+1),Created:100+i,Title:'shell',Group:'Demo',Program:'cat',State:'live',Folder:'/demo'
  }));
  const peer={samples:0,events:[],streams:[],errors:[],inputs:[],lists:0,engines:0,engineDown:false,ignore:new Set()};
  page.on('pageerror',e=>peer.errors.push(e.message));
  // The emulated clock hides PerformanceNavigationTiming on history loads.
  if(!realNavigation)await page.clock.install();
  await page.addInitScript(memory=>{
    Object.defineProperty(navigator,'deviceMemory',{value:memory});
    Object.defineProperty(document,'hidden',{get:()=>!!top.simulateHidden});
    window.glyphs=0;
    const ctx=CanvasRenderingContext2D.prototype,fill=ctx.fillText;
    ctx.fillText=function(...args){glyphs++;return fill.apply(this,args)};
  },memory);
  await page.route('http://amber.test/**',route=>{
    const name=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(name==='ghostty-vt.wasm'){
      peer.engines++;
      if(peer.engineDown)return route.fulfill({status:503,body:'offline'});
    }
    if(name==='api'){
      assert.equal(route.request().postDataJSON().op,'list');
      peer.lists++;
      if(peer.denied)return route.fulfill({status:403,body:'denied'});
      return route.fulfill({json:terminals,headers:legacy?{}:{'Amber-Resume':'1','Amber-Resources':resources?'1':'0'}});
    }
    if(!/^[a-z0-9.-]+$/.test(name))return route.abort();
    return route.fulfill({path:path.join(ui,name==='surface'?'surface.html':name)});
  });
  for(const channel of ['events','attach'])await page.routeWebSocket('**/'+channel,ws=>{
    const state={ws,checks:0,credit:0};
    (channel==='events'?peer.events:peer.streams).push(state);
    ws.onMessage(m=>{
      if(typeof m!=='string'){peer.inputs.push(m.toString());return}
      const data=JSON.parse(m);
      if(data.cols)state.cols=data.cols;
      if(data.address){
        state.key=data.address+'#'+data.created;
        ws.send('"ready"');
      }else if(data.op==='credit')state.credit+=data.count;
      else if(data.op==='resources'&&channel==='events'&&resources){
        peer.samples++;
        ws.send(JSON.stringify({resources:{cpu:12,memory:{used:3*2**30,total:4*2**30},disk:{used:4,total:10}}}));
      }else if(data.op==='probe'){
        state.checks++;
        if(!peer.ignore.has(channel))ws.send('"alive"');
      }else if(data.op!=='size')peer.errors.push('unexpected '+m);
    });
  });
  await page.goto('http://amber.test/?zstd=0');
  await page.waitForFunction(()=>loaded&&events.readyState===1);
  async function open(i){
    await page.evaluate(i=>openTab(rows[i-1]),i);
    await page.waitForFunction(i=>current===id(rows[i-1])&&active?.active(),i);
  }
  const hide=hidden=>page.evaluate(value=>{
    window.simulateHidden=value;
    for(const w of [window,...Array.from(frames)])w.document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  async function close(){
    await page.close();
    assert.deepEqual(peer.errors,[]);
  }
  if(start)await open(1);
  return {page,peer,open,hide,close,terminals};
}
async function resourceBar(browser){
  const {page,peer,hide,close}=await fixture(browser,{resources:true});
  await page.waitForFunction(()=>get('hostCPU').textContent.includes('12%'));
  assert.match(await page.locator('#hostMemory').getAttribute('title'),/3.0 GiB .*4.0 GiB/);
  assert.equal(await page.locator('#hostDisk b').textContent(),'40%');
  const before=peer.samples;
  await page.clock.fastForward(5200);
  await until(()=>peer.samples>before);
  assert.equal(peer.lists,1,'sampling must not refresh the workspace');
  if(process.env.AMBER_NAV_SHOTS)await page.locator('main footer').screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,'resources-footer.png')});
  await hide(true);
  const hidden=peer.samples;
  await page.clock.fastForward(15000);
  assert.equal(peer.samples,hidden);
  await hide(false);
  await until(()=>peer.samples>hidden);
  await page.setViewportSize({width:730,height:740});
  await page.locator('#hostUsage').waitFor({state:'hidden'});
  const narrow=peer.samples;
  await page.clock.fastForward(12000);
  assert.equal(peer.samples,narrow);
  await close();
  const phone=await fixture(browser,{phone:true,resources:true});
  await phone.page.setViewportSize({width:1100,height:540});
  await phone.page.clock.fastForward(12000);
  assert.equal(phone.peer.samples,0);
  await phone.close();
  console.log('PASS desktop resource bar, background, narrow and touch suppression');
}
async function workerIsolation(browser){
  const {page,peer,open,close}=await fixture(browser,{phone:true,start:false,realNavigation:true});
  const marker='synthetic-private-terminal-output';
  let leaked=false;
  page.on('request',r=>{if((r.url()+(r.postData()||'')).includes(marker))leaked=true});
  page.on('console',m=>{if(m.text().includes(marker))leaked=true});
  const created=page.waitForEvent('worker');
  await open(1);
  const target=await created;
  // Block the actual parser thread after startup. No test hooks in the app.
  await target.evaluate(()=>{
    const handle=self.onmessage;
    self.onmessage=e=>{
      if(e.data.op==='write')for(;;){}
      handle(e);
    };
  });
  const first=peer.streams[0];
  first.ws.send(Buffer.from(marker));
  await wait(120);
  await open(2);
  const second=peer.streams[1];
  second.ws.send(Buffer.from(marker));
  await until(()=>second.credit===marker.length);
  await page.evaluate(()=>active.typeText('ok'));
  await until(()=>peer.inputs.length===1);
  await open(1);
  await page.waitForFunction(()=>!active&&document.body.innerText.includes('输入已暂停'));
  assert.equal(first.credit,0,'no credit for unprocessed data');
  assert.equal(peer.streams.length,2,'no reconnect loop');
  await until(()=>!page.workers().includes(target));
  assert.equal(page.workers().length,1,'only the stalled worker is gone');
  await page.getByRole('button',{name:'重新连接',exact:true}).click();
  await page.waitForFunction(()=>active?.active());
  await open(2);
  second.ws.send(Buffer.from('again'));
  await until(()=>second.credit===marker.length+5);
  assert.equal(peer.streams.length,3,'sibling retained its original stream');
  assert.deepEqual(peer.inputs,['ok']);
  assert.equal(leaked,false);
  assert.equal(await page.evaluate(s=>JSON.stringify([localStorage,sessionStorage]).includes(s),marker),false);
  await close();
  console.log('PASS stalled worker isolation, credit, explicit retry, sibling input and output privacy');
}
async function engineRecovery(browser){
  const {page,peer,open,close}=await fixture(browser,{start:false});
  assert.equal(peer.engines,0,'workspace list must not load the engine');
  peer.engineDown=true;
  await page.evaluate(()=>openTab(rows[0]));
  await page.waitForFunction(()=>!active&&get('notice').textContent.includes('Ghostty'));
  assert.equal(peer.streams.length,0,'do not attach if the renderer cannot start');
  peer.engineDown=false;
  await page.locator('#notice button').first().click();
  await page.waitForFunction(()=>active?.active());
  await open(2);
  assert.equal(peer.engines,2,'retry only the failed request');
  assert.equal(peer.streams.length,2);
  await close();
  console.log('PASS on-demand engine, failed fetch and retry across tabs');
}
async function cache(browser,phone,memory,slots){
  const {page,peer,open,close,terminals}=await fixture(browser,{phone,memory});
  const first=await page.evaluateHandle(()=>active);
  for(let n=2;n<=slots+1;n++)await open(n);
  await open(1);
  assert.ok(await page.evaluate(v=>v===active,first),'revisited view must stay warm');
  assert.equal(peer.streams.length,slots+1);
  await first.dispose();
  await open(slots+2);
  assert.deepEqual(await page.evaluate(()=>[warm.size,warm.has(id(rows[0])),warm.has(id(rows[1]))]),[slots,true,false]);
  // The same session id with a different creation time cannot reuse a frame.
  terminals[0].Created+=1000;
  await page.evaluate(()=>refresh());
  await open(1);
  assert.equal(peer.streams.at(-1).key,'t1#1100');
  await page.evaluate(()=>{active.frame.contentWindow.terminalBytes=()=>256*1024*1024});
  await open(2);
  assert.equal(await page.evaluate(()=>warm.has(id(rows[0]))),false,'oversized image/viewport');
  await open(3);
  await page.clock.fastForward(91000);
  assert.deepEqual(await page.evaluate(()=>[warm.size,document.querySelectorAll('#stage iframe').length]),[0,1]);
  assert.equal(peer.engines,1,'eviction and new terminal generations must reuse the module');
  await close();
  console.log('PASS',phone?'phone':'desktop',memory,'GiB hint, LRU, generation, oversized view and TTL');
}
async function recovery(browser,phone){
  const {page,peer,open,hide,close}=await fixture(browser,{phone});
  const live=peer.streams[0],events=peer.events[0];
  await page.evaluate(()=>active.typeText('x'));
  await until(()=>peer.inputs.length===1);
  const first=await page.evaluateHandle(()=>active);
  await page.evaluate(()=>home());
  assert.ok(await page.evaluate(v=>!active&&v.connected()&&v.frame.hidden,first));
  await page.evaluate(v=>v.typeText('must not be sent'),first);
  await open(1);
  assert.ok(await page.evaluate(v=>active===v,first));
  await first.dispose();
  await hide(true);
  await page.clock.fastForward(6100);
  const count=await page.evaluate(()=>active.frame.contentWindow.glyphs);
  live.ws.send(Buffer.from('saved'));
  events.ws.send('["t1","done"]');
  await wait(120);
  assert.equal(live.credit,0);
  assert.equal(await page.evaluate(()=>active.frame.contentWindow.glyphs),count);
  await hide(false);
  await until(()=>live.credit===5&&live.checks===1&&events.checks===1);
  await page.clock.fastForward(7000);
  assert.equal(peer.streams.length,1);
  assert.equal(peer.events.length,1);
  // A parked tab should receive neither probes nor draws on page resume.
  await open(2);
  await hide(true);
  live.ws.send(Buffer.from('more'));
  await page.clock.fastForward(10000);
  await hide(false);
  await until(()=>peer.streams[1].checks===1);
  assert.equal(live.checks,1);
  assert.equal(live.credit,5);
  await open(1);
  await until(()=>live.credit===9);
  // Neither a hidden page nor an offline one should spend its retry budget.
  await hide(true);
  const before=peer.lists;
  await live.ws.close({code:1000});await events.ws.close({code:1000});
  await page.waitForFunction(()=>!events&&!active.active());
  await page.clock.fastForward(61000);
  assert.deepEqual([peer.lists,peer.events.length,peer.streams.length],[before,1,2]);
  await page.evaluate(()=>dispatchEvent(new Event('offline')));
  await hide(false);
  await page.clock.fastForward(10000);
  assert.equal(peer.streams.length,2);
  await page.evaluate(()=>{dispatchEvent(new Event('online'));dispatchEvent(new Event('online'))});
  await page.waitForFunction(()=>active.active()&&events?.readyState===1);
  assert.deepEqual([peer.events.length,peer.streams.length],[2,3]);
  assert.equal(peer.streams.at(-1).key,live.key);
  // A pending retry must never take over a different selected terminal.
  await peer.streams.at(-1).ws.close({code:1000});
  await page.waitForFunction(()=>!active.active());
  await open(2);
  await page.clock.fastForward(5000);
  assert.ok(await page.evaluate(()=>current===id(rows[1])&&active.active()));
  assert.equal(peer.streams.length,3);
  assert.deepEqual(peer.inputs,['x']);
  await close();
  console.log('PASS',phone?'phone':'desktop','healthy resume, dormant tabs, hidden disconnect, offline, no replay');
}
async function androidHost(browser){
  const {page,peer,hide,close}=await fixture(browser,{phone:true});
  // Exercise the script shipped by the Android browser. onPause and
  // visibilitychange can arrive in either order, or only one may fire.
  await page.addScriptTag({path:path.join(__dirname,'fixtures/legacy-host.js')});
  const host=visible=>page.evaluate(v=>window.__amberSurfaceV1(v),visible);
  const socket=peer.streams[0];
  const portrait=socket.cols;
  await page.waitForFunction(()=>!pageActivity.hidden);
  await host(false);
  assert.ok(await page.evaluate(()=>!document.hidden&&pageActivity.hidden));
  const count=await page.evaluate(()=>active.frame.contentWindow.glyphs);
  socket.ws.send(Buffer.from('hold'));
  await page.evaluate(()=>active.typeText('ignored'));
  await page.setViewportSize({width:842,height:390});
  await page.clock.fastForward(6500);
  await wait(100);
  assert.equal(socket.credit,0);
  assert.equal(await page.evaluate(()=>active.frame.contentWindow.glyphs),count);
  await hide(true);await host(true);
  assert.ok(await page.evaluate(()=>pageActivity.hidden));
  await hide(false);
  await until(()=>socket.credit===4&&socket.checks===1&&socket.cols>portrait);
  await host(true);
  assert.equal(peer.streams.length,1);
  assert.equal(socket.checks,1);
  await host(false);
  await socket.ws.close({code:1000});
  await page.waitForFunction(()=>!active.active());
  await page.clock.fastForward(30000);
  assert.equal(peer.streams.length,1,'host-only pause must suspend retries');
  await host(true);
  await page.waitForFunction(()=>active?.active());
  assert.equal(peer.streams.length,2);
  assert.equal(peer.streams[1].key,socket.key);
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS Android host-only pause, rotation, overlapping visibility events and deferred reconnect');
}
async function stale(browser,legacy){
  const {page,peer,hide,close}=await fixture(browser,{legacy});
  peer.ignore.add('attach');peer.ignore.add('events');
  await hide(true);await page.clock.fastForward(8000);await hide(false);
  if(!legacy)await until(()=>peer.streams[0].checks===1&&peer.events[0].checks===1);
  await page.clock.fastForward(6000);
  if(!legacy)await until(()=>peer.streams.length===2&&peer.events.length===2);
  await page.waitForFunction(()=>active?.active()&&events?.readyState===1);
  assert.equal(peer.streams[0].checks,legacy?0:1);
  assert.equal(peer.streams.length,legacy?1:2);
  await peer.streams.at(-1).ws.close({code:4004});
  await page.waitForFunction(()=>active===null);
  await page.clock.fastForward(45000);
  assert.equal(peer.streams.length,legacy?1:2);
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS',legacy?'old server without probes':'half-open connection recovery','and terminal refusal');
}
async function handoff(browser){
  const {page,peer,hide,open,close}=await fixture(browser,{phone:true});
  async function interrupt(text){
    const stream=peer.streams.at(-1);
    const credit=stream.credit;
    stream.ws.send(Buffer.from(text));
    await until(()=>stream.credit===credit+text.length);
    // The empty initial grid has glyph draws too. Wait for this write
    // and the frame that follows its parser acknowledgement.
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    const frame=await page.evaluateHandle(()=>active.frame);
    await hide(true);
    await stream.ws.close({code:1000});
    await page.waitForFunction(()=>!active.active());
    await hide(false);
    await page.waitForFunction(()=>active?.active());
    assert.ok(await page.evaluate(old=>old.inert&&old.isConnected&&old!==active.frame&&
      old.classList.contains('lastScreen')&&get('notice').hidden&&
      getComputedStyle(active.frame).pointerEvents==='none',frame));
    await frame.dispose();
  }
  await interrupt('previous');
  const next=peer.streams.at(-1);
  next.ws.send(Buffer.from('next'));
  await until(()=>next.credit===4);
  await page.waitForFunction(()=>!document.querySelector('.lastScreen'));
  assert.ok(await page.evaluate(()=>active.frame.contentWindow.glyphs>0&&
    getComputedStyle(active.frame).pointerEvents!=='none'));
  await interrupt('background');
  await page.clock.fastForward(500);
  assert.equal(await page.locator('iframe.lastScreen').count(),0,'empty recovery must release old pixels');
  await interrupt('old tab');
  await open(2);
  assert.equal(await page.locator('iframe.lastScreen').count(),0,'never carry pixels to a different tab');
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS suspended screen retained to first paint, bounded timeout and immediate disposal on switch');
}
async function historyNavigation(browser){
  const {page,peer,open,close,terminals}=await fixture(browser,{realNavigation:true});
  await open(2);
  // A normal link in the same tab may share sessionStorage. Leave it at
  // home and use its own entry when navigating back, including without BFCache.
  await page.goto('http://amber.test/?zstd=0&other');
  await page.waitForFunction(()=>loaded);
  assert.ok(await page.evaluate(()=>!active&&!current));
  await open(3);
  await page.goBack();
  await page.waitForFunction(()=>loaded&&current===id(rows[1])&&active?.active());
  assert.equal(peer.streams.at(-1).key,'t2#101');
  await page.goForward();
  await page.waitForFunction(()=>loaded&&current===id(rows[2])&&active?.active());
  assert.equal(peer.streams.at(-1).key,'t3#102');
  terminals[1].Created++;
  const count=peer.streams.length;
  await page.goBack();
  await page.waitForFunction(()=>loaded);
  assert.ok(await page.evaluate(()=>!current&&!active));
  assert.equal(peer.streams.length,count);
  await close();
  console.log('PASS per-entry history, fresh navigation and recreated terminal');
}
async function subscription(browser){
  const {page,peer,hide,open,close}=await fixture(browser);
  await open(2);
  await page.evaluate(()=>{
    layout.notify=true;
    Object.defineProperty(window,'Notification',{value:{permission:'granted'}});
  });
  await hide(true);
  await peer.events[0].ws.close({code:1000});
  await page.waitForFunction(()=>!events);
  await page.clock.fastForward(1100);
  await until(()=>peer.events.length===2);
  assert.equal(peer.streams.length,2);
  await hide(false);
  peer.denied=true;
  await page.evaluate(()=>refresh());
  assert.ok(await page.evaluate(()=>!events&&!active&&!loaded&&!warm.size&&!document.querySelector('#stage iframe')));
  await close();
  console.log('PASS opted-in background subscription and release on access denial');
}
async function historyReturn(browser){
  const {page,peer,terminals,close}=await fixture(browser);
  const pageBack=()=>page.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await page.evaluate(()=>window.keepDocument=true);
  await pageBack();
  await page.waitForFunction(()=>loaded&&active?.active());
  assert.ok(await page.evaluate(()=>window.keepDocument&&current===id(rows[0])));
  assert.equal(peer.streams.length,2);
  terminals[0].Created++;
  await pageBack();
  await page.waitForFunction(()=>loaded&&!current);
  assert.equal(peer.streams.length,2,'a reused address does not identify the old shell');
  await close();
  console.log('PASS history return keeps the document and rechecks terminal creation time');
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    await workerIsolation(browser);
    await resourceBar(browser);
    await engineRecovery(browser);
    await cache(browser,false,8,5);await cache(browser,true,4,3);await cache(browser,true,2,1);
    await recovery(browser,false);await recovery(browser,true);
    await androidHost(browser);
    await handoff(browser);
    await stale(browser,true);await stale(browser,false);
    await subscription(browser);
    await historyNavigation(browser);
    await historyReturn(browser);
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
