import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../tunnel/internal/desktop/ui/terminal-batch.js',import.meta.url),'utf8');
const K=1024;
function harness(rate=.9,completion,mobile=false){
  let at=0,stamp=0,id=0,visible=true,errors=0,decoded=0;
  let foreground=true;
  const timers=new Map();
  const frames=new Map(),writes=[],priority=[],first=[],memory=new Uint8Array(64*K);
  const ctx={
    window:{},performance:{now:()=>at},
    setTimeout(fn,delay){timers.set(id,{fn,due:at+delay});return id++},
    clearTimeout:index=>timers.delete(index),
    requestAnimationFrame:fn=>{frames.set(id,fn);return id++},
    cancelAnimationFrame:index=>frames.delete(index)
  };
  vm.runInNewContext(source,ctx);
  const queue=ctx.window.createTerminalBatcher({
    mobile,visible:()=>visible,
    foreground:()=>foreground,
    decode(part){
      if(!part.kind)return part;
      if(part.bad)throw Error('broken block');
      decoded++;
      // The decoder overwrites its output on every call, like the real WASM.
      memory.set(part.data);
      return memory.subarray(0,part.length);
    },
    receive(b,echo,reply){writes.push(Buffer.from(b));priority.push(echo);first.push(reply);at+=rate*b.length/(64*K);return completion?.()},
    invalid(){errors++;queue.clear()}
  });
  return {queue,frames,writes,priority,first,timers,
    set foreground(v){foreground=v;if(v)queue.resume()},
    get decoded(){return decoded},get errors(){return errors},
    set rate(value){rate=value},
    push(b){queue.push(b)},
    hide(){visible=false;queue.pause()},
    show(){visible=true;queue.resume()},
    frame(dt=1000/60,delay=0){
      stamp+=dt;at=Math.max(stamp+delay,at);
      for(const [i,timer] of [...timers])if(at>=timer.due&&timers.delete(i))timer.fn();
      for(const [i,fn] of [...frames])if(frames.delete(i))fn(stamp);
    },
    finish(){for(let i=0;frames.size&&i<500;i++)this.frame();assert.equal(frames.size,0)}
  };
}
const block=data=>({kind:2,length:data.length,data});
const size=chunks=>chunks.reduce((n,b)=>n+b.length,0);

test('first bytes and key echoes bypass batching, queued tails join the pending paint',()=>{
  const h=harness();
  h.push(Buffer.from('A'));
  assert.equal(h.writes.length,1);
  h.push(Buffer.from('B'));
  h.push(Buffer.from('C'));
  assert.equal(h.frames.size,1);
  h.queue.beforePaint();
  assert.deepEqual(h.writes.map(x=>x.toString()),['A','BC']);
  h.queue.expectEcho();
  h.push(Buffer.from('回'));
  assert.equal(h.writes.at(-1).toString(),'回');
  assert.equal(h.frames.size,0);
  h.frame(7); // Past the split-reply window, before an idle interval.
  h.push(Buffer.from('D'));
  assert.equal(h.frames.size,1);
  h.queue.expectEcho();h.push(Buffer.from('E'));
  assert.equal(h.writes.at(-1).toString(),'DE');
  h.finish();
  assert.equal(Buffer.concat(h.writes).toString(),'ABC回DE');
});

test('echo priority requires actual output and is bounded across raw and compressed fragments',()=>{
  const h=harness();
  h.queue.expectEcho(3);
  assert.equal(h.frames.size,0);
  assert.deepEqual(h.writes,[]);
  const data=Buffer.from('中!');
  h.push(data.subarray(0,1)); h.push(block(data.subarray(1,2)));
  h.push(data.subarray(2,3)); h.push(data.subarray(3));
  assert.deepEqual(h.priority,[true,true,true]);
  h.finish();
  assert.deepEqual(h.priority,[true,true,true,false]);
  assert.deepEqual(h.first,[true,false,false,false]);
  assert.deepEqual(Buffer.concat(h.writes),data);
  h.queue.expectEcho();h.frame(400);h.push(Buffer.from('late'));
  h.queue.expectEcho();h.hide();h.push(Buffer.from('parked'));h.show();h.finish();
  assert.deepEqual(h.priority.slice(-2),[false,false]);
});

