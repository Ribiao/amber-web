'use strict';
// This dedicated worker owns the only VT for one attachment. It has no
// socket or input capability. The compiled code is shared, never its memory.
importScripts('ghostty-web.js' + location.search);
let vt, linkBuffer;
const modes = [1, 25, 1000, 1002, 1003, 1004, 1006, 1016, 2004, 2026];
const utf8 = new TextDecoder('utf-8', {fatal:true});
const stride = GhosttyWeb.GhosttyTerminal.CELL_SIZE;
const linkLimit = 8192;

// Track last delivered live geometry and scrollback anchor so writes send only
// dirty viewport rows and newly pushed history rows instead of full copies.
let lastCols = 0, lastRows = 0, lastAlt = false;
let sentHistLen = 0, sentEvicted = 0, sentHistCols = 0;
let anchorCells = null, anchorWrap = 0;

function linkAt(row, col) {
  const length = vt.exports.amber_link_at(vt.handle, row, col, linkBuffer, linkLimit);
  if (!length || length > linkLimit) return '';
  try { return utf8.decode(new Uint8Array(vt.memory.buffer, linkBuffer, length)); }
  catch { return ''; }
}

function resetHistorySync() {
  sentHistLen = 0;
  anchorCells = null;
  anchorWrap = 0;
}

