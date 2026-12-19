// Optional macOS benchmark. Pass one or two built Amber Web.app paths.
// No existing terminal, network listener or project files are used.
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {randomBytes,createHash}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {once}=require('node:events');
const {chromium}=require('playwright');
const args=process.argv.slice(2),mobile=args.includes('--mobile'),echo=args.includes('--echo');
const packed=!args.includes('--plain'),keys=args.includes('--keys'),scroll=args.includes('--scroll');
const builds=args.filter(a=>!a.startsWith('--')).map(dir=>path.resolve(dir,'Contents/MacOS/AmberWeb'));
assert.ok(builds.length===1||builds.length===2,'Pass one or two .app paths, optionally --mobile, --keys, --scroll, --echo or --plain');
assert.ok(Number(keys)+Number(echo)+Number(scroll)<=1,'Choose one of --keys, --scroll or --echo');
for(const file of builds)fs.accessSync(file,fs.constants.X_OK);
const rounds=Number(process.env.AMBER_ROUNDS||5);
assert.ok(Number.isInteger(rounds)&&rounds>0);
const pace=Number(process.env.AMBER_KEY_PACE||30);
assert.ok(Number.isFinite(pace)&&pace>=0);
const hold=Number(process.env.AMBER_KEY_HOLD||0);
assert.ok(Number.isFinite(hold)&&hold>=0&&hold<=pace,'Keep key hold within the target interval');
const session='batch'+randomBytes(8).toString('hex');
const env={...process.env,HC_SESSION:session};
for(const key of ['HC_SCOPE','HC_SOCKET','HC_TERMINAL_ID','HC_TERMINAL_SOCKET'])delete env[key];
const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'amber-bench-')));
const hc=(...args)=>execFileSync('hc',args,{cwd:tmp,env,encoding:'utf8',timeout:10000});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pad=(n,k)=>String(n).padStart(k,'0');
const data=keys?{}:{
  L:Buffer.from(Array.from({length:45000},(_,i)=>
    '\x1b[38;5;'+(31+i%6)+'m'+pad(i,6)+'\x1b[0m ['+pad((i*16841683).toString(16),12)+
    ']  internal/worker/task_'+pad(i%19,2)+'.go:'+pad(i%163,3)+'  校验完成 +'+pad(i*4217%997,3)+'ms\r\n').join('')),
  A:Buffer.from(Array.from({length:12000},(_,i)=>
    '\x1b[?2026h\x1b[?25l\x1b[4;1H\x1b[2K\x1b[38;5;108m●\x1b[0m  正在检查 '+pad(i%256,3)+' 项  working…  \x1b[3'+(2+i%5)+'m+'+pad(i,6)+'\x1b[0m'+
    '\x1b[8;1H\x1b[2K▸  /src/core/stream/decoder_'+pad(i%16,2)+'.go:'+pad(i%254,3)+'  ('+pad((i*12345).toString(16),12)+')'+
    '\x1b[12;1H\x1b[2K⠏ Running tests  '+pad(i%777,3)+'ms  •  esc to interrupt'+
    '\x1b[18;1H\x1b[2K›  添加一段中文描述\x1b[?25h\x1b[?2026l').join(''))
};
// A raw PTY keeps LF, prompts and line editing out of the comparison.
const helper=String.raw`import os,tty
tty.setraw(0)
cases={k.encode():open(k,'rb').read() for k in ('L','A') if os.path.exists(k)}
os.write(1,b'READY\r\n')
while True:
    key=os.read(0,1)
    if not key: break
    rest=memoryview(cases.get(key,key))
    while rest: rest=rest[os.write(1,rest):]
`;
const servers=[],samples=[],pixels={};
async function start(file){
  const probe=net.createServer();
  probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(done=>probe.close(done));
  assert.ok(![1469,7823].includes(port));
  const ps=spawn(file,['-local-only','-port',String(port),'-session',session],{cwd:tmp,env,stdio:'ignore'});
  servers.push(ps);
  const url='http://127.0.0.1:'+port+'/?zstd='+(packed?1:0);
  for(let i=0;i<80;i++){
    if(ps.exitCode!==null||ps.signalCode)throw Error('local test listener exited');
    try{const r=await fetch(url,{signal:AbortSignal.timeout(1000)});if(r.ok){await r.arrayBuffer();return url}}catch{}
    await new Promise(done=>setTimeout(done,50));
  }
  throw Error('local test listener did not start');
}