test('pastes, multiline logs and a pending backlog use frame-paced paints',()=>{
  const h=harness();
  for(const [length,reply] of [[65,'pasted'],[1,'line\nline\n'],[1,'x'.repeat(4097)]]){
    h.queue.expectEcho(length);h.push(Buffer.from(reply));h.finish();
    assert.equal(h.priority.at(-1),false);
  }
  h.push(Buffer.alloc(5000));h.queue.expectEcho();h.push(Buffer.from('x'));h.finish();
  assert.equal(h.priority.includes(true),false);
});

test('delayed replies to several keys keep priority across separate frames, then expire',()=>{
  const h=harness();
  for(let i=0;i<10;i++)h.queue.expectEcho();
  for(let i=0;i<5;i++){
    h.frame(14);
    h.push(Buffer.from('k'));
    h.queue.beforePaint();
  }
  assert.deepEqual(h.priority,[true,true,true,true,false]);
  assert.deepEqual(h.first,[true,true,true,true,false]);
  h.finish();
});

test('burst processing grows with spare time and shrinks after an expensive write',()=>{
  const h=harness(.8);
  h.hide();
  for(let i=0;i<30;i++)h.push(Buffer.alloc(64*K,i));
  h.show();
  assert.equal(h.frames.size,1);
  h.frame();
  assert.equal(size(h.writes),256*K);
  assert.equal(Math.max(...h.writes.map(x=>x.length)),128*K);
  h.rate=6;
  h.frame();
  const before=h.writes.length;
  h.frame();
  assert.ok(size(h.writes.slice(before))<=80*K);
  assert.ok(h.writes.at(-1).length<=48*K);
  h.finish();
  assert.equal(size(h.writes),30*64*K);
});

test('a fast sustained burst uses available frame time, then falls back on a missed frame or gesture',()=>{
  const h=harness(.5);
  h.hide();
  for(let i=0;i<32;i++)h.push(Buffer.alloc(64*K,i));
  h.show();
  function advance(dt){
    const before=size(h.writes);h.frame(dt);return size(h.writes)-before;
  }
  assert.equal(advance(),256*K);
  assert.equal(advance(),512*K);
  assert.equal(advance(48),256*K);
  h.queue.gesture();
  assert.equal(advance(),256*K);
  h.hide();h.show();
  assert.equal(advance(),256*K);
  h.finish();
  assert.equal(size(h.writes),2048*K);
});

test('repeated log fragments join before paint, while echoes and gestures never wait for another packet',()=>{
  const h=harness(),head=Buffer.alloc(1024,65),body=Buffer.alloc(22*K,66);
  h.push(body);h.frame(50);
  h.push(head);
  assert.equal(h.writes.length,1);
  h.frame(1); // same burst as the head
  h.push(block(body));h.frame();
  assert.ok(h.writes[1].equals(Buffer.concat([head,body])));
  h.frame(50);h.push(head);h.frame(1);h.frame();
  assert.ok(h.writes[2].equals(head),'no subsequent packets');
  h.frame(50);h.push(body);h.frame(50);
  h.queue.expectEcho();h.push(head);
  assert.equal(h.priority.at(-1),true);
  h.frame(50);h.queue.gesture();h.push(head);
  assert.equal(h.writes.length,6);
  h.hide();h.show();h.push(head);
  assert.equal(h.writes.length,7);
});