function readScrollbackRow(y, cols) {
  if (!vt.viewportBufferPtr) vt.getViewport();
  const n = vt.exports.ghostty_terminal_get_scrollback_line(vt.handle, y, vt.viewportBufferPtr, cols);
  if (n < 0 || n > cols) throw Error('history unavailable');
  return n;
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Ship the binary cell layout directly, with sparse Unicode and OSC 8
// metadata. Never share references to a growable WebAssembly.Memory.
function snapshotRows(historyOnly, rowIndices, startHistory, rowCount) {
  const {cols, rows} = vt;
  const cursor = historyOnly ? null : vt.getCursor();
  const history = vt.getScrollbackLength();
  const count = rowIndices ? rowIndices.length : (historyOnly ? rowCount : rows);
  const cells = new Uint8Array(count * cols * stride);
  const wraps = new Uint8Array(count);
  const marks = new Map(), links = new Map(), targets = new Map();
  let linkBytes = 0;
  if (!vt.viewportBufferPtr) vt.getViewport();
  let liveMem = null;
  if (!historyOnly && count > 0) {
    if (vt.exports.ghostty_render_state_get_viewport(vt.handle, vt.viewportBufferPtr, rows * cols) < 0)
      throw Error('viewport unavailable');
    liveMem = new Uint8Array(vt.memory.buffer, vt.viewportBufferPtr, rows * cols * stride);
    if (!rowIndices) cells.set(liveMem);
  }
  for (let idx = 0; idx < count; idx++) {
    const y = rowIndices ? rowIndices[idx] : (historyOnly ? startHistory + idx : idx);
    const row = historyOnly ? y : history + y;
    const dstByte = idx * cols * stride;
    if (historyOnly) {
      const n = readScrollbackRow(y, cols);
      cells.set(new Uint8Array(vt.memory.buffer, vt.viewportBufferPtr, n * stride), dstByte);
    } else if (rowIndices) {
      const srcByte = y * cols * stride;
      cells.set(liveMem.subarray(srcByte, srcByte + cols * stride), dstByte);
    }
    wraps[idx] = vt.exports.amber_row_continues(vt.handle, row);
    for (let x = 0, i = idx * cols; x < cols; x++, i++) {
      const p = i * stride;
      if (cells[p + 14]) marks.set(i, historyOnly ? vt.getScrollbackGrapheme(y, x) : vt.getGrapheme(y, x));
      if (cells[p + 12] || cells[p + 13]) {
        // An invalid explicit target must never fall back to the label.
        let url = linkBytes < 1024 * 1024 ? linkAt(row, x) : '';
        if (!targets.has(url)) { targets.set(url, targets.size); linkBytes += url.length; }
        links.set(i, targets.get(url));
      }
    }
  }
  const response = historyOnly ? null : vt.readResponse();
  return {
    response, cells, wraps, marks, links, urls: [...targets.keys()],
    cols, rows: historyOnly ? count : rows, history, cursor,
    alternate: vt.isAlternateScreen(), mouse: vt.hasMouseTracking(),
    modes: modes.filter(n => vt.getMode(n)), heap: vt.memory.buffer.byteLength
  };
}

function recordHistoryAnchor(frame, history, evicted) {
  sentHistLen = history;
  sentEvicted = evicted;
  sentHistCols = frame.cols;
  if (history > 0 && frame.rows > 0) {
    const rowBytes = frame.cols * stride;
    const lastStart = (frame.rows - 1) * rowBytes;
    anchorCells = frame.cells.slice(lastStart, lastStart + rowBytes);
    anchorWrap = frame.wraps[frame.rows - 1];
  } else {
    anchorCells = null;
    anchorWrap = 0;
  }
}

function buildHistoryUpdate(history, evicted, cols, alternate) {
  if (alternate || !history) {
    resetHistorySync();
    return null;
  }
  const evictedDelta = (evicted - sentEvicted) >>> 0;
  const pushed = history - sentHistLen + evictedDelta;
  const kept = sentHistLen - evictedDelta;
  // Verify exact byte-for-byte continuity of the last delivered history row
  // before issuing an incremental delta; any mismatch falls back to full copy.
  if (sentHistLen > 0 && anchorCells && cols === sentHistCols &&
      pushed >= 0 && pushed < history && kept > 0 && kept <= history) {
    const n = readScrollbackRow(kept - 1, cols);
    const check = new Uint8Array(cols * stride);
    check.set(new Uint8Array(vt.memory.buffer, vt.viewportBufferPtr, n * stride));
    const wrap = vt.exports.amber_row_continues(vt.handle, kept - 1) ? 1 : 0;
    if (wrap === anchorWrap && sameBytes(check, anchorCells)) {
      if (pushed === 0 && evictedDelta === 0) {
        return {delta: true, unchanged: true, evicted: 0, rows: 0};
      }
      const patch = snapshotRows(true, null, kept, pushed);
      patch.delta = true;
      patch.evicted = evictedDelta;
      recordHistoryAnchor(patch, history, evicted);
      return patch;
    }
  }
  const fullBack = snapshotRows(true, null, 0, history);
  recordHistoryAnchor(fullBack, history, evicted);
  return fullBack;
}

onmessage = ({data}) => {
  // A page may be recycled while the length stays unchanged or shrinks.
  const writing = data.op === 'write';
  const before = writing && !vt.isAlternateScreen() ? vt.exports.amber_history_evicted(vt.handle) : null;
  switch (data.op) {
    case 'init': {
      const instance = new WebAssembly.Instance(data.module, {env: {log() {}}});
      vt = new GhosttyWeb.Ghostty(instance).createTerminal(data.cols, data.rows, data.config);
      linkBuffer = vt.exports.ghostty_wasm_alloc_u8_array(linkLimit);
      if (!linkBuffer || stride !== 16) throw Error('incompatible terminal engine');
      lastCols = lastRows = 0; lastAlt = false;
      resetHistorySync();
      break;
    }
    case 'resize':
      vt.resize(data.cols, data.rows);
      lastCols = lastRows = 0;
      resetHistorySync();
      break;
    case 'write':
      vt.write(data.bytes);
      break;
    case 'history':
      break;
    default:
      throw Error('unknown terminal operation');
  }

  if (data.op === 'history') {
    const history = vt.getScrollbackLength();
    const evicted = vt.isAlternateScreen() ? 0 : (vt.exports.amber_history_evicted(vt.handle) >>> 0);
    const frame = snapshotRows(true, null, 0, history);
    recordHistoryAnchor(frame, history, evicted);
    postMessage(frame, [frame.cells.buffer, frame.wraps.buffer]);
    return;
  }

  const full = vt.needsFullRedraw();
  const changed = [];
  if (!full) {
    for (let y = 0; y < vt.rows; y++) if (vt.isRowDirty(y)) changed.push(y);
  }
  const alt = vt.isAlternateScreen();
  const canPartial = writing && !full && lastCols === vt.cols && lastRows === vt.rows &&
    lastAlt === alt && changed.length < vt.rows;
  const frame = snapshotRows(false, canPartial ? changed : null, 0, 0);
  frame.partial = canPartial;
  frame.full = full;
  frame.changed = changed;
  vt.clearDirty();

  lastCols = frame.cols;
  lastRows = frame.rows;
  lastAlt = frame.alternate;

  const transfer = [frame.cells.buffer, frame.wraps.buffer];
  const afterEvicted = frame.alternate ? 0 : (vt.exports.amber_history_evicted(vt.handle) >>> 0);
  frame.evicted = before === null || frame.alternate ? 0 : ((afterEvicted - before) >>> 0);

  // Keep a short backscroll ready for a wheel + immediate click. Larger
  // histories only cross the boundary while viewing scrollback.
  if (frame.history && (data.includeHistory || frame.history * frame.cols <= 8192)) {
    const back = buildHistoryUpdate(frame.history, afterEvicted, frame.cols, frame.alternate);
    if (back) {
      if (back.delta) {
        frame.backDelta = back;
        if (back.cells) transfer.push(back.cells.buffer, back.wraps.buffer);
      } else {
        frame.back = back;
        transfer.push(back.cells.buffer, back.wraps.buffer);
      }
    }
  } else {
    resetHistorySync();
  }
  postMessage(frame, transfer);
};
