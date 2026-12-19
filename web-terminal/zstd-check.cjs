// Run by TestOutputBrowser against a private framed echo subprocess.
// No real terminal input, clipboard, user HC session or external network.
const {chromium}=require('playwright');
const {strict:assert}=require('node:assert');
const net=require('node:net');
const {once}=require('node:events');
const base=process.argv[2];
assert.match(base,/^http:\/\/amber\.test:\d+$/);
assert.equal(process.env.AMBER_ECHO_FIXTURE,'1');
const port=+new URL(base).port;
assert.ok(port>1024&&![1469,7823].includes(port));
const errors=[];
let slow=false,shapedBytes=0;
const link={bps:125000,oneWay:40};

// TCP shaping after the upgrade, below the WebSocket framing layer.
// Chromium throttling alone need not throttle upgraded socket traffic.
// Both directions get delay, only the server-to-client path is rate limited.
function pipe(from,to,limited,delay){
  let next=0,timer;
  const queue=[];
  function drain(){
    timer=null;
    while(queue.length&&!to.destroyed){
      const wait=queue[0].at-performance.now();
      if(wait>0){timer=setTimeout(drain,Math.ceil(wait));return}
      to.write(queue.shift().part);
    }
  }
  from.on('data',buf=>{
    if(!limited()||!slow){to.write(buf);return}
    const down=!delay;
    if(down)shapedBytes+=buf.length;
    for(let i=0;i<buf.length;i+=4096){
      const part=buf.subarray(i,i+4096),now=performance.now();
      next=Math.max(now,next)+(down?part.length*1000/link.bps:0);
      // One FIFO per direction. Independent timers can invert the order
      // of two small packets whose delivery times round to the same ms.
      queue.push({part,at:next+link.oneWay});
    }
    if(!timer)drain();
  });
  from.on('error',()=>from.destroy());
  from.on('close',()=>{clearTimeout(timer);to.destroy()});
}
const proxy=net.createServer(client=>{
  const server=net.connect(port,'127.0.0.1');
  client.setNoDelay();server.setNoDelay();
  let attach=false;
  client.on('data',buf=>{if(!attach&&buf.toString('ascii',0,12).startsWith('GET /attach'))attach=true});
  pipe(client,server,()=>attach,true);
  pipe(server,client,()=>attach,false);
});

