'use strict';
// A scheduler belongs to one attachment. Queued lengths and credit refer to
// original terminal bytes, including while a Zstd block is still compressed.
window.createTerminalBatcher=function({visible,decode,receive,invalid}){
  const KiB=1024,step=8*KiB,maxSlice=128*KiB,frameCap=256*KiB;
  const queue=[];
  let head=0,backlog=0,scratch,tail,scheduled=null,commitUntil=0;
  let lastWrite=-Infinity,echoUntil=0,echoParts=0,gestureUntil=0;
  let interval=1000/60,lastFrame,spent=0,submitted=0,cost=0;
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
  // The surface synchronously copies the supplied view into its own frame.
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
  // Allow roughly two fifths of the display period for decoding + parsing.
  // Leave the rest for canvas, layout and input, more during a gesture.
  function budget(at){
    return Math.min(7,interval*(at<gestureUntil ? .18 : .4));
  }
  function target(ms){
    // Aim for two writes per working budget. Keep the first sample small
    // and quantize later sizes to avoid oscillating on timer noise.
    if(!cost)return ms<4?32*KiB:64*KiB;
    return Math.min(maxSlice,Math.max(step,Math.floor(ms*.48/cost/step)*step));
  }
  function shortReply(chunk){
    if(chunk.length>4096)return false;
    // A prompt can wrap or rewrite itself. A batch of log lines after
    // Enter needs the normal frame budget, not a paint for each packet.
    const newline=chunk.indexOf(10);
    return newline<0||chunk.indexOf(10,newline+1)<0;
  }
  function submit(limit,interactive=false){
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
    // Key repeats can get ahead of the socket. Leave room for up to
    // three more outstanding replies, then only for a split character.
    if(echo&&--echoParts)echoUntil=Math.min(echoUntil,start+(echoParts>=3?48:6));
    else echoUntil=echoParts=0;
    receive(chunk,echo);
    const ms=now()-start;
    spent+=ms;submitted+=chunk.length;
    // Tiny echoes and clock quantization are poor cost samples. React to
    // slowdowns faster than speedups, without a permanent slow-start cap.
    if(chunk.length>=step&&ms>0){
      const sample=ms/chunk.length;
      cost=cost?cost+(sample-cost)*(sample>cost ? .55 : .22):sample;
    }
    return true;
  }
  function schedule(){
    if(scheduled===null&&backlog&&visible())scheduled=requestAnimationFrame(drain);
  }
  function drain(stamp){
    scheduled=null;
    if(!visible())return;
    const dt=stamp-lastFrame;
    if(dt>=4&&dt<=18)interval+=(dt-interval)*.4;
    lastFrame=stamp;
    spent=submitted=0;
    const ms=budget(now());
    while(backlog&&submitted<frameCap&&visible()){
      const remaining=ms-spent;
      if(submitted&&(remaining<.4||remaining<cost*step))break;
      const limit=Math.min(target(ms),frameCap-submitted,
        cost?Math.max(step,Math.floor(remaining/cost/step)*step):64*KiB);
      if(commitUntil&&Math.min(backlog,limit)<step&&commitUntil>now())break;
      if(!submit(limit))return;
    }
    schedule();
  }
  function push(part){
    if(!part.length||part.length>64*KiB||backlog+part.length>2*1024*KiB)return invalid();
    queue.push(part);backlog+=part.length;
    if(!visible())return;
    if(scheduled!==null&&backlog<step&&!echoUntil)return;
    const at=now(),ms=budget(at);
    const idle=scheduled===null&&at-lastWrite>=interval-1;
    if(idle)spent=submitted=0;
    // Never wait for a fuller batch to show the first response or a key.
    // During a burst, start full slices between frames while time remains.
    const limit=target(ms);
    const interactive=at<echoUntil&&backlog<=16*KiB;
    if(idle||interactive||
       (backlog>=limit&&submitted+limit<=frameCap&&spent+cost*limit<=ms)){
      if(!submit(limit,interactive))return;
    }
    schedule();
  }
  function beforePaint(){
    if(commitUntil){commitUntil=0;return}
    if(scheduled===null||!backlog||backlog>16*KiB||!visible()||spent>budget(now()))return;
    cancelAnimationFrame(scheduled);scheduled=null;
    if(submit(backlog))schedule();
    commitUntil=0;
  }
  function pause(){
    if(scheduled!==null)cancelAnimationFrame(scheduled);
    scheduled=null;lastFrame=undefined;lastWrite=-Infinity;
    spent=submitted=gestureUntil=echoUntil=echoParts=commitUntil=0;
  }
  function clear(){
    pause();queue.length=head=backlog=0;scratch=tail=null;
  }
  return {push,pause,clear,beforePaint,resume:schedule,
    expectEcho(length=1){
      const at=now();
      const inFlight=at<echoUntil?Math.max(0,echoParts-2):0;
      echoParts=backlog<=4096&&length>0&&length<=64?3+Math.min(inFlight,3):0;
      echoUntil=echoParts?at+350:0;
    },
    gesture(){gestureUntil=now()+130}};
};
