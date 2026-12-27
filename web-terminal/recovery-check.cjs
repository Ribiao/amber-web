// Real browser surfaces, deterministic HC peers. Never touches a user session.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test,label){
  for(let i=0;i<200;i++){if(test())return;await wait(20)}
  assert.fail('timeout: '+(label||test));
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
  const peer={samples:0,events:[],streams:[],errors:[],inputs:[],lists:0,listFailures:0,listStatus:0,engines:0,engineDown:false,ignore:new Set()};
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
    if(name==='version.json'){
      assert.equal(route.request().method(),'HEAD');
      peer.reachability=(peer.reachability||0)+1;
      return peer.reachable?route.fulfill({status:200,body:''}):route.abort();
    }
    if(name==='ghostty-vt.wasm'){
      peer.engines++;
      if(peer.engineDown)return route.fulfill({status:503,body:'offline'});
    }
    if(name==='api'){
      assert.equal(route.request().postDataJSON().op,'list');
      peer.lists++;
      if(peer.denied)return route.fulfill({status:403,body:'denied'});
      if(peer.listFailures){peer.listFailures--;return route.fulfill({status:503,body:'synthetic failure'})}
      if(peer.listStatus)return route.fulfill({status:peer.listStatus,body:'synthetic failure'});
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
      }else if(data.op==='size')state.sizes=(state.sizes||0)+1;
      else peer.errors.push('unexpected '+m);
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
async function desktopDensity(browser){
  const {page,peer,open,hide,close}=await fixture(browser,{realNavigation:true});
  const session=await page.context().newCDPSession(page);
  // Headless Chromium needs a layout change to dispatch resolution events.
  // One pixel leaves the terminal grid unchanged.
  const display=(deviceScaleFactor,width=1439+deviceScaleFactor)=>session.send('Emulation.setDeviceMetricsOverride',
    {width,height:840,deviceScaleFactor,mobile:false});
  const pinch=pageScaleFactor=>session.send('Emulation.setPageScaleFactor',{pageScaleFactor});
  const density=ratio=>page.waitForFunction(r=>{
    const canvas=active.frame.contentDocument.querySelector('#term canvas');
    return canvas.clientWidth>0&&canvas.width===canvas.clientWidth*r&&canvas.height===canvas.clientHeight*r;
  },ratio);
  await display(1);
  await page.evaluate(()=>commitWidth(200));
  const stream=peer.streams[0];
  await until(()=>stream.sizes>0,'settled wide desktop layout');
  const {cols,sizes}=stream;
  stream.ws.send(Buffer.from('Zoom 123 示例'));
  await until(()=>stream.credit>0);
  await page.waitForFunction(()=>active.frame.contentWindow.glyphs>0);
  await density(1);
  const initial=await page.evaluate(()=>[get('dims').textContent,active.frame.contentWindow.glyphs]);
  // Moving to Retina without changing rows or columns must still repaint.
  await display(2);
  await density(2);
  await page.waitForFunction(n=>active.frame.contentWindow.glyphs>n,initial[1]);
  assert.equal(await page.textContent('#dims'),initial[0]);
  assert.equal(stream.sizes,sizes);
  await pinch(1.73);
  await density(4);
  assert.deepEqual(await page.evaluate(()=>[get('pinchHint').hidden,get('pinchScale').textContent,fontSize()]),
    [false,'173%',14]);
  await until(()=>stream.cols<cols,'narrower grid after pinch');
  await open(2);
  await pinch(1);
  await density(2);
  await open(1);
  await density(2);
  await page.waitForFunction(d=>get('dims').textContent===d,initial[0]);
  assert.ok(await page.evaluate(()=>get('pinchHint').hidden));
  await display(1);
  await density(1);
  // A scale change while backgrounded may have no resize event at all.
  await hide(true);
  await display(2,1440);
  await hide(false);
  await density(2);
  assert.equal(peer.streams.length,2);
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS desktop screen density, pinch, parked tab and reset without reattaching');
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
async function listRecovery(browser){
  const {page,peer,hide,close,terminals}=await fixture(browser,{start:false});
  const initial=peer.lists;
  peer.listFailures=1;
  terminals.push({Address:'t9',Created:109,Title:'shell',Group:'Demo',Program:'cat',State:'live',Folder:'/demo'});
  await peer.events[0].ws.send('["t9","new"]');
  await until(()=>peer.lists===initial+1);
  await page.waitForFunction(()=>!!refreshTimer&&get('status').textContent==='HC 未连接');
  assert.equal(await page.evaluate(()=>rows.some(t=>t.Address==='t9')),false);
  await until(()=>peer.lists===initial+2);
  await page.waitForFunction(()=>rows.some(t=>t.Address==='t9'));
  assert.equal(peer.events.length,1,'the open event stream must not be replaced');
  const healthy=peer.lists;
  await page.clock.fastForward(65000);
  assert.equal(peer.lists,healthy,'a successful list must stop all retries');

  peer.listStatus=503;
  await peer.events[0].ws.send('["t9","done"]');
  await until(()=>peer.lists===healthy+1);
  await page.waitForFunction(()=>!!refreshTimer);
  await page.clock.fastForward(900);
  assert.equal(peer.lists,healthy+1,'the first retry must back off');
  await page.clock.fastForward(200);
  await until(()=>peer.lists===healthy+2);
  await page.waitForFunction(()=>!!refreshTimer);
  await page.clock.fastForward(1800);
  assert.equal(peer.lists,healthy+2,'consecutive failures must increase the delay');
  await hide(true);
  await page.clock.fastForward(65000);
  assert.equal(peer.lists,healthy+2,'a hidden page must not retry');
  await hide(false);
  await until(()=>peer.lists===healthy+3);
  await page.waitForFunction(()=>!!refreshTimer);
  await page.evaluate(()=>dispatchEvent(new Event('offline')));
  const offline=peer.lists;
  await page.clock.fastForward(65000);
  assert.equal(peer.lists,offline,'an offline page must not retry');
  await page.evaluate(()=>dispatchEvent(new Event('online')));
  await until(()=>peer.lists===offline+1);
  await page.waitForFunction(()=>!!refreshTimer);
  await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  const left=peer.lists;
  await page.clock.fastForward(65000);
  assert.equal(peer.lists,left,'a discarded page must not retry');
  await close();

  for(const status of [401,403]){
    const denied=await fixture(browser,{start:false});
    denied.peer.listStatus=status;
    const before=denied.peer.lists;
    await denied.page.evaluate(()=>refresh());
    assert.equal(denied.peer.lists,before+1);
    assert.ok(await denied.page.evaluate(()=>!refreshTimer&&!pendingRefresh));
    await denied.page.clock.fastForward(65000);
    assert.equal(denied.peer.lists,before+1,status+' must not start an authorization retry loop');
    await denied.close();
  }
  console.log('PASS list retry with live events, backoff, healthy idle, background, offline, leave and access refusal');
}
async function stalledPreview(browser){
  const {page,close}=await fixture(browser);
  await page.evaluate(()=>{
    const original=window.fetch;
    window.fetch=(url,options)=>{
      if(url==='/workspace/files'){
        if(window.blockBind)return new Promise(resolve=>window.finishBind=resolve);
        return Promise.resolve(new Response(JSON.stringify({token:'fixture',path:'/demo'})));
      }
      if(typeof url==='string'&&url.startsWith('/download?')){
        const headers=window.unknown?{}:{'Content-Length':'4'};
        const body=new ReadableStream({start(c){window.stream=c}});
        return Promise.resolve(new Response(body,{headers}));
      }
      return original(url,options);
    };
    window.blockBind=true;
    amberReview.open('/demo','one.txt');
  });
  const status=()=>page.textContent('#reviewStatus');
  await page.clock.fastForward(13000);
  assert.match(await status(),/刷新重试/);
  await page.evaluate(()=>{
    window.blockBind=false;
    get('reviewReload').click();
    finishBind(new Response('stale'));
  });
  await page.waitForFunction(()=>window.stream);
  await page.clock.fastForward(13000);
  assert.match(await status(),/刷新重试/);
  await page.evaluate(()=>stream.enqueue(new TextEncoder().encode('ok')));
  assert.match(await status(),/50%/);
  await page.clock.fastForward(13000);
  assert.match(await status(),/刷新重试/);
  await page.evaluate(()=>{
    window.oldStream=stream;
    window.unknown=true;
    amberReview.open('/demo','two.txt');
  });
  await page.waitForFunction(()=>stream!==oldStream);
  await page.evaluate(()=>{
    stream.enqueue(new TextEncoder().encode('new'));stream.close();
    oldStream.enqueue(new TextEncoder().encode('!!'));oldStream.close();
  });
  await page.locator('#reviewBody pre').waitFor();
  await page.clock.fastForward(60000);
  assert.equal(await status(),'文本');
  assert.equal(await page.textContent('#reviewBody'),'new');
  await close();
  console.log('PASS preview stall, retry, streaming progress, late completion and timer cleanup');
}
async function exposeTerminal(page){
  await page.route('**/screen.js*',route=>{
    const source=require('node:fs').readFileSync(path.join(ui,'screen.js'),'utf8');
    return route.fulfill({contentType:'text/javascript',body:source.replace('term.open(el);','term.open(el);window.testTerm=term;')});
  });
}
async function mobileCatchUp(browser){
  const {page,peer,open,close}=await fixture(browser,{phone:true,start:false,realNavigation:true});
  await exposeTerminal(page);
  await page.evaluate(()=>{
    const create=window.createTerminalBatcher;
    window.queued=0;
    window.createTerminalBatcher=options=>{
      const queue=create(options),push=queue.push;
      queue.push=part=>{push(part);window.queued+=part.length};
      return queue;
    };
  });
  await open(1);
  const stream=peer.streams[0];
  stream.ws.send(Buffer.from('old'));
  await until(()=>stream.credit===3);
  await page.evaluate(()=>{
    const w=active.frame.contentWindow,t=w.testTerm;
    window.restored=[];
    const painted=w.amberTerminal.afterPaint;
    w.amberTerminal.afterPaint=ms=>{
      painted(ms);
      const row=t.wasmTerm.getLine(t.rows-2);
      const line=String.fromCodePoint(...row.map(c=>c.codepoint||32)).trim();
      if(line)restored.push([line,t.getViewportY()]);
    };
  });
  await open(2);
  const payload=Buffer.from(Array.from({length:36000},(_,i)=>'row-'+i+' abcdefghijklmnop\r\n').join(''));
  for(let i=0;i<payload.length;i+=65536)stream.ws.send(payload.subarray(i,i+65536));
  await page.waitForFunction(n=>queued===n,payload.length+3);
  assert.equal(stream.credit,3);
  await open(1);
  await until(()=>stream.credit===payload.length+3);
  await page.waitForFunction(()=>restored.some(([line])=>line.startsWith('row-35999 ')));
  const result=await page.evaluate(()=>restored);
  assert.deepEqual(result.filter(([line])=>line.startsWith('row-')).map(([s,y])=>[s.split(' ')[0],y]),[['row-35999',0]]);
  assert.equal(peer.streams.length,2);
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS mobile resume renders the last row without playing queued output on screen');
}
async function readingPosition(browser,phone){
  const {page,open,close}=await fixture(browser,{phone,start:false,realNavigation:true});
  // Inspect the actual pinned engine and the same rows the user can copy.
  await exposeTerminal(page);
  await open(1);
  const result=await page.evaluate(async()=>{
    const w=active.frame.contentWindow,t=w.testTerm;
    const frame=()=>new Promise(resolve=>w.requestAnimationFrame(resolve));
    const encode=new TextEncoder();
    let n=0;
    const append=count=>w.receive(encode.encode(Array.from({length:count},()=>'row-'+n+++'\r\n').join('')));
    await append(400);
    const first=50;
    t.scrollToLine(t.getScrollbackLength()-first);
    const top=()=>t.getScrollbackLine(t.getScrollbackLength()-t.getViewportY())
      ?.map(c=>String.fromCodePoint(c.codepoint||32)).join('').trim();
    for(let i=0;i<60&&!top();i++)await frame();
    const original=top();
    const seen=new Set([original]);
    const start=t.getViewportY();
    // Fill more than two native pages. Keep the first visible line even
    // if its page was recycled while the reader was paused.
    for(let i=0;i<16;i++){
      await append(80);
      seen.add(top());
    }
    const advance=t.getViewportY()-start;
    // A drag completing while a write is pending must not lose its delta.
    const pending=append(11);
    t.scrollLines(7);
    await pending;
    const moved=top();
    t.scrollToBottom();
    await append(3);
    return {seen:[...seen],advance,moved,offset:t.getViewportY(),latest:w.document.getElementById('latest').hidden};
  });
  assert.deepEqual(result,{seen:['row-50'],advance:1280,moved:'row-57',offset:0,latest:true});
  await close();
  console.log('PASS',phone?'phone':'desktop','reading anchor across page eviction, concurrent gesture and return to live');
}

async function initialPaint(browser){
  const {page,close}=await fixture(browser,{phone:true,realNavigation:true});
  await page.emulateMedia({colorScheme:'light'});
  await page.evaluate(()=>{layout.theme='dark';persist()});
  await page.addInitScript(()=>{
    if(top!==window)return;
    window.startFrames=[];
    function sample(){
      if(!document.body || !document.getElementById('home'))return requestAnimationFrame(sample);
      const home=document.getElementById('home');
      startFrames.push([getComputedStyle(document.documentElement).backgroundColor,
        !!home.getClientRects().length&&getComputedStyle(home).visibility==='visible']);
      if(!document.body.classList.contains('inTerminal'))requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.route('**/api',async route=>{await wait(320);await route.fallback()},{times:1});
  await page.route('**/settings.js*',async route=>{await wait(180);await route.fallback()},{times:1});
  await page.reload();
  await page.waitForFunction(()=>active?.active()&&!document.body.hasAttribute('data-starting'));
  const samples=await page.evaluate(()=>startFrames);
  assert.ok(samples.length>2);
  assert.ok(samples.every(([bg,home])=>bg==='rgb(18, 22, 25)'&&!home),JSON.stringify(samples));
  await page.route('**/api',route=>route.fulfill({status:503,body:'offline'}),{times:1});
  await page.reload();
  await page.waitForFunction(()=>!document.body.hasAttribute('data-starting')&&get('status').textContent==='HC 未连接');
  assert.ok(await page.locator('#home').isVisible());
  await close();
  console.log('PASS dark initial paint on a light OS, delayed scripts and restore, failed startup recovers');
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
  if(phone)await until(()=>live.checks===1);
  const expected=phone?2:1;
  await hide(true);
  await page.clock.fastForward(6100);
  const count=await page.evaluate(()=>active.frame.contentWindow.glyphs);
  live.ws.send(Buffer.from('saved'));
  events.ws.send('["t1","done"]');
  await wait(120);
  assert.equal(live.credit,0);
  assert.equal(await page.evaluate(()=>active.frame.contentWindow.glyphs),count);
  await hide(false);
  await until(()=>live.credit===5&&live.checks===expected&&events.checks===1);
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
  assert.equal(live.checks,expected);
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
async function mobileHalfOpenResume(browser){
  const {page,peer,hide,close}=await fixture(browser,{phone:true});
  const live=peer.streams[0],events=peer.events[0];
  await page.evaluate(()=>active.typeText('x'));
  await until(()=>peer.inputs.length===1);

  await hide(true);await page.clock.fastForward(400);await hide(false);
  await until(()=>live.checks===1&&events.checks===1);
  // Ordered messages after both replies make it safe to advance the clock.
  const lists=peer.lists;
  live.ws.send(Buffer.from('a'));
  events.ws.send('["","workspaces"]');
  await until(()=>live.credit===1&&peer.lists>lists);
  await page.clock.fastForward(2500);
  assert.deepEqual([peer.streams.length,peer.events.length],[1,1],'a healthy short switch must stay connected');

  peer.ignore.add('attach');peer.ignore.add('events');
  await hide(true);await page.clock.fastForward(2000);await hide(false);
  const residual=Buffer.from('synthetic-background-output');
  live.ws.send(residual);
  events.ws.send('["t1","done"]');
  await until(()=>live.credit===1+residual.length,'the stale attach payload must arrive after resume');
  await page.clock.fastForward(2500);
  await until(()=>peer.streams.length===2&&peer.events.length===2,
    'both half-open sockets must reconnect within 2500ms of the foreground return');
  await page.waitForFunction(()=>active?.active()&&events?.readyState===1);
  assert.equal(live.checks,2,'attach must be probed after the two-second background switch');
  assert.equal(events.checks,2,'events must be probed after the two-second background switch');
  assert.equal(peer.streams[1].key,live.key);
  assert.deepEqual(peer.inputs,['x'],'recovery must not replay old input');
  await page.evaluate(()=>active.typeText('y'));
  peer.streams[1].ws.send(Buffer.from('new'));
  await until(()=>peer.inputs.length===2&&peer.streams[1].credit===3);
  assert.deepEqual(peer.inputs,['x','y']);
  await close();
  console.log('PASS phone two-second half-open resume, stale output, 2500ms takeover, healthy short switch and no input replay');
}
async function missedOnline(browser){
  const {page,peer,hide,close}=await fixture(browser,{phone:true});
  const live=peer.streams[0],events=peer.events[0];
  await hide(true);
  await page.evaluate(()=>dispatchEvent(new Event('offline')));
  await page.clock.fastForward(30000);
  assert.equal(peer.reachability,undefined);
  peer.reachable=true;
  peer.ignore.add('attach');
  await hide(false);
  await until(()=>live.checks===1&&events.checks===1);
  // A second return must require a fresh response on the same connection.
  await hide(true);await page.clock.fastForward(700);await hide(false);
  await until(()=>live.checks===2&&events.checks===2);
  live.ws.send('"alive"');
  live.ws.send(Buffer.from('delayed'));
  await until(()=>live.credit===7);
  await page.clock.fastForward(2100);
  await until(()=>peer.streams.length===2);
  await page.waitForFunction(()=>active?.active());
  assert.equal(peer.reachability,1);
  assert.equal(peer.events.length,1);
  assert.equal(peer.streams[1].key,live.key);
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS missed online event, late probe reply and independent attach recovery');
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
async function lateForegroundDisconnect(browser){
  const {page,peer,hide,close}=await fixture(browser,{phone:true});
  const stream=peer.streams[0];
  await page.evaluate(()=>active.typeText('x'));
  await until(()=>peer.inputs.length===1);
  const glyphs=await page.evaluate(()=>active.frame.contentWindow.glyphs);
  stream.ws.send(Buffer.from('painted'));
  await until(()=>stream.credit===7);
  await page.waitForFunction(n=>active.frame.contentWindow.glyphs>n,glyphs);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const previous=await page.evaluateHandle(()=>active.frame);

  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  await hide(true);await hide(false);
  await stream.ws.close({code:1000});
  await page.clock.runFor(200);
  await until(()=>peer.streams.length===2,'foreground loss must reconnect without the old 450ms delay');
  await page.clock.runFor(40);
  await page.waitForFunction(()=>active?.active());
  assert.equal(peer.events.length,1);
  assert.equal(peer.streams.length,2,'a single return must create exactly one replacement');
  assert.equal(peer.streams[1].key,stream.key);
  assert.equal(await page.locator('#notice button').count(),0,'handoff must not expose retry actions');
  assert.ok(await page.evaluate(old=>old.isConnected&&old.inert&&old.classList.contains('lastScreen')&&
    old!==active.frame&&get('notice').hidden&&getComputedStyle(active.frame).pointerEvents==='none',previous));
  assert.deepEqual(peer.inputs,['x'],'the replacement must not replay old input');
  await previous.dispose();
  // A second failure is an outage, not another wake. Restore the normal
  // controls and backoff even when the failure follows immediately.
  await peer.streams[1].ws.close({code:1000});
  await page.locator('#notice button').first().waitFor({state:'attached'});
  await page.clock.runFor(100);
  assert.equal(await page.locator('#notice button').count(),2);
  assert.equal(peer.streams.length,2);
  await page.clock.runFor(1000);
  await until(()=>peer.streams.length===3);
  assert.deepEqual(peer.inputs,['x']);
  await close();
  console.log('PASS painted phone foreground disconnect, sub-200ms single takeover, quiet handoff and no input replay');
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
    assert.ok(await page.evaluate(()=>get('notice').hidden),'background snapshot must not show recovery controls');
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
  await page.clock.fastForward(650);
  assert.equal(await page.locator('iframe.lastScreen').count(),1,'a 650ms first frame must keep the old pixels');
  assert.ok(await page.evaluate(()=>{
    const old=document.querySelector('iframe.lastScreen');
    return old?.inert&&get('notice').hidden&&!get('notice').querySelector('button')&&
      getComputedStyle(active.frame).pointerEvents==='none';
  }),'an unpainted replacement must be quiet and block interaction with lower layers');
  const delayed=peer.streams.at(-1);
  delayed.ws.send(Buffer.from('delayed'));
  await until(()=>delayed.credit===7);
  await page.waitForFunction(()=>!document.querySelector('.lastScreen'));
  await interrupt('empty');
  await page.clock.fastForward(1800);
  assert.equal(await page.locator('iframe.lastScreen').count(),0,'phone empty recovery must release old pixels after 1800ms');
  await interrupt('old tab');
  await open(2);
  assert.equal(await page.locator('iframe.lastScreen').count(),0,'never carry pixels to a different tab');
  assert.deepEqual(peer.inputs,[]);
  await close();
  console.log('PASS suspended screen through 650ms first paint, quiet input shield, 1800ms empty timeout and tab disposal');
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
    await desktopDensity(browser);
    await lateForegroundDisconnect(browser);
    await mobileHalfOpenResume(browser);
    await missedOnline(browser);
    await mobileCatchUp(browser);
    await stalledPreview(browser);
    await initialPaint(browser);
    await readingPosition(browser,true);await readingPosition(browser,false);
    await workerIsolation(browser);
    await resourceBar(browser);
    await listRecovery(browser);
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