async function createPage(browser,touch=false,query='',configure){
  const page=await browser.newPage({viewport:touch?{width:320,height:598}:{width:1190,height:776},hasTouch:touch,isMobile:touch,colorScheme:'dark'});
  page.setDefaultTimeout(5500);
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(()=>{
    window.streams=[];
    window.loads=0;
    const original=window.WebSocket;
    window.WebSocket=class extends original {
      constructor(...args){
        super(...args);
        if(!this.url.endsWith('/attach'))return;
        const log=this.log={in:[],credits:0,send:[],keys:0};
        streams.push(this);
        this.addEventListener('message',({data})=>{
          if(typeof data==='string'){
            log.reply=JSON.parse(data);
            if(window.benchHook)hook();
            return;
          }
          const b=new Uint8Array(data);
          log.in.push([b.length,b[0],b[1]]);
        });
      }
      send(msg){
        if(this.log){
          if(typeof msg==='string'){
            const m=JSON.parse(msg);
            if(m.op==='credit')this.log.credits+=m.count;
            else this.log.send.push(m);
            // A pre-negotiation bridge ignores fields it doesn't know.
            if(window.legacyBridge&&m.address){
              const {output,deferOutput,...old}=m;
              msg=JSON.stringify(old);
            }
          }else this.log.keys++;
        }
        return super.send(msg);
      }
    };
    window.hook=()=>{
      const ws=streams.at(-1),f=active.frame.contentWindow,receive=f.receive;
      ws.received=[];ws.receivedSize=0;
      if(window.benchHook){
        const ctx=f.document.querySelector('#term canvas').getContext('2d'),fill=ctx.fillText;
        let reported=0;
        ctx.fillText=function(...args){
          const result=fill.apply(this,args);
          const n=ws.receivedSize;
          if(n>reported){
            reported=n;
            queueMicrotask(()=>window.benchHook(n));
          }
          return result;
        };
      }
      f.receive=(bytes,...hints)=>{
        ws.received.push(new Uint8Array(bytes));ws.receivedSize+=bytes.length;
        const completion=receive(bytes,...hints);
        ws.observe?.(bytes);
        return completion;
      };
    };
    window.contents=ws=>{
      const bytes=new Uint8Array(ws.receivedSize);
      let offset=0;
      for(const p of ws.received){bytes.set(p,offset);offset+=p.length}
      return Array.from(bytes);
    };
  });
  if(configure)await configure(page);
  await page.goto(base+'/'+query);
  await page.waitForFunction(()=>loaded&&rows.length===2);
  return page;
}
async function connect(p,index=0){
  await p.evaluate(i=>openTab(rows[i]),index);
  await p.waitForFunction(i=>active?.active()&&current===id(rows[i]),index);
}
const untilCredit=(p,n,idx=0)=>p.waitForFunction(([i,v])=>streams[i].log.credits===v,[idx,n]);
async function roundTrip(p,parts,idx=0){
  await p.evaluate(({parts,idx})=>{for(const part of parts)streams[idx].send(new Uint8Array(part))},{parts:parts.map(b=>Array.from(b)),idx});
  const want=Buffer.concat(parts);
  await untilCredit(p,want.length,idx);
  const actual=await p.evaluate(i=>contents(streams[i]),idx);
  assert.ok(want.equals(Buffer.from(actual)),'terminal bytes changed');
}
async function check(browser,touch){
  const p=await createPage(browser,touch);
  await connect(p);
  await p.waitForFunction(()=>active.output.active());
  assert.equal(await p.evaluate(()=>streams[0].log.send[0].output),'zstd-stream-v1');
  await p.evaluate(()=>hook());
  const text=Buffer.from('\x1b[2K\r\x1b[38;2;36;189;166m正在验证中文 ⚡️\x1b[0m 00:42 192 KiB\r\n'.repeat(90));
  const raw=Buffer.from([0,1,0,2,65,0]);
  const split=Buffer.from('中文');
  const img=Buffer.from('\x1b_Ga=T,q=2,f=24,s=1,v=1,i=232;AQID\x1b\\');
  const large=Buffer.alloc(65536,32);
  // A raw block after discarded compression must not enter history. Use
  // deterministic bytes and no escapes so the echo terminal stays inert.
  const noise=Buffer.alloc(65536);
  let seed=42;
  for(let i=1;i<noise.length;i++){
    seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
    noise[i]=(seed&255)===27?32:seed;
  }
  const redraws=Array.from({length:64},(_,i)=>Buffer.from('\x1b[?25l\x1b[45;3H⠼ Running '+String(i).padStart(3)+'ms\x1b[K\x1b[?25h'));
  const parts=[raw,...redraws,text,split.subarray(0,1),split.subarray(1),img.subarray(0,8),img.subarray(8),text,large,noise,text];
  await roundTrip(p,parts);
  const log=await p.evaluate(()=>streams[0].log);
  assert.ok(log.in.some(([n,b,k])=>b===0&&k===1)&&log.in.some(([n,b,k])=>b===0&&k===2));
  assert.equal(log.in[0][0],raw.length+1);
  const redrawWire=log.in.slice(1,1+redraws.length).reduce((sum,[n])=>sum+n,0);
  assert.ok(redrawWire*2<Buffer.concat(redraws).length,'short status updates lost their history');
  assert.equal(log.in[2+redraws.length][0],1);
  assert.deepEqual(log.in.at(-2),[65537,0,0]);
  assert.equal(log.in.at(-1)[2],1,'must restart after discarding a block');
  const bar=await p.locator('#stage iframe').boundingBox();
  if(touch)await p.tap('#toggle');
  await p.waitForSelector('#compression');
  assert.ok(await p.evaluate(()=>{const e=get('compression').parentElement;return e.scrollWidth<=e.clientWidth+1}));
  if(touch)await p.tap('#compression');else await p.click('#compression');
  assert.match(await p.innerText('#toast'),/节省 .*%/);
  assert.deepEqual(await p.locator('#stage iframe').boundingBox(),bar);
  if(process.env.AMBER_NAV_SHOTS)await p.screenshot({path:process.env.AMBER_NAV_SHOTS+'/'+(touch?'phone':'wide')+'-zstd.png'});
  await p.evaluate(()=>{
    window.hits=0;const decode=active.output.decode;
    active.output.decode=p=>{hits++;return decode(p)};
  });
  await connect(p,1);
  await p.waitForFunction(()=>active.output.active());
  await p.evaluate(()=>hook());
  await p.evaluate(data=>streams[0].send(new Uint8Array(data)),Array.from(text));
  await p.waitForFunction(n=>streams[0].log.in.length>n,log.in.length);
  assert.deepEqual(await p.evaluate(()=>[hits,streams[0].log.credits]),[0,log.credits]);
  await roundTrip(p,[text,text],1);
  assert.equal(await p.evaluate(()=>streams[1].log.in[0][2]),1);
  await connect(p);
  await untilCredit(p,log.credits+text.length);
  assert.equal(await p.evaluate(()=>streams.length===2&&hits===1),true);
  assert.ok(Buffer.concat([...parts,text]).equals(Buffer.from(await p.evaluate(()=>contents(streams[0])))));
  // Disconnect, attach with a new dictionary, then reject a malformed
  // block. Recovery must negotiate raw and never replay the previous key.
  await p.evaluate(()=>streams[0].close());
  await p.waitForFunction(()=>streams.length===3&&active?.active()&&active.output?.active());
  await p.evaluate(()=>hook());await roundTrip(p,[text],2);
  assert.equal(await p.evaluate(()=>streams[2].log.in[0][2]),1);
  await p.evaluate(()=>streams[2].dispatchEvent(new MessageEvent('message',{data:Uint8Array.of(0,1,255,255,8,9).buffer})));
  await p.waitForFunction(()=>streams.length===4&&active?.active()&&!active.output);
  assert.equal(await p.evaluate(()=>streams[3].log.keys),0);
  await p.evaluate(()=>hook());await roundTrip(p,[raw,text],3);
  assert.equal(await p.evaluate(()=>streams[3].log.reply),'ready');
  assert.equal(await p.evaluate(()=>get('compression').hidden),true);
  await p.close();
  console.log('PASS',touch?'phone':'desktop','streaming, split UTF-8/Kitty, 64 KiB, credit, stats, parked tabs, reconnect and corrupt-stream fallback');
}