test('affordable large tails join the current paint without overrunning its budget',()=>{
  const h=harness(.7);
  h.push(Buffer.alloc(32*K));h.push(block(Buffer.alloc(23*K)));
  h.queue.beforePaint();
  assert.equal(size(h.writes),55*K);
  assert.equal(h.frames.size,0);
  const slow=harness(9);
  slow.push(Buffer.alloc(32*K));slow.push(Buffer.alloc(23*K));
  slow.queue.beforePaint();
  assert.ok(size(slow.writes)>=32*K&&size(slow.writes)*9/(64*K)<=1000/60*.4);
  slow.finish();
  assert.equal(size(slow.writes),55*K);
});

test('measured paint cost returns spare time to parsing only during a continuous burst',()=>{
  const frameBytes=paint=>{
    const h=harness(2);
    h.hide();
    for(let i=0;i<28;i++)h.push(Buffer.alloc(64*K,i));
    h.show();h.frame();
    const before=size(h.writes);
    h.queue.afterPaint(paint);
    h.frame();
    return size(h.writes)-before;
  };
  assert.ok(frameBytes(1)>frameBytes(NaN));
  assert.ok(frameBytes(11)<frameBytes(NaN));
  assert.ok(frameBytes(1)<=320*K);
});

test('a late callback spends less of the same frame and catches up when on time',()=>{
  const h=harness(2);
  h.hide();
  const input=Array.from({length:30},(_,i)=>Buffer.alloc(64*K,i));
  for(const b of input)h.push(b);
  h.show();h.frame();h.queue.afterPaint(2);
  function frame(delay){
    const before=size(h.writes);
    h.frame(1000/60,delay);
    return size(h.writes)-before;
  }
  const normal=frame(0),late=frame(6),missed=frame(18);
  assert.ok(normal>late&&late>missed&&missed>0);
  // The previous 18 ms delay also spills into the following callback.
  assert.ok(frame(0)>missed);
  assert.equal(frame(0),normal);
  h.finish();
  assert.deepEqual(Buffer.concat(h.writes),Buffer.concat(input));
});

test('gestures and high refresh rates leave extra time for drawing and input',()=>{
  function at(rate,gesture=false){
    const h=harness(2);
    h.hide();
    for(let i=0;i<30;i++)h.push(Buffer.alloc(64*K,i));
    h.show();
    for(let i=0;i<6;i++)h.frame(1000/rate);
    if(gesture)h.queue.gesture();
    const before=h.writes.length;
    h.frame(1000/rate);
    return size(h.writes.slice(before));
  }
  assert.ok(at(120)<at(60));
  assert.ok(at(60,true)<at(60));
});

test('park, resume and arbitrary splits preserve compressed history and raw bytes',()=>{
  const h=harness(4),parts=[];
  h.hide();
  for(let i=1;i<39;i++){
    const data=Buffer.alloc(i%4===0?411:(61*K+i*11),i);
    h.push(i%4===0?data:block(data));parts.push(data);
  }
  assert.equal(h.frames.size,0);
  assert.equal(h.decoded,0);
  h.show();h.frame();const at=h.decoded;
  h.hide();h.frame();assert.equal(h.decoded,at);
  h.show();h.finish();
  assert.equal(h.decoded,parts.filter(p=>p.length!==411).length);
  assert.ok(Buffer.concat(h.writes).equals(Buffer.concat(parts)));
  assert.equal(h.errors,0);
});

test('tiny fragmented output does not reorder, drop or spin on frame id zero',()=>{
  const h=harness();
  const data=Buffer.alloc(20001);
  for(let i=0;i<data.length;i++){data[i]=i&255;h.push(data.subarray(i,i+1))}
  assert.equal(h.frames.size,1);
  h.finish();
  assert.ok(Buffer.concat(h.writes).equals(data));
  assert.ok(h.writes.length<64);
});