// Measure keydown through the actual PTY reply and glyph render. Multiple
// keystrokes can be in flight at once. Match them in raw PTY byte order.
async function typing(p,build){
  await p.evaluate(()=>{
    if(active.touchMode)active.showKeyboard();else active.focus();
    const f=active.frame.contentWindow,t=f.traceTerm,r=t.renderer;
    const receive=f.receive,render=r.render,fill=r.ctx.fillText,trace=window.trace=[];
    let returned=0,drawn=0;
    f.addEventListener('keydown',e=>trace.push({start:performance.now(),key:e.key.charCodeAt(0)}),true);
    f.receive=function(bytes,...args){
      const arrived=performance.now();
      for(const b of bytes){
        const item=trace[returned++];
        if(item?.key!==b)throw Error('unexpected PTY response');
        item.arrived=arrived;
      }
      return receive.call(this,bytes,...args);
    };
    // Observe actual canvas writes, whether painted in runs or individually.
    r.ctx.fillText=function(text){
      for(let i=drawn;i<returned;i++)if(text.includes(String.fromCharCode(trace[i].key)))trace[i].glyph=true;
      return fill.apply(this,arguments);
    };
    r.render=function(){
      const result=render.apply(this,arguments),end=performance.now();
      while(drawn<returned&&trace[drawn].glyph)trace[drawn++].end=end;
      return result;
    };
  });
  const sequence='nrvyjbkhdpwaqzx'.repeat(4);
  for(let i=0;i<sequence.length;i++){
    // Hold changes keyup timing, never the target spacing of keydowns.
    await p.keyboard.press(sequence[i],{delay:hold});
    await p.waitForTimeout(pace+(i*7)%13-hold);
  }
  await p.waitForFunction(n=>trace.length===n&&trace.every(k=>k.end),sequence.length,{timeout:3000});
  const records=await p.evaluate(()=>trace);
  assert.equal(String.fromCharCode(...records.map(k=>k.key)),sequence);
  let previous;
  for(const {start,arrived,end} of records){
    samples.push({build,total:end-start,reply:arrived-start,draw:end-arrived,
      interval:previous===undefined?null:start-previous});
    previous=start;
  }
}

// Exercise the DOM wheel path on the same populated history. Separate
// frame wait from paint work and verify every commanded scroll distance.
async function scrolling(p,build){
  const result=await p.evaluate(async()=>{
    const f=active.frame.contentWindow,t=f.traceTerm,canvas=t.renderer.getCanvas();
    const raf=()=>new Promise(resolve=>f.requestAnimationFrame(resolve));
    const marker=f.amberTerminal.beforePaint,rows=[];
    let paint;
    f.amberTerminal.beforePaint=()=>{paint=performance.now();marker()};
    await raf();
    for(let i=0;i<120;i++){
      const n=i<60?-3:3;
      const offset=t.getViewportY();
      paint=null;
      const start=performance.now();
      canvas.dispatchEvent(new f.WheelEvent('wheel',{bubbles:true,cancelable:true,deltaMode:1,deltaY:n}));
      const dispatch=performance.now()-start;
      await raf();
      const end=performance.now();
      if(paint===null||t.getViewportY()!==offset-n)throw Error('missing wheel paint or incorrect scroll position at '+i);
      rows.push({total:end-start,dispatch,draw:end-paint});
    }
    f.amberTerminal.beforePaint=marker;
    return rows;
  });
  for(const item of result)samples.push({...item,build});
}