// Fill the same 256 KiB output window as the tested HC client, pausing
// halfway through the first window. Only real renderer credit refills it.
async function busyTab(browser,packed){
  const p=await createPage(browser,packed,packed?'':'?zstd=0');
  await connect(p);
  if(packed)await p.waitForFunction(()=>active.output.active());
  await p.evaluate(()=>{
    hook();
    const ws=streams[0],send=ws.send.bind(ws);
    const rowsOfText=[];
    for(let i=0;i<17000;i++){
      rowsOfText.push(i%7===0?
        '\x1b[?2026h\x1b[2K\r⠏ 检查 '+i+' / 17000 \x1b[?2026l':
        '\x1b[38;5;108mPASS\x1b[0m  internal/stream/模块_'+i+'.go  校验通过 '+i%97+' ms\r\n');
    }
    const data=ws.expected=new TextEncoder().encode(rowsOfText.join(''));
    const sizes=[31,8191,1024,65536,17000,32109,3];
    let next=0,sent=0;
    function produce(){
      const end=Math.min(data.length,ws.log.credits+256*1024);
      while(sent<end){
        const n=Math.min(end-sent,sizes[next++%sizes.length]);
        send(data.subarray(sent,sent+n));sent+=n;
      }
    }
    ws.send=m=>{
      send(m);
      if(typeof m==='string'&&JSON.parse(m).op==='credit')produce();
    };
    ws.observe=()=>{
      if(ws.receivedSize<80*1024)return;
      ws.observe=null;
      // The current synchronous turn can finish before the switch.
      queueMicrotask(()=>{
        ws.parked=ws.receivedSize;
        openTab(rows[1]);
      });
    };
    produce();
  });
  await p.waitForFunction(()=>streams.length===2&&active?.active()&&current===id(rows[1])&&streams[0].parked);
  assert.ok(await p.evaluate(()=>streams[0].receivedSize===streams[0].parked),'parked terminal consumed queued data');
  await p.evaluate(()=>hook());
  await roundTrip(p,[Buffer.from('second tab 第二个终端')],1);
  assert.ok(await p.evaluate(()=>streams[0].receivedSize===streams[0].parked&&streams[0].log.credits<=streams[0].parked));
  await connect(p);
  await p.waitForFunction(()=>streams[0].log.credits>=streams[0].expected.length);
  const result=await p.evaluate(()=>{
    const ws=streams[0];
    let offset=0;
    for(const b of ws.received){
      if(b.length>128*1024)throw Error('unbounded Ghostty write');
      for(const c of b)if(c!==ws.expected[offset++])throw Error('byte mismatch at '+offset);
    }
    return {sockets:streams.length,expected:ws.expected.length,credit:ws.log.credits,total:offset};
  });
  assert.equal(result.sockets,2);
  assert.equal(result.credit,result.expected);
  assert.equal(result.total,result.expected);
  await p.close();
  console.log('PASS',packed?'Zstd':'raw','burst + parked tab, no reconnect, identical bytes and credit',result.total);
}

