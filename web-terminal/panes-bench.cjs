// Optional macOS benchmark: pass an AmberWeb binary, not a running URL.
// Each run owns a short-lived HC session, four raw PTYs, a disposable home
// and a dynamic loopback port. Both cases use the very same program.
const {chromium}=require('playwright');
const {execFileSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'),net=require('node:net'),path=require('node:path'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const binary=path.resolve(process.argv[2]);
fs.accessSync(binary,fs.constants.X_OK);
const rounds=Number(process.env.AMBER_ROUNDS||2);
assert.ok(Number.isSafeInteger(rounds)&&rounds>=1);
const tmp=fs.realpathSync(fs.mkdtempSync('/tmp/ambp-'));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/^(HC_|AMBER_|XDG_)/.test(k))));
const session='p'+randomBytes(5).toString('hex');
Object.assign(env,{HOME:tmp,SHELL:'/bin/sh',HC_SESSION:session,HC_LAUNCHD_DIRECT:'1',NO_PROXY:'127.0.0.1,localhost'});
const hc=(...args)=>execFileSync('hc',args,{cwd:tmp,env,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']});
const terminals=()=>JSON.parse(hc('ls')).terminals;
const identities=[];
let port,base,ps,empty=false,browser;
const errors=[];
const tool=String.raw`import os,tty,time,select,sys
tty.setraw(0)
label=['Workspace','Preview','Tests','Assets'][int(sys.argv[1])-1]
os.write(1,('\033[32m~/Amber\033[0m ❯ '+label+'\r\n').encode())
trigger=0.0
while True:
    result=select.select([0],[],[],.025)
    if result[0]:
        data=os.read(0,1024)
        if not data:break
        os.write(1,data)
    try: start=float(open('trigger').read().strip())
    except (IOError,ValueError): continue
    if start<=trigger:continue
    trigger=start
    if sys.argv[1]=='1' and os.path.exists('typing'): continue
    for n in range(60):
        time.sleep(max(0,start+n*.05-time.time()))
        data=('\033[?2026h\033[?25l\033[H\033[2K\033[32m~/Amber \033[0m❯  '+label+'\r\n'+''.join('\033[2K\033[36m%03d \033[0m  module-%02d     ··   ready   %d/%d\r\n'%(n,i,i*2+n,100+i) for i in range(14))+'\033[?2026l').encode()
        os.write(1,data)
`;
async function start(){
  ps=spawn(binary,['-local-only','-port',String(port),'-session',session],{cwd:tmp,env,stdio:['ignore','ignore','pipe']});
  ps.stderr.on('data',b=>console.log('local server',b.toString().trim().slice(0,140)));
  for(let i=0;i<100;i++){
    if(ps.exitCode!==null)throw Error('start failure '+ps.exitCode);
    try{const r=await fetch(base+'/version.json');if(r.ok){console.log('version',await r.json());return}}catch{}
    await new Promise(r=>setTimeout(r,40))
  }
  throw Error('not ready');
}
async function stop(){
  if(ps&&ps.exitCode===null&&!ps.signalCode){const wait=once(ps,'exit');ps.kill('SIGTERM');await wait}
}
const api=async(body,headers={})=>{
  const r=await fetch(base+'/api',{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  if(!r.ok)throw Error(String(r.status)+' '+(await r.text()).slice(0,200));
  return r.json();
};
async function newPage(phone,baseline=false){
  const p=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:900},deviceScaleFactor:2,
    hasTouch:phone,isMobile:phone,colorScheme:'dark'});
  p.on('pageerror',e=>{errors.push(e);console.error(e)});
  p.setDefaultTimeout(6500);
  // Instrument only the disposable browser's response. The comparison
  // makes all four batchers eligible for foreground scheduling.
  if(baseline)await p.route('**/app.js*',async route=>{
    const response=await route.fetch();
    const original=await response.text();
    const body=original.replace('foreground:()=>view===active','foreground:()=>true');
    assert.ok(body!==original,'could not select the all-foreground scheduling baseline');
    await route.fulfill({response,body});
  });
  await p.goto(base+'/?zstd=1');
  await p.waitForFunction(()=>loaded&&rows.length===4);
  return p;
}
const ready=(p,n)=>p.waitForFunction(n=>active?.active()&&mounted.size===n&&[...mounted.values()].every(s=>s.view?.connected())&&pendingGroups===0,n);
async function setup(){
  const p=await newPage(false);
  await p.evaluate(()=>openTab(rows.find(t=>t.Address==='t1')));
  await ready(p,1);
  for(const [from,to,side,n] of [['t1','t2','right',2],['t1','t3','bottom',3],['t2','t4','bottom',4]]){
    await p.evaluate(from=>openTab(rows.find(t=>t.Address===from)),from);
    await p.click('#paneSplit');
    await p.click('[data-side='+side+']');
    await p.click('#tabCommands [data-address='+to+']');
    await ready(p,n);
  }
  const snapshot=await api({op:'list',includePanes:true});
  console.log('shared',snapshot.groups.map(g=>g.map(k=>k.split('#')[0])));
  assert.deepEqual(snapshot.groups[0].map(k=>k.split('#')[0]),['t1','t3','t2','t4']);
  assert.deepEqual(await p.evaluate(()=>panes.groups()),snapshot.groups);
  await p.waitForFunction(()=>[...mounted.values()].every(s=>s.view.output?.active()));
  await p.waitForTimeout(410);
  await p.evaluate(()=>{
    for(const s of mounted.values()){
      const v=s.view,f=v.frame.contentWindow,receive=f.receive;
      v.echo='';
      f.receive=(b,...flags)=>{v.echo+=new TextDecoder().decode(b);receive(b,...flags)};
    }
  });
  for(let i=1;i<=4;i++){
    await p.click('.terminalPane[data-address=t'+i+'] .paneLabel');
    await p.keyboard.type('E'+i);
    await p.waitForFunction(i=>active.echo.includes('E'+i),i);
  }
  const sent=await p.evaluate(()=>Object.fromEntries([...mounted.values()].map(s=>[s.el.dataset.address,s.view.echo])));
  assert.deepEqual(sent,{t1:'E1',t2:'E2',t3:'E3',t4:'E4'});
  await p.click('.terminalPane[data-address=t4] .paneMax');await ready(p,1);
  await p.click('#paneRestore');await ready(p,4);
  console.log('PASS 4 independent HC PTYs, isolated echo, Zstd, maximize and restore');
  await p.close();
  await stop();await start();
  const mobile=await newPage(true);
  let connects=0;mobile.on('websocket',ws=>{if(ws.url().includes('/attach'))++connects});
  await mobile.evaluate(()=>openTab(rows.find(t=>t.Address==='t1')));
  await ready(mobile,1);
  assert.equal(await mobile.locator('.paneCount').innerText(),'1/4');
  assert.equal(connects,1);
  await mobile.tap('.paneCount');await mobile.tap('[data-address=t4].paneChoice');await ready(mobile,1);
  assert.equal(connects,2);
  assert.equal(await mobile.locator('.terminalPane:visible').count(),1);
  assert.equal(await mobile.locator('.paneCount').innerText(),'4/4');
  assert.deepEqual((await api({op:'list',includePanes:true})).groups,snapshot.groups);
  await mobile.close();
  console.log('PASS same group after service restart on fresh phone browser, only selected PTY attached');
}
async function typing(){
  const p=await newPage(false);
  await p.evaluate(()=>openTab(rows.find(t=>t.Address==='t1')));
  await ready(p,4);
  await p.waitForFunction(()=>[...mounted.values()].every(s=>s.view.output?.active()));
  await p.waitForTimeout(500);
  await p.evaluate(()=>{
    active.focus();
    const f=active.frame.contentWindow,term=f.amberTerminal,receive=f.receive,after=term.afterPaint;
    const trace=window.trace=[];
    let returned=0,painted=0;
    f.addEventListener('keydown',e=>trace.push({start:performance.now(),key:e.key.charCodeAt(0)}),true);
    f.receive=(bytes,...hints)=>{
      for(const b of bytes){
        const t=trace[returned++];
        if(t?.key!==b)throw Error('echo mismatch');
        t.reply=performance.now()-t.start;
      }
      receive(bytes,...hints);
    };
    term.afterPaint=ms=>{
      while(painted<returned){
        const t=trace[painted++];
        t.ms=performance.now()-t.start;
      }
      after(ms);
    };
  });
  fs.writeFileSync(path.join(tmp,'typing'),'1');
  fs.writeFileSync(path.join(tmp,'trigger'),String(Date.now()/1000+.1));
  await p.waitForTimeout(150);
  await p.keyboard.type('abcdefghij'.repeat(10),{delay:22});
  await p.waitForFunction(()=>trace.length===100&&trace.every(t=>Number.isFinite(t.ms)));
  const times=await p.evaluate(()=>trace.map(t=>({total:t.ms,reply:t.reply,draw:t.ms-t.reply})));
  console.log('3 busy panes + 100 keys, keydown to matching PTY paint in ms [p50,p95,p99,max]');
  for(const metric of ['total','reply','draw']){
    const sorted=times.map(t=>t[metric]).sort((a,b)=>a-b);
    console.log(metric,[49,94,98,99].map(i=>+sorted[i].toFixed(2)));
  }
  await p.close();
}
async function bench(baseline){
  const p=await newPage(false,baseline);
  await p.evaluate(()=>openTab(rows.find(t=>t.Address==='t1')));
  await ready(p,4);
  await p.waitForFunction(()=>[...mounted.values()].every(s=>s.view.output?.active()));
  await p.waitForTimeout(460);
  await p.evaluate(()=>{
    for(const s of mounted.values()){
      const f=s.view.frame.contentWindow,term=f.amberTerminal,receive=f.receive,after=term.afterPaint;
      const stats=s.stats={writes:0,paints:0,parse:0,paint:0,bytes:[],addr:s.el.dataset.address};
      f.receive=(b,...hints)=>{
        stats.bytes.push(b.slice());stats.writes++;
        const at=performance.now();
        receive(b,...hints);stats.parse+=performance.now()-at;
      };
      term.afterPaint=ms=>{stats.paints++;stats.paint+=ms;after(ms)};
    }
  });
  fs.writeFileSync(path.join(tmp,'trigger'),String(Date.now()/1000+.3));
  await p.waitForTimeout(3800);
  const stats=await p.evaluate(async()=>Promise.all([...mounted.values()].map(async s=>{
    const {bytes,addr,writes,paints,parse,paint}=s.stats;
    const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data))).map(v=>v.toString(16).padStart(2,'0')).join('');
    const data=await new Blob(bytes).arrayBuffer();
    const canvas=s.view.frame.contentDocument.querySelector('#term canvas');
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    return {addr,paints,writes,parseDrawMs:+(paint+parse).toFixed(1),length:data.byteLength,hash:await hash(data),image:await hash(pixels)};
  })));
  await p.close();
  assert.ok(stats.every(s=>s.length>48000&&s.paints>0));
  const order=stats.sort((a,b)=>a.addr.localeCompare(b.addr));
  console.log(baseline?'all-fast':'priority',JSON.stringify(order.map(({hash,image,...row})=>row)));
  return order;
}
(async()=>{
  try{
    assert.equal(terminals().length,0);empty=true;
    fs.writeFileSync(path.join(tmp,'pty.py'),tool);
    for(let i=1;i<=4;i++){
      const name=session+'-'+i;
      const t=JSON.parse(hc('run','--bg','--no-parent','--no-notify','--name',name,'--cwd',tmp,'/usr/bin/python3','-u',path.join(tmp,'pty.py'),String(i)));
      assert.equal(t.cwd,tmp);assert.equal(t.name,name);
      identities.push(t);
    }
    const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
    port=probe.address().port;await new Promise(done=>probe.close(done));
    assert.ok(![1469,7823].includes(port));base='http://127.0.0.1:'+port;
    await start();
    const old=await api({op:'list'});assert.equal(old.length,4);
    const current=await api({op:'list',includePanes:true});assert.deepEqual(current.groups,[]);
    const keys=current.tabs.map(t=>t.Address+'#'+t.Created);
    await assert.rejects(api({op:'panes',change:{keys,groups:[keys]}},{Origin:'http://another.invalid'}),/403/);
    await assert.rejects(api({op:'panes',change:{keys,groups:[[keys[0],keys[0]]]}}),/409/);
    browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
    await setup();
    const samples=[[],[]];let expected;
    for(let i=0;i<rounds;i++)for(const mode of i%2?[false,true]:[true,false]){
      const stats=await bench(mode);
      const verify=stats.map(({addr,length,hash,image})=>({addr,length,hash,image}));
      if(!expected)expected=verify;else assert.deepEqual(verify,expected);
      samples[+!mode].push(stats);
    }
    if(samples[0].length){
      const report=(items)=>Object.fromEntries(['paints','writes','parseDrawMs'].map(metric=>[metric,items.reduce((n,round)=>n+round.reduce((v,s)=>v+s[metric],0),0)/items.length]));
      console.log('Totals per round: equal PTY byte hashes and final RGBA pixels',samples.map(report));
    }
    await typing();
    assert.deepEqual(errors,[]);
  }finally{
    await browser?.close();await stop();
    if(empty){
      const mine=terminals();
      for(const t of identities)if(mine.find(x=>x.name===t.name&&x.address===t.address&&x.cwd===tmp)){
        hc('kill',t.address);hc('rm',t.address);
      }
      if(!terminals().length){hc('server','stop');fs.rmSync(tmp,{recursive:true,force:true});console.log('Cleaned isolated HC session')}
    }
  }
})().catch(e=>{console.error(e);process.exitCode=1});