test('dense synchronized redraws end on complete updates without splitting off unrelated controls',()=>{
  const open='\x1b[?2026h',close='\x1b[?2026l';
  const whole=Buffer.from(open+'字'.repeat(200)+close);
  for(let split=1;split<=open.length;split++){
    const h=harness();
    h.push(block(Buffer.concat([whole,Buffer.from(open.slice(0,split))])));
    assert.ok(h.writes[0].equals(whole));
    h.queue.beforePaint();
    assert.equal(h.writes.length,1);
    h.push(block(whole.subarray(split)));
    h.finish();
    assert.ok(Buffer.concat(h.writes).equals(Buffer.concat([whole,whole])));
  }
  const h=harness();
  const cursor=Buffer.concat([whole,Buffer.from('\x1b[?25h')]);
  h.push(cursor);
  assert.ok(h.writes[0].equals(cursor));
});

test('continuous synchronized output makes progress at every paint, even across scratch reuse and tab switches',()=>{
  const h=harness(1.3);
  const updates=Buffer.from(Array.from({length:7000},(_,i)=>
    '\x1b[?2026h\x1b[H'+i+' 模拟重绘 '+'.'.repeat(i%150)+'\x1b[?2026l').join(''));
  h.hide();
  let blocks=0;
  for(let i=0;i<updates.length;i+=17089){
    h.push(block(updates.subarray(i,i+17089)));blocks++;
  }
  h.show();
  let paints=0,previous=0;
  while(h.frames.size&&paints<30){
    h.frame();h.queue.beforePaint();
    const seen=size(h.writes);
    assert.ok(seen>previous);
    assert.equal(updates.subarray(seen-8,seen).toString(),'\x1b[?2026l');
    previous=seen;
    if(++paints===1){h.hide();h.frame();h.show()}
  }
  assert.ok(paints>1);
  assert.equal(h.frames.size,0);
  assert.equal(h.decoded,blocks);
  assert.ok(Buffer.concat(h.writes).equals(updates));
});

test('mobile restore waits for the last parser job, even after the byte queue drains',async()=>{
  const jobs=[];
  const h=harness(.2,()=>new Promise(resolve=>jobs.push(resolve)),true);
  h.hide();
  const data=Buffer.alloc(64*K,42);
  for(let i=0;i<8;i++)h.push(block(data));
  h.show();h.frame();
  assert.equal(h.queue.deferPaint(),true);
  while(size(h.writes)<8*data.length){
    jobs.splice(0).forEach(done=>done());
    await Promise.resolve();
    h.frame();
  }
  assert.equal(h.queue.deferPaint(),true);
  jobs.splice(0).forEach(done=>done());
  await Promise.resolve();
  assert.equal(h.queue.deferPaint(),false);
  assert.ok(Buffer.concat(h.writes).equals(Buffer.alloc(8*data.length,42)));
  assert.equal(h.frames.size+h.timers.size,0);
});

test('mobile first screen coalesces a burst but never waits for another packet',()=>{
  const h=harness(.5,undefined,true);
  for(let i=0;i<8;i++)h.push(Buffer.alloc(64*K));
  assert.equal(h.queue.deferPaint(),true);
  h.finish();
  assert.equal(h.queue.deferPaint(),false);
  assert.equal(size(h.writes),512*K);
  h.hide();h.show();
  assert.equal(h.queue.deferPaint(),false);
  assert.equal(h.frames.size+h.timers.size,0);
});

test('bounded mobile catch-up yields to input and never holds ordinary active output',()=>{
  for(const action of ['gesture','expectEcho','clear','deadline','desktop','active']){
    const h=harness(.5,undefined,action!=='desktop');
    h.push(Buffer.from('first'));
    assert.equal(h.queue.deferPaint(),false);
    if(action!=='active')h.hide();
    for(let i=0;i<24;i++)h.push(Buffer.alloc(64*K));
    if(action!=='active')h.show();
    if(action==='active'||action==='desktop'){
      assert.equal(h.queue.deferPaint(),false);
      continue;
    }
    assert.equal(h.queue.deferPaint(),true);
    if(action==='deadline'){h.frame(140);h.queue.resume()}
    else h.queue[action]();
    assert.equal(h.queue.deferPaint(),false);
    h.finish();
  }
});

