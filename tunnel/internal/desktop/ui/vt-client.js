'use strict';
// One request in flight. A stalled parser cannot block input, navigation
// or any other surface. Never retry bytes or replay keystrokes on failure.
const vtScriptURL = new URL(document.currentScript.src);
const vtWorkerURL = new URL(vtScriptURL.pathname.endsWith('/surface-core.js') ? 'vt-worker-bundle.js' : 'vt-worker.js', vtScriptURL);
vtWorkerURL.search = vtScriptURL.search;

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
  // committed grid. Keep the same cell objects across normal redraws and
  // update only dirty rows on partial worker frames.
  let historyChunks=[], historyLoaded=false, historyBytes=0, historyPending=false;
  let full=true, decoded=false;
  const changed=new Set(), dirtyDecode=new Set();
  const pool=[];
  const stride=16;

  // Per-row sparse indices for live marks/links so partial row updates are O(row).
  let liveRowMarks=[], liveRowLinks=[], liveUrlIndex=new Map();
  function resetLiveIndices(frame) {
    liveRowMarks=Array.from({length:frame.rows},()=>null);
    liveRowLinks=Array.from({length:frame.rows},()=>null);
    liveUrlIndex=new Map();
    for(let i=0;i<frame.urls.length;i++)liveUrlIndex.set(frame.urls[i],i);
    for(const [cellIdx,val] of frame.marks){
      const y=Math.floor(cellIdx/frame.cols);
      (liveRowMarks[y]??=new Map()).set(cellIdx,val);
    }
    for(const [cellIdx,val] of frame.links){
      const y=Math.floor(cellIdx/frame.cols);
      (liveRowLinks[y]??=new Map()).set(cellIdx,val);
    }
  }
  resetLiveIndices(live);

  function decodeRange(frame, startCell, length, cells, dstStart=0) {
    const bytes=frame.cells, view=new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for(let i=0,p=startCell*stride;i<length;i++,p+=stride){
      const c=cells[dstStart+i]??={};
      c.codepoint=view.getUint32(p,true);
      c.fg_r=bytes[p+4];c.fg_g=bytes[p+5];c.fg_b=bytes[p+6];
      c.bg_r=bytes[p+7];c.bg_g=bytes[p+8];c.bg_b=bytes[p+9];
      c.flags=bytes[p+10];c.width=bytes[p+11];
      c.hyperlink_id=view.getUint16(p+12,true);c.grapheme_len=bytes[p+14];
    }
    return cells;
  }

  function mergePartialLive(patch) {
    const cols=live.cols, rowBytes=cols*stride;
    for(let idx=0;idx<patch.changed.length;idx++){
      const y=patch.changed[idx];
      live.cells.set(patch.cells.subarray(idx*rowBytes,(idx+1)*rowBytes),y*rowBytes);
      live.wraps[y]=patch.wraps[idx];
      if(liveRowMarks[y]){
        for(const key of liveRowMarks[y].keys())live.marks.delete(key);
        liveRowMarks[y]=null;
      }
      if(liveRowLinks[y]){
        for(const key of liveRowLinks[y].keys())live.links.delete(key);
        liveRowLinks[y]=null;
      }
      if(decoded)dirtyDecode.add(y);
    }
    for(const [cellIdx,val] of patch.marks){
      const idx=Math.floor(cellIdx/cols), x=cellIdx%cols, y=patch.changed[idx];
      const dst=y*cols+x;
      live.marks.set(dst,val);
      (liveRowMarks[y]??=new Map()).set(dst,val);
    }
    if(patch.links.size){
      const remap=patch.urls.map(u=>{
        let id=liveUrlIndex.get(u);
        if(id===undefined){id=live.urls.length;live.urls.push(u);liveUrlIndex.set(u,id)}
        return id;
      });
      for(const [cellIdx,urlIdx] of patch.links){
        const idx=Math.floor(cellIdx/cols), x=cellIdx%cols, y=patch.changed[idx];
        const dst=y*cols+x, mapped=remap[urlIdx];
        live.links.set(dst,mapped);
        (liveRowLinks[y]??=new Map()).set(dst,mapped);
      }
    }
    live.history=patch.history;
    live.cursor=patch.cursor;
    live.alternate=patch.alternate;
    live.mouse=patch.mouse;
    live.modes=patch.modes;
    live.heap=patch.heap;
    live.response=patch.response;
  }

  function clearHistoryChunks() {
    historyChunks=[];historyLoaded=false;historyBytes=0;
  }
  function setFullHistory(back) {
    if(!back){clearHistoryChunks();return}
    historyChunks=[{frame:back,start:0,rows:back.rows}];
    historyBytes=back.cells.byteLength;
    historyLoaded=true;
  }

  // During a read, keep a bounded prefix of pages Ghostty has recycled.
  // Reuse immutable frames, so links and combining marks share the same
  // coordinates as the cells. Release them as soon as we return to live.
  const prefix=[],maxPinBytes=6*1024*1024;
  let pinned=0, pinBytes=0, adjusting=false, advanced=0;
  function releasePrefix() {
    if(!pinned)return;
    prefix.length=pinned=pinBytes=0;
    // An absolute selection cannot be carried across discarded history.
    term.clearSelection();
  }
  function pinChunks(chunks) {
    for(const seg of chunks){
      const bytes=seg.frame.cells.byteLength;
      if(bytes>maxPinBytes){releasePrefix();return false}
      while(prefix.length>=16 || pinBytes+bytes>maxPinBytes){
        const oldest=prefix.shift();
        if(!oldest)break;
        pinned-=oldest.rows;
        pinBytes-=oldest.bytes;
        term.clearSelection();
      }
      prefix.push({frame:seg.frame,start:seg.start,rows:seg.rows,bytes});
      pinned+=seg.rows;
      pinBytes+=bytes;
    }
    return true;
  }
  function evictHistoryFront(count, keepForPin) {
    const removed=[];
    let left=count;
    while(left>0 && historyChunks.length){
      const head=historyChunks[0];
      if(head.rows<=left){
        historyChunks.shift();
        historyBytes-=head.frame.cells.byteLength;
        if(keepForPin)removed.push(head);
        left-=head.rows;
      }else{
        if(keepForPin)removed.push({frame:head.frame,start:head.start,rows:left});
        head.start+=left;
        head.rows-=left;
        left=0;
      }
    }
    return removed;
  }
  function locate(y) {
    for(const page of prefix){
      if(y<page.rows)return [page.frame,page.start+y];
      y-=page.rows;
    }
    if(y<live.history){
      for(const seg of historyChunks){
        if(y<seg.rows)return [seg.frame,seg.start+y];
        y-=seg.rows;
      }
      return [null,0];
    }
    return [live,y-live.history];
  }
  function apply(frame,output=false) {
    // Read the offset on completion, after any gesture during this write.
    const offset=term.getViewportY();
    const removed=frame.evicted;
    advanced=frame.history-live.history+removed;
    const continuous=offset&&!live.alternate&&!frame.alternate&&frame.cols===live.cols;
    const shouldPin=!!(continuous && !(output && (advanced<0 || !frame.history)) && removed && historyLoaded && removed<=live.history);
    if(!continuous || (output && (advanced<0 || !frame.history)))releasePrefix();

    if(frame.backDelta){
      const ev=frame.backDelta.evicted||0;
      if(ev>0 && historyLoaded){
        const evictedSegs=evictHistoryFront(ev,shouldPin && ev===removed);
        if(shouldPin){
          if(ev!==removed || !evictedSegs.length || !pinChunks(evictedSegs))releasePrefix();
        }
      }else if(shouldPin){
        releasePrefix();
      }
    }else if(shouldPin){
      const evictedSegs=evictHistoryFront(removed,true);
      if(!evictedSegs.length || !pinChunks(evictedSegs))releasePrefix();
    }else if(removed){
      releasePrefix();
    }
    if(output && removed && !pinned && !live.alternate)term.clearSelection();

    if(frame.partial){
      mergePartialLive(frame);
    }else{
      live=frame;
      resetLiveIndices(live);
      decoded=false;
      dirtyDecode.clear();
    }

    if(frame.back){
      setFullHistory(frame.back);
    }else if(frame.backDelta){
      if(!historyLoaded){
        clearHistoryChunks();
      }else if(!frame.backDelta.unchanged && frame.backDelta.rows>0){
        historyChunks.push({frame:frame.backDelta,start:0,rows:frame.backDelta.rows});
        historyBytes+=frame.backDelta.cells.byteLength;
      }
    }else{
      clearHistoryChunks();
    }

    // A single paint can cover several completed worker jobs. Preserve
    // sparse row damage (including neighbors) until the painter consumes it.
    full ||= frame.full;
    if(!full)for(const row of frame.changed)changed.add(row);
    if(output && offset){
      adjusting=true;
      try {
        term.scrollToLine(continuous ? offset+Math.max(0,advanced) : 0);
      } finally { adjusting=false; }
    }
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
      if(!decoded){
        const total=live.cols*live.rows;
        pool.length=total;
        decodeRange(live,0,total,pool,0);
        decoded=true;
        dirtyDecode.clear();
      }else if(dirtyDecode.size){
        for(const y of dirtyDecode)decodeRange(live,y*live.cols,live.cols,pool,y*live.cols);
        dirtyDecode.clear();
      }
      return pool;
    },
    getLine(y){
      if(y<0||y>=live.rows)return null;
      return grid.getViewport().slice(y*live.cols,(y+1)*live.cols);
    },
    getScrollbackLength:()=>live.history+pinned,
    scrollAdvance:()=>advanced,
    getScrollbackLine(y){
      if(y<0||y>=live.history+pinned)return null;
      const [frame,row]=locate(y);
      return frame?decodeRange(frame,row*live.cols,live.cols,[]):null;
    },
    rowContinues(y){
      const [frame,row]=locate(y);
      return !!frame?.wraps[row];
    },
    linkAt(y,x){
      const [frame,row]=locate(y);
      return frame?.urls[frame.links.get(row*live.cols+x)]??null;
    },
    getGrapheme:(y,x)=>live.marks.get(y*live.cols+x),
    getScrollbackGrapheme(y,x){
      const [frame,row]=locate(y);
      return frame?.marks.get(row*live.cols+x);
    },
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
    apply(frame,true);
    if(frame.response)window.amberTerminal.postMessage(JSON.stringify({op:'automatic',text:frame.response}));
    if(bytes.includes(7))term.bellEmitter.fire();
  };
  return {
    enqueue, close, releasePrefix,
    get adjusting(){return adjusting},
    async resize(cols,rows) {
      apply(await request({op:'resize',cols,rows,includeHistory:term.getViewportY()>0}));
    },
    // Load a large history on the first scroll away from the live edge.
    needHistory(refresh) {
      if(!live.history||!term.getViewportY()||historyLoaded)return false;
      if(!historyPending){
        historyPending=true;
        enqueue(async()=>{
          historyPending=false;
          if(!live.history||!term.getViewportY()||historyLoaded)return;
          setFullHistory(await request({op:'history'}));
          full=true;
          refresh();
        });
      }
      return true;
    },
    retainedBytes:()=>pinBytes+live.heap+live.cells.byteLength+historyBytes
  };
}
