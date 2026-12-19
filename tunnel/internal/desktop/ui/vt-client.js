'use strict';
// One request in flight. A stalled parser cannot block input, navigation
// or any other surface. Never retry bytes or replay keystrokes on failure.
const vtWorkerURL = new URL('vt-worker.js', document.currentScript.src);
vtWorkerURL.search = new URL(document.currentScript.src).search;

async function openTerminalWorker(module, term, fail) {
  const worker = new Worker(vtWorkerURL, {name:'Amber VT'});
  let closed=false, pending, deadline, run=Promise.resolve();
  function close() {
    if (closed) return;
    closed=true;
    clearTimeout(deadline);
    document.removeEventListener('visibilitychange',arm);
    worker.terminate();
    pending?.reject(Error('terminal stopped'));
    pending=null;
  }
  function stop() {
    if (closed) return;
    close();
    fail();
  }
  worker.onerror=e=>{ e.preventDefault(); stop(); };
  worker.onmessageerror=stop;
  worker.onmessage=({data})=>{
    if (!pending) return;
    clearTimeout(deadline);
    pending.resolve(data);
    pending=null;
  };
  function arm() {
    clearTimeout(deadline);
    if (pending && !document.hidden) deadline=setTimeout(stop,pending.timeout);
  }
  // A background WebView can suspend the worker independently of timers.
  document.addEventListener('visibilitychange',arm);
  function request(message) {
    if (pending || closed) throw Error('invalid terminal state');
    return new Promise((resolve,reject)=>{
      pending={resolve,reject,timeout:message.op==='init'?12000:5000};
      arm();
      worker.postMessage(message);
    });
  }
  // Serialize resize, output and history requests. The HC receive window
  // is returned only after the corresponding job completes.
  function enqueue(job) {
    run=run.then(()=>{if(!closed)return job()}).catch(stop);
    return run;
  }
  window.stopTerminalWorker=close;
  window.addEventListener('pagehide',close,{once:true});
  let live;
  try {
    live=await request({op:'init',module,cols:term.cols,rows:term.rows,config:term.buildWasmConfig()});
  } catch (e) { close(); throw e; }

  // The canvas, selection and IME use synchronous reads of the last
  // committed grid. Keep the same cell objects across normal redraws.
  let history, historyPending=false, full=true, decoded=false;
  const changed=new Set();
  const pool=[];
  function decode(frame, start, length, cells) {
    const bytes=frame.cells, view=new DataView(bytes.buffer);
    cells.length=length;
    for(let i=0,p=start*16;i<length;i++,p+=16){
      const c=cells[i]??={};
      c.codepoint=view.getUint32(p,true);
      c.fg_r=bytes[p+4];c.fg_g=bytes[p+5];c.fg_b=bytes[p+6];
      c.bg_r=bytes[p+7];c.bg_g=bytes[p+8];c.bg_b=bytes[p+9];
      c.flags=bytes[p+10];c.width=bytes[p+11];
      c.hyperlink_id=view.getUint16(p+12,true);c.grapheme_len=bytes[p+14];
    }
    return cells;
  }
  function apply(frame) {
    live=frame;
    history=frame.back;
    // A single paint can cover several completed worker jobs. Preserve
    // sparse row damage (including neighbors) until the painter consumes it.
    full ||= frame.full;
    if(!full)for(const row of frame.changed)changed.add(row);
    decoded=false;
  }
  const grid={
    get cols(){return live.cols},get rows(){return live.rows},
    getDimensions:()=>({cols:live.cols,rows:live.rows}),
    getCursor:()=>live.cursor,
    getMode:n=>live.modes.includes(n),
    hasMouseTracking:()=>live.mouse,
    hasFocusEvents:()=>live.modes.includes(1004),
    hasBracketedPaste:()=>live.modes.includes(2004),
    isAlternateScreen:()=>live.alternate,
    update:()=>full?2:changed.size?1:0,
    isDirty:()=>full||!!changed.size,
    needsFullRedraw:()=>full, isRowDirty:y=>full||changed.has(y),
    clearDirty:()=>{full=false;changed.clear()},
    getViewport(){
      if(!decoded){decode(live,0,live.cols*live.rows,pool);decoded=true}
      return pool;
    },
    getLine(y){
      if(y<0||y>=live.rows)return null;
      return grid.getViewport().slice(y*live.cols,(y+1)*live.cols);
    },
    getScrollbackLength:()=>live.history,
    getScrollbackLine(y){
      if(!history||y<0||y>=live.history)return null;
      return decode(history,y*live.cols,live.cols,[]);
    },
    rowContinues:y=>!!(y<live.history?history?.wraps[y]:live.wraps[y-live.history]),
    linkAt(y,x){
      const frame=y<live.history?history:live;
      const index=(y<live.history?y:y-live.history)*live.cols+x;
      return frame?.urls[frame.links.get(index)]??null;
    },
    getGrapheme:(y,x)=>live.marks.get(y*live.cols+x),
    getScrollbackGrapheme:(y,x)=>history?.marks.get(y*live.cols+x),
    getGraphemeString:(y,x)=>String.fromCodePoint(...(grid.getGrapheme(y,x)||[32])),
    getScrollbackGraphemeString:(y,x)=>String.fromCodePoint(...(grid.getScrollbackGrapheme(y,x)||[32])),
    resize(cols,rows){
      if(cols!==live.cols||rows!==live.rows)throw Error('unexpected terminal resize');
    },
    getHyperlinkUri:()=>null,
    free:close
  };
  // Only keyboard encoding uses the foreground WASM instance. No PTY
  // bytes ever enter it, even when the worker times out.
  term.ghostty.createTerminal=()=>grid;
  term.write=async bytes=>{
    // Structured cloning a subarray copies its entire backing store, which
    // may also hold unrelated Kitty commands. Send just this VT segment.
    if(typeof bytes==='string')bytes=new TextEncoder().encode(bytes); // Kitty cursor motion
    else if(bytes.byteLength!==bytes.buffer.byteLength)bytes=bytes.slice();
    const frame=await request({op:'write',bytes,includeHistory:term.getViewportY()>0});
    apply(frame);
    if(frame.response)window.amberTerminal.postMessage(JSON.stringify({op:'automatic',text:frame.response}));
    if(bytes.includes(7))term.bellEmitter.fire();
  };
  return {
    enqueue, close,
    async resize(cols,rows) {
      apply(await request({op:'resize',cols,rows,includeHistory:term.getViewportY()>0}));
    },
    // Load a large history on the first scroll away from the live edge.
    needHistory(refresh) {
      if(!live.history||!term.getViewportY()||history)return false;
      if(!historyPending){
        historyPending=true;
        enqueue(async()=>{
          historyPending=false;
          if(!live.history||!term.getViewportY()||history)return;
          history=await request({op:'history'});
          full=true;
          refresh();
        });
      }
      return true;
    },
    retainedBytes:()=>live.heap+live.cells.byteLength+(history?.cells.byteLength||0)
  };
}
