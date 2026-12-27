'use strict';
// A scheduler belongs to one attachment. Queued lengths and credit refer to
// original terminal bytes, including while a Zstd block is still compressed.
window.createTerminalBatcher=function({visible,foreground=()=>true,decode,receive,invalid,mobile=false}){
  const KiB=1024,step=8*KiB,maxSlice=128*KiB,frameCap=256*KiB;
  const queue=[];
  let head=0,backlog=0,scratch,tail,scheduled=null,commitUntil=0;
  let lastWrite=-Infinity,echoUntil=0,echoParts=0,gestureUntil=0;
  let bulkUntil=0,collectUntil=0,coalesce=null;
  let interval=1000/60,lastFrame,spent=0,submitted=0,cost=0;
  let limitBytes=frameCap,paintMs=null;
  const now=()=>performance.now();

  // For dense TUI redraws prefer the end of an existing synchronized
  // update over cutting inside the next one. This is only a byte boundary
  // hint. Ghostty still owns mode 2026, including split escapes and APCs.
  const syncOpen='\x1b[?2026h',syncClose='\x1b[?2026l';
  function matches(bytes,start,marker,count=marker.length){
    for(let j=0;j<count;j++)if(bytes[start+j]!==marker.charCodeAt(j))return false;
    return true;
  }
  function commitPoint(bytes){
    const n=bytes.length;
    if(n<512)return 0;
    let end=0,begin=-1;
    // Limit the scan to 8 KiB and skip ordinary SGR and cursor sequences.
    const from=Math.max(n-step,n>>1);
    for(let i=bytes.indexOf(0x3f,from);i>=0&&i+5<n;i=bytes.indexOf(0x3f,i+1)){
      if(matches(bytes,i-2,syncClose))end=i-2+syncClose.length;
      else if(matches(bytes,i-2,syncOpen))begin=i-2;
    }
    if(!end||end===n||begin>=end)return end;
    return n-end<syncOpen.length&&matches(bytes,end,syncOpen,n-end)?end:0;
  }

  // Decode strictly in wire order. A partial block still owns its decoder
  // view until we copy its remaining bytes, before decoding the next block.
  // The surface owns a copy before returning an asynchronous completion.
  function take(limit){
    const n=Math.min(limit,backlog);
    let used=0,chunk;
    for(let count=0;used<n&&count<512;count++){
      const part=tail||decode(queue[head]);
      const size=Math.min(n-used,part.length);
      const bytes=size===part.length?part:part.subarray(0,size);
      if(!used&&size===n)chunk=bytes;
      else{
        if(!scratch||scratch.length<n)scratch=new Uint8Array(n<=16*KiB?16*KiB:n<=64*KiB?64*KiB:maxSlice);
        scratch.set(bytes,used);
      }
      used+=size;
      if(tail)tail=size===part.length?null:part.subarray(size);
      else if(size===part.length)queue[head++]=null;
      else queue[head]=part.subarray(size);
    }
    backlog-=used;
    if(head===queue.length)queue.length=head=0;
    else if(head>=1024&&head*2>=queue.length){queue.splice(0,head);head=0}
    return chunk||scratch.subarray(0,used);
  }
  // Start conservatively. On sustained, on-time frames, use actual canvas
  // cost to share the deadline between parsing and painting. Preserve at
  // least a fifth of a frame for input/compositing, more during gestures.
  function budget(at,delay=0){
    // Leave time for the foreground even when three other producers
    // saturate their credit windows in the very same animation frame.
    if(!foreground())return Math.min(2,interval*.12);
    if(at<gestureUntil)return interval*.18;
    const cap=limitBytes===frameCap||paintMs===null?Math.min(7,interval*.4):Math.min(10,interval*.6);
    // Other callbacks may have spent much of this frame before our turn.
    // Keep making progress even if the frame deadline has already passed.
    const left=interval*.8-(paintMs??0)-delay;
    return Math.min(cap,Math.max(interval*.22,left));
  }
  function target(ms){
    // Aim for two writes per working budget. Keep the first sample small
    // and quantize later sizes to avoid oscillating on timer noise.
    if(!cost)return ms<4?32*KiB:64*KiB;
    return Math.min(maxSlice,Math.max(step,Math.floor(Math.min(3.2,ms*.48)/cost/step)*step));
  }
  function shortReply(chunk){
    if(chunk.length>4096)return false;
    // A prompt can wrap or rewrite itself. A batch of log lines after
    // Enter needs the normal frame budget, not a paint for each packet.
    const newline=chunk.indexOf(10);
    return newline<0||chunk.indexOf(10,newline+1)<0;
  }
  // Keep a bounded pipeline even when a slow or suspended worker cannot
  // consume input. Leave further data compressed in the HC receive window.
  const capacity=4;
  let outstanding=0, generation=0;
  // Hidden panes retain compressed output. On a phone, present the caught-up
  // grid once, without changing parse order, credit or the reading anchor.
  // Never wait for network silence or extend the deadline on new arrivals.
  const catchUpLimit=120;
  let paused=false,initial=mobile,catchUpUntil=0;
  function resume(){
    const restoring=paused&&mobile&&(backlog||outstanding);
    paused=false;
    if(restoring){
      const at=now();
      catchUpUntil=at+catchUpLimit;
      // Start the worker on activation, just like the first live packet.
      // Use the normal frame budget and leave any remainder to the scheduler.
      if(backlog&&scheduled===null&&foreground()&&visible())return drain(at);
    }
    schedule();
  }
  function deferPaint(){
    if(!catchUpUntil)return false;
    if((backlog||outstanding)&&now()<catchUpUntil)return true;
    catchUpUntil=0;
    return false;
  }
  function submit(limit,interactive=false){
    if(outstanding>=capacity)return false;
    const start=now();
    let chunk;
    try{chunk=take(limit)}catch{invalid();return false}
    const end=commitPoint(chunk);
    if(end&&end<chunk.length){
      // Copy this view into the next batch before reusing scratch or the
      // decoder. No extra terminal bytes, dropped updates or invented CSI.
      tail=chunk.subarray(end);
      backlog+=tail.length;
      chunk=chunk.subarray(0,end);
    }
    // beforePaint normally releases this immediately. Keep a time bound
    // for renderers without the hook or a cancelled paint.
    commitUntil=end?start+interval*1.5:0;
    lastWrite=start;
    // Expedite actual output only. An echo may straddle small packets
    // (e.g. an escape or a UTF-8 character). Bound that allowance so a
    // single key cannot put a log stream into per-packet rendering.
    const echo=interactive&&echoParts>0&&!backlog&&shortReply(chunk);
    // Only the first part of each expected reply can skip the fragment
    // coalescer. The last two slots belong to split output, not new keys.
    const firstReply=echo&&echoParts>2;
    // Key repeats can get ahead of the socket. Leave room for up to
    // three more outstanding replies, then only for a split character.
    if(echo&&--echoParts)echoUntil=Math.min(echoUntil,start+(echoParts>=3?48:6));
    else echoUntil=echoParts=0;
    const completion=receive(chunk,echo,firstReply);
    if(completion?.then){
      const owner=generation;
      outstanding++;
      completion.then(()=>{
        if(owner!==generation)return;
        outstanding--;
        if(backlog&&scheduled===null&&coalesce===null)schedule();
      },()=>{if(owner===generation)invalid()});
    }
    const ms=now()-start;
    spent+=ms;submitted+=chunk.length;
    if(chunk.length>=step)bulkUntil=start+120;
    // Tiny echoes and clock quantization are poor cost samples. React to
    // slowdowns faster than speedups, without a permanent slow-start cap.
    if(chunk.length>=step&&ms>0){
      const sample=ms/chunk.length;
      cost=cost?cost+(sample-cost)*(sample>cost ? .55 : .22):sample;
    }
    return true;
  }
  function releaseDelay(){
    if(coalesce!==null){clearTimeout(coalesce);coalesce=null}
  }
  function schedule(){
    releaseDelay();
    if(outstanding<capacity&&scheduled===null&&backlog&&visible())scheduled=requestAnimationFrame(drain);
  }
  function drain(stamp){
    scheduled=null;
    if(!visible())return;
    // A frame can start in the very same task burst. Give a fragmented
    // log head at most one more frame to collect the following packets.
    if(collectUntil){
      const defer=backlog<step&&now()<collectUntil;
      collectUntil=0;
      if(defer){schedule();return}
    }
    const dt=stamp-lastFrame;
    if(dt>=4&&dt<=18)interval+=(dt-interval)*.4;
    lastFrame=stamp;
    spent=submitted=0;
    const at=now();
    // Grow only on consecutive, on-time frames. The time budget still
    // dominates on slower devices. A miss, resume or gesture immediately
    // restores the smaller ceiling without waiting for cost to converge.
    limitBytes=dt>=4&&dt<=interval*1.25&&at>=gestureUntil&&cost>0?2*frameCap:frameCap;
    const ms=budget(at,Math.max(0,at-stamp));
    while(backlog&&submitted<limitBytes&&visible()){
      const remaining=ms-spent;
      if(submitted&&(remaining<.4||remaining<cost*step))break;
      const limit=Math.min(target(ms),limitBytes-submitted,
        cost?Math.max(step,Math.floor(remaining/cost/step)*step):64*KiB);
      if(commitUntil&&Math.min(backlog,limit)<step&&commitUntil>now())break;
      if(!submit(limit))return;
    }
    schedule();
  }
  function push(part){
    if(!part.length||part.length>64*KiB||backlog+part.length>2*1024*KiB)return invalid();
    queue.push(part);backlog+=part.length;
    if(initial){
      initial=false;
      if(visible()&&now()>=gestureUntil&&!echoUntil)catchUpUntil=now()+catchUpLimit;
    }
    if(!visible())return;
    if(scheduled!==null&&backlog<step&&!echoUntil)return;
    const at=now();
    // Unfocused panes have no idle tick. Collect only small bursts and
    // never wait on the first screen, a scroll, or a large credit window.
    // Decode in order in drain(), including compressed fragments.
    if(!foreground()&&lastWrite!==-Infinity&&at>=gestureUntil){
      if(backlog>=32*KiB||at-lastWrite>=160)schedule();
      else if(coalesce===null&&scheduled===null)
        coalesce=setTimeout(schedule,160-(at-lastWrite));
      return;
    }
    releaseDelay();
    const idle=scheduled===null&&at-lastWrite>=interval-1;
    if(idle){spent=submitted=0;limitBytes=frameCap}
    const ms=budget(at);
    // Never wait for a fuller batch to show the first response or a key.
    // During a burst, start full slices between frames while time remains.
    const limit=target(ms);
    const interactive=at<echoUntil&&backlog<=16*KiB;
    // After a large write the next burst often begins with just one PTY
    // fragment. Don't repaint the entire viewport for its first few rows.
    // Never wait for the first output, input, a gesture, or a full slice.
    if(idle&&at<bulkUntil&&at>=gestureUntil&&!interactive&&backlog>=512&&backlog<step){
      collectUntil=at+3;
      schedule();
      return;
    }
    if(idle||interactive){
      if(!submit(limit,interactive))return;
    }else if(backlog>=limit){
      const affordable=cost?Math.floor((ms-spent)/cost/step)*step:spent<=ms?limit:0;
      const size=Math.min(limit,limitBytes-submitted,affordable);
      if(size>=step&&!submit(size))return;
    }
    schedule();
  }
  function beforePaint(){
    if(commitUntil){commitUntil=0;return}
    if(scheduled===null||!backlog||!visible()||submitted+backlog>limitBytes)return;
    const ms=budget(now());
    if(spent+cost*backlog>ms||backlog>16*KiB&&(!cost||backlog>target(ms)))return;
    cancelAnimationFrame(scheduled);scheduled=null;
    collectUntil=0;
    if(submit(backlog))schedule();
    commitUntil=0;
  }
  function pause(){
    paused=true;catchUpUntil=0;
    releaseDelay();
    if(scheduled!==null)cancelAnimationFrame(scheduled);
    scheduled=null;lastFrame=undefined;lastWrite=-Infinity;limitBytes=frameCap;paintMs=null;
    spent=submitted=gestureUntil=echoUntil=echoParts=commitUntil=bulkUntil=collectUntil=0;
  }
  function clear(){
    generation++;outstanding=0;
    pause();queue.length=head=backlog=0;scratch=tail=null;
  }
  return {push,pause,clear,beforePaint,resume,deferPaint,
    afterPaint(ms){
      if(!Number.isFinite(ms)||ms<0)return;
      paintMs=paintMs===null?ms:paintMs+(ms-paintMs)*(ms>paintMs ? .6 : .2);
    },
    expectEcho(length=1){
      catchUpUntil=0;
      const at=now();
      collectUntil=0;limitBytes=frameCap;
      const inFlight=at<echoUntil?Math.max(0,echoParts-2):0;
      echoParts=backlog<=4096&&length>0&&length<=64?3+Math.min(inFlight,3):0;
      echoUntil=echoParts?at+350:0;
    },
    gesture(){catchUpUntil=collectUntil=0;limitBytes=frameCap;gestureUntil=now()+130;if(coalesce!==null)schedule()}};
};