test('corrupt blocks, oversized frames and unread output are bounded before delivery',()=>{
  for(const b of [Buffer.alloc(0),Buffer.alloc(64*K+1)]){
    const h=harness();h.push(b);assert.equal(h.errors,1);
  }
  const h=harness();
  h.hide();
  for(let i=0;i<32;i++)h.push(block(Buffer.alloc(64*K)));
  assert.equal(h.errors,0);
  h.push(Buffer.from('x'));
  assert.equal(h.errors,1);assert.equal(h.decoded,0);
  h.push(Buffer.from('safe'));
  h.push({kind:1,bad:true,length:12});
  h.show();h.finish();
  assert.equal(h.errors,2);
  assert.equal(h.writes.length,0);
  h.hide();h.push(Buffer.from('discard'));h.show();
  assert.equal(h.frames.size,1);
  h.queue.clear();h.finish();
  assert.equal(h.writes.length,0);
});

test('unfocused panes coalesce small fragments without idle ticks, promote immediately and retain paused credit',()=>{
  const h=harness(0);
  h.foreground=false;
  h.push(block(Buffer.from('first')));
  assert.equal(h.writes.length,1);
  for(const text of ['a','b','c']){h.frame(50);h.push(block(Buffer.from(text)))}
  assert.equal(h.decoded,1);
  assert.equal(h.frames.size,0);
  assert.equal(h.timers.size,1);
  h.frame(12);
  assert.equal(h.writes[1].toString(),'abc');
  assert.equal(h.timers.size+h.frames.size,0);
  h.push(block(Buffer.from('d')));
  h.foreground=true;
  assert.equal(h.timers.size,0);
  h.frame();assert.equal(h.decoded,5);
  h.foreground=false;
  h.push(block(Buffer.from('e')));h.hide();
  h.push(block(Buffer.from('f')));h.frame(1000);
  assert.equal(h.decoded,5);
  assert.equal(h.frames.size+h.timers.size,0);
  h.show();h.frame();
  assert.equal(Buffer.concat(h.writes).toString(),'firstabcdef');
  h.push(block(Buffer.from('g')));
  h.queue.clear();
  assert.equal(h.timers.size+h.frames.size,0);
});

test('a sustained secondary output stream keeps draining in byte order before its timer',()=>{
  const h=harness(1);
  h.foreground=false;
  const data=Array.from({length:36},(_,i)=>Buffer.alloc(32*K,i));
  for(const chunk of data)h.push(block(chunk));
  assert.equal(h.timers.size,0);
  assert.ok(h.frames.size);
  h.frame();
  assert.ok(h.decoded>1&&h.decoded<10);
  h.finish();
  assert.equal(h.errors,0);
  assert.deepEqual(Buffer.concat(h.writes),Buffer.concat(data));
});

test('slow worker bounds outstanding batches, resumes in order and drops stale completions',async()=>{
  const pending=[];
  const h=harness(.1,()=>new Promise(resolve=>pending.push(resolve)));
  const blocks=Array.from({length:24},(_,i)=>Buffer.alloc(64*K,i));
  for(const b of blocks)h.push(block(b));
  h.finish();
  assert.equal(pending.length,4);
  assert.ok(h.decoded<blocks.length);
  while(pending.length){
    pending.shift()();
    await Promise.resolve();
    h.finish();
    assert.ok(pending.length<=4);
  }
  assert.deepEqual(Buffer.concat(h.writes),Buffer.concat(blocks));
  h.push(Buffer.from('old'));
  h.finish();
  h.queue.clear();
  pending.shift()();
  await Promise.resolve();
  assert.equal(h.frames.size,0);
  assert.equal(h.errors,0);
});
