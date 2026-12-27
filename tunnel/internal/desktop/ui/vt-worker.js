'use strict';
// This dedicated worker owns the only VT for one attachment. It has no
// socket or input capability. The compiled code is shared, never its memory.
importScripts('ghostty-web.js' + location.search);
let vt, linkBuffer;
const modes = [1, 25, 1000, 1002, 1003, 1004, 1006, 1016, 2004, 2026];
const utf8 = new TextDecoder('utf-8', {fatal:true});
const stride = GhosttyWeb.GhosttyTerminal.CELL_SIZE;
const linkLimit = 8192;

function linkAt(row, col) {
  const length = vt.exports.amber_link_at(vt.handle, row, col, linkBuffer, linkLimit);
  if (!length || length > linkLimit) return '';
  try { return utf8.decode(new Uint8Array(vt.memory.buffer, linkBuffer, length)); }
  catch { return ''; }
}

// Ship the binary cell layout directly, with sparse Unicode and OSC 8
// metadata. Never share references to a growable WebAssembly.Memory.
function snapshot(historyOnly) {
  const {cols, rows} = vt;
  const cursor = vt.getCursor(), history = vt.getScrollbackLength();
  const count = historyOnly ? history : rows;
  const cells = new Uint8Array(count * cols * stride);
  const wraps = new Uint8Array(count);
  const marks = new Map(), links = new Map(), targets = new Map();
  let linkBytes = 0;
  // getViewport allocates the reusable scratch area. History reads use
  // the same buffer, so copy each returned row before asking for the next.
  if (!vt.viewportBufferPtr) vt.getViewport();
  if (!historyOnly) {
    if (vt.exports.ghostty_render_state_get_viewport(vt.handle,vt.viewportBufferPtr,count*cols)<0)
      throw Error('viewport unavailable');
    cells.set(new Uint8Array(vt.memory.buffer,vt.viewportBufferPtr,cells.length));
  }
  for (let y=0; y<count; y++) {
    const row = historyOnly ? y : history+y;
    if (historyOnly) {
      const n = vt.exports.ghostty_terminal_get_scrollback_line(vt.handle,y,vt.viewportBufferPtr,cols);
      if (n<0 || n>cols) throw Error('history unavailable');
      cells.set(new Uint8Array(vt.memory.buffer,vt.viewportBufferPtr,n*stride),y*cols*stride);
    }
    wraps[y] = vt.exports.amber_row_continues(vt.handle,row);
    for (let x=0, i=y*cols; x<cols; x++,i++) {
      const p=i*stride;
      if (cells[p+14]) marks.set(i,historyOnly ? vt.getScrollbackGrapheme(y,x) : vt.getGrapheme(y,x));
      if (cells[p+12] || cells[p+13]) {
        // An invalid explicit target must never fall back to the label.
        let url = linkBytes < 1024*1024 ? linkAt(row,x) : '';
        if (!targets.has(url)) { targets.set(url,targets.size); linkBytes+=url.length; }
        links.set(i,targets.get(url));
      }
    }
  }
  const response=historyOnly?null:vt.readResponse();
  return {response,cells,wraps,marks,links,urls:[...targets.keys()],cols,rows,history,cursor,
    alternate:vt.isAlternateScreen(), mouse:vt.hasMouseTracking(),
    modes:modes.filter(n=>vt.getMode(n)), heap:vt.memory.buffer.byteLength};
}

onmessage = ({data}) => {
  // A page may be recycled while the length stays unchanged or shrinks.
  const writing=data.op==='write';
  const before=writing && !vt.isAlternateScreen() ? vt.exports.amber_history_evicted(vt.handle) : null;
  switch (data.op) {
    case 'init': {
      const instance = new WebAssembly.Instance(data.module,{env:{log(){}}});
      vt = new GhosttyWeb.Ghostty(instance).createTerminal(data.cols,data.rows,data.config);
      linkBuffer = vt.exports.ghostty_wasm_alloc_u8_array(linkLimit);
      if (!linkBuffer || stride!==16) throw Error('incompatible terminal engine');
      break;
    }
    case 'resize': vt.resize(data.cols,data.rows); break;
    case 'write':
      vt.write(data.bytes);
      break;
    case 'history': break;
    default: throw Error('unknown terminal operation');
  }
  const frame = snapshot(data.op==='history');
  const transfer = [frame.cells.buffer, frame.wraps.buffer];
  frame.evicted = before===null || frame.alternate ? 0 :
    (vt.exports.amber_history_evicted(vt.handle)-before)>>>0;
  // Keep a short backscroll ready for a wheel + immediate click. Larger
  // histories only cross the boundary while viewing scrollback.
  if (data.op!=='history' && frame.history && (data.includeHistory || frame.history*frame.cols<=8192)) {
    frame.back = snapshot(true);
    transfer.push(frame.back.cells.buffer, frame.back.wraps.buffer);
  }
  if (data.op!=='history') {
    frame.full=vt.needsFullRedraw();
    frame.changed=[];
    if(!frame.full)for(let y=0;y<vt.rows;y++)if(vt.isRowDirty(y))frame.changed.push(y);
    vt.clearDirty();
  }
  postMessage(frame,transfer);
};