async function fallback(browser){
  for(const test of ['off','late','failed','old']){
    let unlock;
    const hold=new Promise(r=>{unlock=r});
    let fetches=0;
    const p=await createPage(browser,false,test==='off'?'?zstd=0':'',async page=>{
      await page.route('**/zstd.wasm*',async route=>{
        fetches++;
        if(test==='late')await hold;
        if(test==='failed')return route.abort();
        return route.continue();
      });
      if(test==='old')await page.addInitScript(()=>{window.legacyBridge=true});
    });
    await connect(p);
    await p.evaluate(()=>hook());
    const input=Buffer.from('\x00abc'.repeat(200));
    await roundTrip(p,[input]);
    if(test==='late'){
      assert.equal(await p.evaluate(()=>streams[0].log.send[0].deferOutput),true);
      unlock();
      await p.waitForFunction(()=>active.output.active());
      await p.evaluate(()=>streams[0].send(new Uint8Array(4096).fill(65)));
      await untilCredit(p,input.length+4096);
      assert.equal(await p.evaluate(()=>streams[0].log.in.at(-1)[2]),1);
      assert.equal(await p.evaluate(()=>streams.length),1);
    }else{
      assert.ok(await p.evaluate(()=>get('compression').hidden));
      assert.equal(fetches,test==='off'?0:1);
      if(test==='old'){
        assert.equal(await p.evaluate(()=>streams[0].log.send[0].output),'zstd-stream-v1');
        assert.equal(await p.evaluate(()=>streams[0].log.reply),'ready');
      }
    }
    await p.close();
  }
  console.log('PASS disabled, slow and unavailable decoder, old server, no blocking first output');
}
async function run(){
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
  const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH,headless:true,
    args:['--no-proxy-server','--host-resolver-rules=MAP amber.test 127.0.0.1:'+proxy.address().port]});
  try{
    if(process.env.AMBER_ZSTD_BENCH==='1')await measure(browser);
    else{
      await check(browser,false);await check(browser,true);
      await busyTab(browser,false);await busyTab(browser,true);
      await fallback(browser);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();proxy.close()}
}
run().catch(e=>{console.error(e,errors);process.exit(1)});

