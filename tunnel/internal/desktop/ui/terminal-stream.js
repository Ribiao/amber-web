'use strict';
// Keep one compiled program per workspace document. Fetch on the first
// attachment only. Failed fetches must not poison subsequent attempts.
function terminalProgram(file){
  const url='/'+file+new URL(document.currentScript.src).search;
  let pending;
  async function compile(){
    const signal=globalThis.AbortSignal?.timeout?.(15000);
    const response=await fetch(url,{signal});
    if(!response.ok)throw Error(file+' unavailable');
    if(WebAssembly.compileStreaming&&response.headers.get('content-type')==='application/wasm')
      return WebAssembly.compileStreaming(response);
    return WebAssembly.compile(await response.arrayBuffer());
  }
  return ()=>pending??=compile().catch(()=>{pending=null;return null});
}
window.amberVt=terminalProgram('ghostty-vt.wasm');
// Share one main-thread WASM instance solely for KeyEncoder across all panes
// in this workspace (each terminal still gets its own isolated Worker VT).
window.amberKeyInstance=(()=>{
  let pending;
  return ()=>pending??=window.amberVt().then(mod=>{
    if(!mod){pending=null;return null}
    return WebAssembly.instantiate(mod,{env:{log(){}}});
  }).catch(()=>{pending=null;return null});
})();
// Warm the worker bundle and /surface-core.js in the HTTP cache in parallel
// with /surface HTML + WASM so neither waits on a serial round-trip.
window.amberPrefetchWorker=(()=>{
  const s=new URL(document.currentScript.src);
  const bundled=s.pathname.endsWith('/core.js');
  const urls=['/'+(bundled?'vt-worker-bundle.js':'vt-worker.js')+s.search];
  if(bundled)urls.push('/surface-core.js'+s.search);
  let started=false;
  return ()=>{
    if(started)return;
    started=true;
    for(const url of urls)fetch(url,{credentials:'same-origin'}).catch(()=>{started=false});
  };
})();

// Only the compiled module is shared. Each attachment gets a fresh,
// size-limited decoder. HC input, replies, credit and files stay unchanged.
window.amberStream=(()=>{
  const format='zstd-stream-v1',max=65536;
  const decoderProgram=terminalProgram('zstd.wasm');
  const mode=new URLSearchParams(location.search).get('zstd');
  const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  let disabled=mode==='0'||(local&&mode!=='1')||!window.WebAssembly;
  function size(n){
    if(n<1024)return n+' B';
    if(n<1048576)return (n/1024).toFixed(1)+' KiB';
    return (n/1048576).toFixed(2)+' MiB';
  }
  function open(){
    if(disabled)return null;
    let decoder,mem,src,dst,closed=false,offered=false,deferred=false,started=false;
    let usable=false,activate;
    let plain=0,wire=0;
    // Start in parallel with the renderer. Loading never holds the WebSocket
    // handshake or the first byte of normal uncompressed output.
    decoderProgram().then(compiled=>{
      if(!compiled){disabled=true;return}
      if(closed||disabled)return;
      try{
        const d=new WebAssembly.Instance(compiled).exports;
        if(!d.reset())throw Error('invalid decoder');
        src=d.src();dst=d.dst();mem=new Uint8Array(d.memory.buffer);
        decoder=d;
        activate?.();
      }catch{disabled=true}
    });
    function offer(){
      if(disabled||closed)return;
      offered=true;deferred=!decoder;
      return deferred?{output:format,deferOutput:true}:{output:format};
    }
    function accept(reply,enable){
      if(!offered||reply?.ready!==true||reply.output!==format)return false;
      activate=()=>{
        if(closed)return;
        usable=true;
        if(deferred)enable({op:'enableOutput',output:format});
      };
      if(decoder)activate();
      return true;
    }
    // Return raw bytes unchanged, or a descriptor whose length is the
    // original byte count. Parked tabs keep compressed bytes until paint.
    function unpack(bytes){
      const n=bytes.length;
      if(!n||n>max+1)throw Error('invalid output size');
      wire+=n;
      if(bytes[0]!==0){
        if(n>max)throw Error('oversized raw output');
        plain+=n;return bytes;
      }
      if(bytes[1]===0){plain+=n-1;return bytes.subarray(1)}
      const kind=bytes[1];
      if(!usable||n<=4||(kind!==1&&kind!==2))throw Error('invalid zstd message');
      const length=1+bytes[2]+256*bytes[3];
      if(n>length+16)throw Error('invalid zstd length');
      plain+=length;
      return {length,kind,bytes:bytes.subarray(4)};
    }
    // The returned view is valid up to the next decode. The renderer copies
    // it synchronously, or the paint loop copies it into a combined chunk.
    function decode(part){
      if(!part.kind)return part;
      if(part.kind===1){
        if(!decoder.reset())throw Error('zstd reset failed');
        started=true;
      }
      if(!started)throw Error('missing zstd history');
      mem.set(part.bytes,src);
      if(!decoder.decode(part.bytes.length,part.length))throw Error('invalid zstd output');
      return mem.subarray(dst,dst+part.length);
    }
    function summary(){
      const saved=plain?100*(plain-wire)/plain:0;
      return '本次终端输出 '+size(plain)+'，实际接收 '+size(wire)+'，'+
        (saved>=0?'节省 ':'增加 ')+Math.abs(saved).toFixed(1)+'%';
    }
    function close(){
      closed=true;usable=false;activate=decoder=mem=null;
    }
    return {offer,accept,unpack,decode,summary,close,active:()=>usable};
  }
  // Corruption invalidates the running dictionary. Recover on a fresh raw
  // attachment and keep compression off for the lifetime of this page.
  return {open,disable:()=>{disabled=true}};
})();