// Observe the real Ghostty renderer in the private test page only.
async function check(browser,url,build){
  const p=await browser.newPage({viewport:mobile?{width:390,height:842}:{width:1200,height:810},
    isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2.625:1});
  const errors=[];let attaches=0;
  p.on('pageerror',e=>errors.push(e.message));
  p.on('websocket',ws=>{if(ws.url().endsWith('/attach'))attaches++});
  if(mobile)await (await p.context().newCDPSession(p)).send('Emulation.setCPUThrottlingRate',{rate:4});
  await p.route('**/surface.js*',async route=>{
    const response=await route.fetch();
    const hook='\nconst bind=window.amberTerminal.bindDesktop;window.amberTerminal.bindDesktop=(term,...a)=>{window.traceTerm=term;return bind(term,...a)};';
    await route.fulfill({response,body:await response.text()+hook});
  });
  await p.goto(url);
  await p.waitForFunction(()=>loaded);
  assert.ok(await p.evaluate(([name,dir])=>rows.length===1&&rows[0].Title===name&&rows[0].Folder===dir,[session,tmp]));
  await p.evaluate(()=>openTab(rows[0]));
  await p.waitForFunction(on=>active?.active()&&!!active.output?.active()===on,packed);
  await p.waitForTimeout(550);
  if(keys){
    await typing(p,build);
    assert.deepEqual(errors,[]);assert.equal(attaches,1);
  }
  for(const [key,raw] of Object.entries(data)){
    if(scroll&&key!=='L')continue;
    const expected=echo?Buffer.concat([raw,Buffer.from('!')]):raw;
    const result=await p.evaluate(async({n,key,echo})=>{
      const f=active.frame.contentWindow,term=f.traceTerm;
      const receive=f.receive,dispatch=active.message,render=term.renderer.render;
      const bytes=new Uint8Array(n),costs=[],draws=[];
      const time=()=>performance.now();
      let pos=0,credit=0,painted=false,done,watchdog,pressed;
      const finished=new Promise((resolve,reject)=>{
        done=()=>{if(credit>=n&&painted)resolve(time())};
        watchdog=setTimeout(()=>reject(Error('missing credit or final draw '+credit+'/'+n)),15000);
      });
      await new Promise(requestAnimationFrame);
      const start=time();
      f.receive=(b,...hints)=>{
        bytes.set(b,pos);pos+=b.length;
        const at=time();receive(b,...hints);costs.push(time()-at);
      };
      term.renderer.render=function(...args){
        const result=render.apply(this,args);
        if(pos)draws.push(time()-start);
        // Credit can precede a frame. Always measure through the draw
        // containing the last byte, on both sides of the comparison.
        if(pos===n){painted=true;done()}
        return result;
      };
      active.message=m=>{
        dispatch(m);
        if(m.op==='credit'){credit+=m.count;done()}
      };
      active.typeText(key);
      if(echo)setTimeout(()=>{pressed=time();active.typeText('!')},75);
      const end=await finished;clearTimeout(watchdog);
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      f.receive=receive;active.message=dispatch;term.renderer.render=render;
      const canvas=term.renderer.getCanvas();
      const image=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const gaps=draws.slice(1).map((d,i)=>d-draws[i]).sort((a,b)=>a-b);
      const sha=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b))).map(n=>n.toString(16).padStart(2,'0')).join('');
      return {pos,credit,out:await sha(bytes),image:await sha(image),ms:end-start,MiBs:n/1048.576/(end-start),
        firstDraw:draws[0],draws:draws.length,gap95:gaps[Math.floor(.95*gaps.length)]||0,
        batches:costs.length,write95:costs.sort((a,b)=>a-b)[Math.floor(.95*costs.length)],
        ...(echo?{echoMs:end-pressed}:{})};
    },{key,n:expected.length,echo});
    assert.deepEqual(errors,[]);assert.equal(attaches,1);
    assert.equal(result.out,hash(expected));assert.equal(result.credit,expected.length);assert.equal(result.pos,expected.length);
    assert.ok(result.draws>0);
    pixels[key]??=result.image;assert.equal(result.image,pixels[key],'final pixels differ');
    if(scroll)await scrolling(p,build);
    else samples.push({...result,build,key});
  }
  await p.close();
}

(async()=>{
  let browser,terminal,isolated=false;
  try{
    assert.equal(JSON.parse(hc('ls')).terminals.length,0);
    isolated=true;
    for(const [key,buf] of Object.entries(data))fs.writeFileSync(path.join(tmp,key),buf);
    fs.writeFileSync(path.join(tmp,'load.py'),helper);
    terminal=JSON.parse(hc('run','--bg','--no-parent','--no-notify','--name',session,'--cwd',tmp,'/usr/bin/python3','-u',path.join(tmp,'load.py')));
    assert.equal(terminal.name,session);assert.equal(terminal.cwd,tmp);
    const urls=[];
    for(const file of builds)urls.push(await start(file));
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
    for(let i=0;i<rounds;i++){
      const order=[...urls.keys()];
      if(i%2)order.reverse();
      for(const j of order)await check(browser,urls[j],j);
    }
    if(keys||scroll){
      console.log(scroll?'DOM wheel through frame, in ms [p50, p95, p99, max]':'keydown to matching PTY glyph drawn, in ms [p50, p95, p99, max]',{mobile,packed,pace,hold});
      for(const [build,file] of builds.entries()){
        const group=samples.filter(s=>s.build===build),result={count:group.length};
        for(const metric of scroll?['total','dispatch','draw']:['total','reply','draw','interval']){
          const values=group.map(s=>s[metric]).filter(Number.isFinite).sort((a,b)=>a-b);
          result[metric]=[.5,.95,.99,1].map(q=>+values[Math.ceil(q*values.length)-1].toFixed(2));
        }
        console.log(file,JSON.stringify(result));
      }
      return;
    }
    console.log('Rounds:',rounds,'Median values. Pixel and byte equality verified.',{mobile,packed,echo});
    for(const [build,file] of builds.entries())for(const key of Object.keys(data)){
      const group=samples.filter(s=>s.build===build&&s.key===key);
      const result={};
      for(const metric of ['pos','ms','MiBs','firstDraw','draws','gap95','batches','write95',...(echo?['echoMs']:[])]){
        const v=group.map(s=>s[metric]).sort((a,b)=>a-b);
        result[metric]=+((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2).toFixed(2);
      }
      console.log(file,key,JSON.stringify(result));
    }
  }finally{
    await browser?.close();
    for(const ps of servers)if(ps.exitCode===null&&!ps.signalCode){const gone=once(ps,'exit');ps.kill('SIGTERM');await gone}
    if(terminal?.name===session&&terminal.cwd===tmp){
      const list=JSON.parse(hc('ls')).terminals;
      if(list.length===1&&list[0].name===session&&list[0].cwd===tmp&&list[0].address===terminal.address){
        hc('kill',terminal.address);hc('rm',terminal.address);
      }
    }
    if(isolated&&!JSON.parse(hc('ls')).terminals.length)hc('server','stop');
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