async function measure(browser){
  const first=+process.env.AMBER_FIRST,burst=+process.env.AMBER_BURST;
  const rounds=5,samples=[[],[]],idleCount=9;
  function median(v){return [...v].sort((a,b)=>a-b)[Math.floor(v.length/2)]}
  let reference;
  slow=true;
  for(let i=0;i<rounds;i++)for(const enabled of i%2?[1,0]:[0,1]){
    const p=await createPage(browser,false,enabled?'':'?zstd=0');
    const startBytes=shapedBytes;
    const result=await p.evaluate(async({first,burst,idleCount})=>{
      // Observe both the write acknowledgement and the end of its actual
      // canvas draw. The two can occur in either order.
      let completed=0,painted=0,resolve,target,watchdog;
      const until=n=>new Promise((r,j)=>{
        resolve=r;target=n;
        watchdog=setTimeout(()=>j(Error('missing output '+completed+' of '+n)),6000);
      });
      const finish=()=>{
        if(completed>=target&&painted>=target){clearTimeout(watchdog);resolve(performance.now())}
      };
      window.benchHook=n=>{painted=n;finish()};
      const initial=until(first);
      const start=performance.now();
      openTab(rows[0]);
      const dispatch=active.message;
      active.message=m=>{
        dispatch(m);
        if(m.op!=='credit')return;
        completed+=m.count;
        finish();
      };
      const firstMs=(await initial)-start,ws=streams[0];
      const firstBytes=ws.log.in.reduce((n,frame)=>n+frame[0],0);
      const idle=[];
      for(let i=0;i<idleCount;i++){
        const key=until(completed+1),at=performance.now();active.typeText('k');
        idle.push((await key)-at);
      }
      const block=until(completed+burst+1);
      const at=performance.now();
      active.typeText('amber:burst');
      await new Promise(r=>setTimeout(r,60));
      const echoAt=performance.now();
      active.typeText('r');
      const end=await block;
      const totalBytes=ws.log.in.reduce((n,frame)=>n+frame[0],0);
      const packed=!!active.output?.active();
      const body=contents(ws);
      const parts=[];
      for(let start=0;start<body.length;start+=8192)parts.push(btoa(String.fromCharCode(...body.slice(start,start+8192))));
      return {packed,firstMs,idle,burstMs:end-at,echoMs:end-echoAt,firstBytes,totalBytes,parts};
    },{first,burst,idleCount});
    const body=Buffer.concat(result.parts.map(part=>Buffer.from(part,'base64')));
    delete result.parts;
    assert.equal(body.length,first+idleCount+burst+1);
    assert.equal(body.at(-1),114,'expected last echoed key after burst in round '+i+' enabled '+enabled);
    if(!reference)reference=body;
    assert.ok(body.equals(reference),'A/B outputs differ');
    assert.equal(result.packed,!!enabled);
    assert.ok(shapedBytes-startBytes>=result.totalBytes,'shaper unexpectedly bypassed');
    samples[enabled].push(result);
    await p.close();
  }
  console.log('Downlink',link.bps*8,'bit/s, simulated RTT',link.oneWay*2,'ms, samples',rounds,'each, identical bytes',reference.length);
  for(const [i,set] of samples.entries()){
    const report={};
    for(const name of ['firstMs','idle','burstMs','echoMs','firstBytes','totalBytes']){
      const values=set.flatMap(entry=>entry[name]);
      report[name]=+median(values).toFixed(1);
    }
    console.log(i?'Zstd':'Plain',JSON.stringify(report));
  }
  assert.ok(median(samples[1].map(v=>v.totalBytes))<reference.length*0.5);
  assert.ok(median(samples[1].map(v=>v.burstMs))<median(samples[0].map(v=>v.burstMs))*0.7);
}
