'use strict';

// A TUI may keep its original light palette after another viewer attaches.
// Adapt only Codex's pale neutral surfaces and low-contrast ink. Reuse a
// scratch row, leaving the WASM cell pool, attributes and history untouched.
function installCodexContrast(renderer) {
  if (!renderer?.renderLine) return () => {};
  const draw = renderer.renderLine.bind(renderer);
  const adapted = [], scratch = [];
  let enabled = false;
  renderer.renderLine = (row, y, cols) => {
    if (!enabled) return draw(row, y, cols);
    let changed = false;
    for (let x = 0; x < row.length; x++) {
      const c = row[x];
      adapted[x] = c;
      if (c.flags & 16 || !c.width) continue; // Ghostty INVERSE
      const {bg_r:r, bg_g:g, bg_b:b} = c;
      const pale = r >= 232 && g >= 232 && b >= 232 &&
        Math.max(r,g,b) - Math.min(r,g,b) <= 12;
      if (!pale && (r > 32 || g > 32 || b > 32)) continue;
      const ink = (54 * c.fg_r + 183 * c.fg_g + 19 * c.fg_b) >> 8;
      if (!pale && (ink >= 144 || c.codepoint <= 32)) continue;
      const copy = Object.assign(scratch[x] ||= {}, c);
      if (pale) {
        const shade = 255 - g;
        copy.bg_r = 29 + shade;
        copy.bg_g = 34 + shade;
        copy.bg_b = 39 + shade;
      }
      if (ink < 144) {
        // Preserve hue and relative emphasis, including dim placeholders.
        const lift = Math.max(0, 239 - ink - Math.min(ink, 90));
        copy.fg_r = Math.min(255, c.fg_r + lift);
        copy.fg_g = Math.min(255, c.fg_g + lift);
        copy.fg_b = Math.min(255, c.fg_b + lift);
      }
      adapted[x] = copy;
      changed = true;
    }
    adapted.length = row.length;
    return draw(changed ? adapted : row, y, cols);
  };
  return value => {
    if (enabled === value) return false;
    enabled = value;
    return true;
  };
}

// Preserve Ghostty's two passes (all backgrounds before any ink). Combine
// consecutive fills and plain ASCII runs only on an exact cell grid. Leave
// selection, hover and image layers to the existing painters.
function installTextRuns(renderer) {
  const ctx = renderer?.ctx;
  if (!ctx || !('letterSpacing' in ctx) || !('fontKerning' in ctx) ||
      !renderer.renderLine || !renderer.renderCellText || !renderer.renderCellBackground ||
      !renderer.rgbToCSS || !renderer.metrics || !renderer.theme) return;
  const line = renderer.renderLine.bind(renderer);
  let size, family, font, boldFont, width, spacing, boldSpacing, enabled, boldBatch, cjkBatch;
  function measure() {
    size = renderer.fontSize;
    family = renderer.fontFamily;
    font = size + 'px ' + family;
    boldFont = 'bold ' + font;
    width = renderer.metrics.width;
    ctx.save();
    try {
      ctx.font = font;
      ctx.fontKerning = 'none';
      ctx.letterSpacing = '0px';
      spacing = (width - ctx.measureText('M').width) + 'px';
      ctx.letterSpacing = spacing;
      // Some engines accept the property but ignore/round the spacing.
      // Check narrow and wide characters separately to reject fallback
      // proportional fonts. Cap the length of a run to bound any drift.
      const ok = ['i'.repeat(64), 'W'.repeat(64), '0f!=><| +-'.repeat(6)].every(s =>
        Math.abs(ctx.measureText(s).width - s.length * width) < .05);
      // Verify bold monospace advance independently before batching bold runs.
      ctx.font = boldFont;
      ctx.letterSpacing = '0px';
      boldSpacing = (width - ctx.measureText('M').width) + 'px';
      ctx.letterSpacing = boldSpacing;
      boldBatch = ok && ['i'.repeat(64), 'W'.repeat(64), '0f!=><| +-'.repeat(6)].every(s =>
        Math.abs(ctx.measureText(s).width - s.length * width) < .05);
      // Verify CJK double-width exact alignment before batching Han glyphs.
      ctx.font = font;
      ctx.letterSpacing = '0px';
      const cjkSample = '测试渲染中文汉字';
      cjkBatch = ok && Math.abs(ctx.measureText(cjkSample.repeat(4)).width - 32 * 2 * width) < .02 &&
        [...cjkSample].every(ch => Math.abs(ctx.measureText(ch).width - 2 * width) < .02);
      return ok;
    } catch { boldBatch = cjkBatch = false; return false; }
    finally { ctx.restore(); }
  }
  // Ghostty CellFlags: BOLD=1, FAINT=128. Batch plain, bold (when verified) and faint runs.
  const batchAscii = c => {
    if (c.width !== 1 || c.grapheme_len || c.hyperlink_id || c.codepoint < 32 || c.codepoint >= 127) return false;
    const f = c.flags;
    if (!f || f === 128) return true;
    return boldBatch && (f === 1 || f === 129);
  };
  const batchCJK = c => cjkBatch && c.width === 2 && !c.flags && !c.grapheme_len && !c.hyperlink_id &&
    c.codepoint >= 0x4e00 && c.codepoint <= 0x9fff;
  renderer.renderLine = (row, y, cols) => {
    if (width !== renderer.metrics.width || size !== renderer.fontSize || family !== renderer.fontFamily)
      enabled = measure();
    if (!enabled || renderer.currentSelectionCoords || renderer.hoveredHyperlinkId ||
        renderer.hoveredLinkRange) return line(row, y, cols);
    const { height, baseline } = renderer.metrics;
    const top = y * height;
    ctx.fillStyle = renderer.theme.background;
    ctx.fillRect(0, top, cols * width, height);
    for (let col = 0; col < row.length;) {
      const cell = row[col++];
      if (!cell.width) continue;
      if (cell.width !== 1 || cell.flags & 16) { // INVERSE uses the foreground
        renderer.renderCellBackground(cell, col - 1, y);
        continue;
      }
      const { bg_r:r, bg_g:g, bg_b:b } = cell;
      if (!(r | g | b)) continue;
      const start = col - 1;
      while (col < row.length) {
        const c = row[col];
        if (c.width !== 1 || c.flags & 16 || c.bg_r !== r || c.bg_g !== g || c.bg_b !== b) break;
        col++;
      }
      ctx.fillStyle = renderer.rgbToCSS(r, g, b);
      ctx.fillRect(start * width, top, (col - start) * width, height);
    }
    let stateSaved = false, curFont = '', curSpacing = '', curAlpha = 1, curFill = '';
    const enterBatch = () => {
      if (stateSaved) return;
      ctx.save();
      ctx.fontKerning = 'none';
      stateSaved = true;
      curFont = curSpacing = curFill = '';
      curAlpha = 1;
    };
    const leaveBatch = () => {
      if (!stateSaved) return;
      ctx.restore();
      stateSaved = false;
    };
    try {
      for (let col = 0; col < row.length;) {
        const cell = row[col++];
        if (!cell.width) continue;
        const start = col - 1;
        if (batchAscii(cell)) {
          if (cell.codepoint === 32) continue;
          const flags = cell.flags;
          const end = Math.min(row.length, start + 64);
          while (col < end) {
            const c = row[col];
            if (!batchAscii(c) || c.flags !== flags || c.fg_r !== cell.fg_r || c.fg_g !== cell.fg_g || c.fg_b !== cell.fg_b) break;
            col++;
          }
          let text = '';
          for (let x = start; x < col; x++) text += String.fromCharCode(row[x].codepoint);
          enterBatch();
          const isBold = (flags & 1) !== 0;
          const wantFont = isBold ? boldFont : font;
          const wantSpacing = isBold ? boldSpacing : spacing;
          const wantAlpha = (flags & 128) ? 0.5 : 1;
          const wantFill = renderer.rgbToCSS(cell.fg_r, cell.fg_g, cell.fg_b);
          if (curFont !== wantFont) { ctx.font = curFont = wantFont; }
          if (curSpacing !== wantSpacing) { ctx.letterSpacing = curSpacing = wantSpacing; }
          if (curAlpha !== wantAlpha) { ctx.globalAlpha = curAlpha = wantAlpha; }
          if (curFill !== wantFill) { ctx.fillStyle = curFill = wantFill; }
          ctx.fillText(text, start * width, top + baseline);
          continue;
        }
        if (batchCJK(cell)) {
          const end = Math.min(row.length, start + 64);
          let text = String.fromCharCode(cell.codepoint);
          col++; // skip trailing spacer of first wide cell
          while (col < end) {
            const c = row[col];
            if (!batchCJK(c) || c.fg_r !== cell.fg_r || c.fg_g !== cell.fg_g || c.fg_b !== cell.fg_b) break;
            text += String.fromCharCode(c.codepoint);
            col += 2;
          }
          enterBatch();
          const wantFill = renderer.rgbToCSS(cell.fg_r, cell.fg_g, cell.fg_b);
          if (curFont !== font) { ctx.font = curFont = font; }
          if (curSpacing !== '0px') { ctx.letterSpacing = curSpacing = '0px'; }
          if (curAlpha !== 1) { ctx.globalAlpha = curAlpha = 1; }
          if (curFill !== wantFill) { ctx.fillStyle = curFill = wantFill; }
          ctx.fillText(text, start * width, top + baseline);
          continue;
        }
        leaveBatch();
        renderer.renderCellText(cell, start, y);
      }
    } finally { leaveBatch(); }
  };
}

function installFrameCache(term, renderer, gutter) {
  // In the pinned build getLine(y) decodes the *entire* WASM viewport
  // and clones a row. Borrow one cell pool for this synchronous paint.
  // Never keep its cell references across writes, resizes or frames.
  const grid = term.wasmTerm;
  const frameGrid = grid && typeof grid.getViewport === 'function' &&
    typeof grid.getLine === 'function' && typeof grid.update === 'function' &&
    typeof grid.needsFullRedraw === 'function' && typeof renderer?.resize === 'function' &&
    typeof renderer.getMetrics === 'function' && typeof renderer.render === 'function' && typeof renderer.renderLine === 'function';
  if (!frameGrid) return () => {};
  const render = renderer.render.bind(renderer);
  const line = renderer.renderLine.bind(renderer);
  const cursor = renderer.renderCursor?.bind(renderer);
  const view = Object.create(grid);
  let cells = null;
  // Grapheme decoding may allocate WASM scratch space on its owner.
  if (grid.getGraphemeString) view.getGraphemeString = grid.getGraphemeString.bind(grid);
  view.getLine = y => {
    if (y < 0 || y >= term.rows) return null;
    if (!cells) {
      grid.update();
      cells = grid.getViewport();
    }
    const start = y * term.cols;
    return cells.slice(start, start + term.cols);
  };

  // A full dirty flag is common for TUIs and for anchored scrollback.
  // Compare exact cell attributes, never hashes. A grapheme, selection
  // or hover can change pixels independently of these fields.
  let saved = null, valid = null, width = 0, height = 0, compare = false;
  let lastHistory = -1, neighbor = -1;
  const invalidateRows = () => { valid?.fill(0); lastHistory = -1; };

  // Scrollback growth predicts upward movement, but never proves that
  // a row stayed the same. Move its pixels and comparison record together,
  // then verify every row against the new viewport in the normal pass.
  function advance(count) {
    if (!gutter || !compare || lastHistory < 0 || count <= 0 || count >= height ||
        renderer.currentSelectionCoords || renderer.hoveredLinkRange ||
        renderer.hoveredHyperlinkId || term.hasSelection?.() || term.buffer.active.type !== 'normal') return false;
    const canvas = renderer.getCanvas?.();
    const ctx = renderer.ctx;
    const scale = renderer.devicePixelRatio;
    const metrics = renderer.getMetrics();
    if (!canvas || !ctx?.resetTransform || ctx.isContextLost?.() ||
        canvas.height !== height * metrics.height * scale ||
        canvas.width !== width * metrics.width * scale) return false;
    ctx.save();
    try {
      ctx.resetTransform();
      ctx.drawImage(canvas, 0, -count * metrics.height * scale);
    } catch (_) {
      invalidateRows();
      return false;
    } finally {
      ctx.restore();
    }
    saved.copyWithin(0, count * width * 4);
    valid.copyWithin(0, count);
    valid.fill(0, height - count);
    return true;
  }
  // TUIs may rewrite most of the screen while Ghostty reports a partial
  // update. Only compare rows when dirty cells cover most of the grid.
  function denseUpdate(rows) {
    if (rows < 8 || !grid.isRowDirty) return false;
    let required = Math.ceil(rows * 2 / 3);
    for (let y = 0; y < rows && required <= rows - y; y++) {
      if (grid.isRowDirty(y) && --required === 0) return true;
    }
    return false;
  }
  const resize = renderer.resize.bind(renderer);
  renderer.resize = (...args) => { invalidateRows(); return resize(...args); };
  renderer.render = (buffer, force, offset, ...rest) => {
    if (buffer !== grid) {
      invalidateRows();
      return render(buffer, force, offset, ...rest);
    }
    // Ghostty's smooth wheel can yield fractional offsets. Its history
    // selector compares y < offset but indexes using floor(offset). With
    // fractions that leaves a null history line at the live/history join.
    // Use the same integer for both halves, including cursor placement.
    offset = Math.max(0, Math.floor(offset || 0));
    const {cols, rows} = term;
    if (width !== cols || height !== rows) {
      width = cols;
      height = rows;
      saved = cols * rows <= 65536 ? new Uint32Array(cols * rows * 4) : null;
      valid = saved && new Uint8Array(rows);
      lastHistory = -1;
    }
    if (force) invalidateRows();
    try {
      const history = offset === 0 ? term.getScrollbackLength() : -1;
      // Leave sparse updates (including cursor damage) to the normal
      // painter. These may intentionally redraw a neighboring row.
      compare = !!(cursor && saved && (force || history < 0 || grid.needsFullRedraw() || denseUpdate(rows)));
      const shifted = history >= 0 && advance(history - lastHistory);
      const result = render(view, force || shifted, offset, ...rest);
      lastHistory = history;
      return result;
    } finally {
      compare = false;
      neighbor = -1;
      cells = null;
      renderer.currentBuffer = grid;
    }
  };
  if (cursor) renderer.renderCursor = (x, y) => {
    if (valid) valid[y] = 0;
    return cursor(x, y);
  };
  renderer.renderLine = (row, y, cols) => {
    if (!compare || cols !== width || row.length !== cols || renderer.currentSelectionCoords ||
        renderer.hoveredHyperlinkId || renderer.hoveredLinkRange) {
      if (valid) valid[y] = 0;
      neighbor = y + 1;
      return line(row, y, cols);
    }
    let same = valid[y] === 1;
    let pos = y * cols * 4;
    for (let x = 0; x < cols; x++) {
      const c = row[x];
      if (c.grapheme_len) {
        valid[y] = 0;
        neighbor = y + 1;
        return line(row, y, cols);
      }
      const fg = c.fg_r << 16 | c.fg_g << 8 | c.fg_b;
      const bg = c.bg_r << 16 | c.bg_g << 8 | c.bg_b;
      const style = (c.flags << 24 | c.width << 16 | c.hyperlink_id) >>> 0;
      if (saved[pos] !== c.codepoint || saved[pos+1] !== fg || saved[pos+2] !== bg || saved[pos+3] !== style) {
        same = false;
        saved[pos] = c.codepoint;
        saved[pos+1] = fg;
        saved[pos+2] = bg;
        saved[pos+3] = style;
      }
      pos += 4;
    }
    // Match Ghostty's neighboring-row cleanup for glyphs or line
    // strokes extending below their own cell.
    if (!same || y === neighbor) {
      neighbor = same ? -1 : y + 1;
      valid[y] = 1;
      return line(row, y, cols);
    }
  };
  return invalidateRows;
}

// Ghostty marks the continuation row, not the row before the wrap.
// The screen coordinate includes scrollback, unlike isRowWrapped(y).
function terminalRowContinues(term,row,history){
  const grid=term.wasmTerm;
  if(grid.rowContinues)return grid.rowContinues(row);
  if(grid.exports?.amber_row_continues)return !!grid.exports.amber_row_continues(grid.handle,row);
  return row>=history&&!!grid.isRowWrapped?.(row-history);
}

// Read on demand for selection and pointer hit testing. Ghostty's wide
// cells have a trailing spacer which is not a space in the original text.
// Decode the live viewport at most once, even across several wrapped rows.
function terminalTextRange(term,start,end,point,glyphs,viewport){
  const grid=term.wasmTerm,history=term.getScrollbackLength(),cols=term.cols;
  if(start.absoluteRow>end.absoluteRow||start.absoluteRow===end.absoluteRow&&start.col>end.col)
    [start,end]=[end,start];
  let text='',hit=-1;
  for(let n=start.absoluteRow;n<=end.absoluteRow;n++){
    const y=n-history;
    if(y>=term.rows)break;
    if(y>=0&&!viewport){grid.update();viewport=grid.getViewport()}
    const cells=y<0?term.getScrollbackLine(n):viewport;
    if(!cells)continue;
    const base=y<0?0:y*cols;
    const last=n===end.absoluteRow?end.col:cols-1;
    let x=n===start.absoluteRow?start.col:0;
    if(x>0&&cells[base+x-1]?.width===2)x--;
    let row='';
    const firstGlyph=glyphs?.length;
    for(;x<=last&&x<cols;x++){
      const c=cells[base+x];
      if(!c)break;
      // A wide glyph may also leave a zero-width spacer at the end of
      // the preceding row. It is padding, not a space in the command.
      if(x===cols-1&&c.width===0&&!c.codepoint)continue;
      if(point?.absoluteRow===n&&point.col>=x&&point.col<x+(c.width||1))hit=text.length+row.length;
      // Copy mode indexes whole glyphs, never half an emoji or wide cell.
      const from=text.length+row.length;
      if(c.codepoint===0x10eeee)row+=" ";
      else if(c.grapheme_len)row+=y<0?grid.getScrollbackGraphemeString(n,x):grid.getGraphemeString(y,x);
      else row+=String.fromCodePoint(c.codepoint||32);
      if(glyphs)glyphs.push({from,to:text.length+row.length,x,y:n-start.absoluteRow,w:c.width||1});
      if(c.width===2)x++;
    }
    const wrapped=n<end.absoluteRow&&terminalRowContinues(term,n+1,history);
    text+=wrapped?row:row.trimEnd();
    if(glyphs)while(glyphs.length>firstGlyph&&glyphs.at(-1).from>=text.length)glyphs.pop();
    if(n<end.absoluteRow&&!wrapped)text+='\n';
  }
  return {text,hit};
}

// Normal history already has stable absolute rows. In the alternate buffer
// the application scrolls by rewriting cells, possibly across several HC
// packets. Follow the actual committed text, never the requested wheel delta.
function followSelection(term) {
  const s=term.selectionManager,grid=term.wasmTerm;
  if(!s?.getSelection||!grid?.getViewport)return;
  const alternate=()=>term.buffer.active.type==='alternate';
  let anchor,dirty=false;

  function remember(){
    anchor=null;
    const {selectionStart:a,selectionEnd:b}=s;
    if(!a||!b||!alternate()||(!s.isSelecting&&!term.hasSelection()))return;
    const first=Math.min(a.absoluteRow,b.absoluteRow),last=Math.max(a.absoluteRow,b.absoluteRow);
    const history=term.getScrollbackLength();
    if(first<history||last>=history+term.rows)return;
    const text=terminalTextRange(term,a,b).text;
    let row=s.isSelecting?a.absoluteRow:first;
    const line=y=>terminalTextRange(term,{absoluteRow:y,col:0},{absoluteRow:y,col:term.cols-1}).text;
    let key=line(row);
    if(!s.isSelecting&&!key.trim()&&first!==last){row=last;key=line(row)}
    anchor={a,b,first,last,row,key,text,cols:term.cols,drag:s.isSelecting};
  }
  term.onSelectionChange(remember);
  const clear=s.clearSelection.bind(s);
  s.clearSelection=()=>{anchor=null;clear()};
  s.getSelection=()=>{
    const {selectionStart:a,selectionEnd:b}=s;
    if(!a||!b||!term.hasSelection())return '';
    // A copy event may arrive while a synchronized update is incomplete.
    if(anchor?.a===a&&anchor.b===b&&!anchor.drag)return anchor.text;
    return terminalTextRange(term,a,b).text;
  };
  function reconcile(){
    if(!dirty)return;
    dirty=false;
    if(!anchor||s.selectionStart!==anchor.a){anchor=null;return}
    const {a,b,first,last,row,key,text,cols,drag}=anchor;
    const history=term.getScrollbackLength();
    const end=history+term.rows;
    if(alternate()&&term.cols===cols){
      grid.update();
      const cells=grid.getViewport();
      const read=(from,to)=>terminalTextRange(term,from,to,null,null,cells).text;
      const line=y=>read({absoluteRow:y,col:0},{absoluteRow:y,col:cols-1});
      if(first>=history&&last<end&&line(row)===key&&(drag||read(a,b)===text))return;
      // Require a unique matching row and verify the whole selected range.
      // A repeated prompt or a page of unrelated output must not be copied.
      let shift;
      for(let y=history;key.trim()&&y<end;y++){
        if(line(y)!==key)continue;
        const delta=y-row;
        if(!drag&&(first+delta<history||last+delta>=end||
          read({...a,absoluteRow:a.absoluteRow+delta},{...b,absoluteRow:b.absoluteRow+delta})!==text))continue;
        if(shift!==undefined){shift=undefined;break}
        shift=delta;
      }
      if(shift!==undefined){
        s.markCurrentSelectionDirty();
        a.absoluteRow+=shift;
        if(!drag)b.absoluteRow+=shift;
        anchor.row+=shift;anchor.first+=shift;anchor.last+=shift;
        return;
      }
    }
    anchor=null;
    s.clearSelection();
  }
  return {
    beforeWheel(){if(s.isSelecting&&!anchor)remember()},
    output(){if(anchor)dirty=true},
    reconcile
  };
}

// Use the same Ghostty 0.4 key encoder as the physical keyboard. Key names
// are DOM codes. Text is the US keycap after Shift, not the displayed label.
function terminalKeys(term, options) {
  const handler = term.inputHandler;
  const encoder = handler.encoder;
  const decoder = new TextDecoder();
  encoder.setOption(options.ALT_ESC_PREFIX, true);
  const keys = {
    up:'ArrowUp', down:'ArrowDown', left:'ArrowLeft', right:'ArrowRight',
    esc:'Escape', tab:'Tab', enter:'Enter', back:'Backspace', del:'Delete',
    PgUp:'PageUp', PgDn:'PageDown', Ins:'Insert'
  };
  const shortcuts = {home:'KeyA', end:'KeyE', word:'KeyW', line:'KeyU', clear:'KeyL', eof:'KeyD', cancel:'KeyC'};
  const symbols = {
    Digit1:'1!', Digit2:'2@', Digit3:'3#', Digit4:'4$', Digit5:'5%', Digit6:'6^',
    Digit7:'7&', Digit8:'8*', Digit9:'9(', Digit0:'0)', Backquote:'\x60~', Minus:'-_',
    Equal:'=+', BracketLeft:'[{', BracketRight:']}', Backslash:'\\|',
    Semicolon:';:', Quote:'\'"', Comma:',<', Period:'.>', Slash:'/?'
  };
  function encode(name, ctrlKey, altKey, shiftKey) {
    let code = keys[name] || name;
    if (shortcuts[name]) {
      code = shortcuts[name];
      ctrlKey = true;
      altKey = shiftKey = false;
    } else if (name === 'reverse') {
      code = 'Tab';
      shiftKey = true;
      ctrlKey = altKey = false;
    }
    const key = handler.mapKeyCode(code);
    if (key == null) return '';
    const mods = handler.extractModifiers({ctrlKey, altKey, shiftKey});
    let utf8 = symbols[code]?.[shiftKey ? 1 : 0];
    if (code.startsWith('Key')) utf8 = shiftKey ? code[3] : code[3].toLowerCase();
    if (code === 'Space') utf8 = ' ';
    encoder.setOption(options.CURSOR_KEY_APPLICATION, term.getMode(1));
    return decoder.decode(encoder.encode({action:1, key, mods, utf8}));
  }
  return {encode, symbols};
}

// Ghostty Web 0.4.0 caches hover ranges in screen coordinates and paints
// them into the terminal itself. Its OSC 8 id is also a boolean. Use one
// hit tester for links and a cursor-only hint, independent of grid pixels.
function installLinkHint(term, cellAt) {
  const {isLink} = window.amberTerminal;
  if (!isLink) return;
  // The pinned wrapper checks this optional detector on mousemove and
  // click. Its scrollbar, selection and SGR 4 rendering are independent.
  term.linkDetector = undefined;
  const canvas = term.renderer.getCanvas();
  let timer = 0, cell;
  function clear() {
    if (timer) clearTimeout(timer);
    timer = 0;
    if (cell) {canvas.style.removeProperty('cursor');canvas.removeAttribute('title')}
    cell = undefined;
  }
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || e.buttons) return clear();
    // No grid reads during a drag, a touch gesture or a fast mouse sweep.
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      const next = cellAt(e);
      if (next === cell) return;
      cell = next;
      const [x,y] = next ? next.split(';').map(Number) : [];
      const link = next && isLink(term,x-1,y-1);
      canvas.style.cursor = link ? 'pointer' : '';
      if (typeof link === 'string') canvas.title = '单击预览 · ' + link;
      else canvas.removeAttribute('title');
    }, 40);
  });
  for (const event of ['pointerdown','pointerleave','pointercancel','wheel']) {
    canvas.addEventListener(event, clear, {passive:true});
  }
  return clear;
}

// The dock floats above the canvas. No gesture, timeout or popup changes
// the size Ghostty fits, so there is no PTY reflow when controls retract.
function installKeyPanel(term, send, openKeyboard, openDraft, showHint, canTrack, onPanel) {
  const {encode, symbols} = terminalKeys(term, window.GhosttyWeb.KeyEncoderOption);
  const byId = id => document.getElementById(id);
  const dock = byId('dock'), edit = byId('edit'), layer = byId('layer');
  const variants = byId('variants'), choices = byId('choices');
  const pages = {letters:'alpha', numbers:'symbols', functions:'navigation', shortcuts:'quick'};
  const buttons = [...document.querySelectorAll('[data-key]')];
  let ctrl = false, alt = false, shift = false, single = false;
  let tracking = null;
  let repeat = 0, idle = 0, holdTimer = 0, gesture = null;
  let anchor = null, anchorWidth = 0;
  let direct = false, popup = false, backEnabled = false;
  const modified = () => ctrl || alt || shift;
  const pressed = (id, value) => byId(id).setAttribute('aria-pressed', String(value));
  function modifiers(c, a, s) {
    if (c === ctrl && a === alt && s === shift) return;
    ctrl = c;
    alt = a;
    shift = s;
    pressed('ctrl', ctrl);
    pressed('alt', alt);
    pressed('shift', shift);
    for (const button of buttons) {
      const pair = symbols[button.dataset.key];
      if (pair) button.textContent = pair[shift ? 1 : 0];
    }
  }
  // Anchor only the persistent control strip. The separate tray grows away
  // from it, flipping below when the user has dragged the strip near the top.
  function position() {
    const el = byId('term');
    const height = el.clientHeight + 4;
    if (!el.clientWidth || !el.clientHeight) return;
    if (anchor === null || anchorWidth !== el.clientWidth) {
      anchorWidth = el.clientWidth;
      anchor = Math.round(el.clientHeight * .54);
    }
    const y = Math.max(58, Math.min(height - 8, anchor));
    const above = y - 96 - 12, below = height - y - 48 - 12;
    const flip = above < 300 && (above < 0 || below > above + 32);
    const room = Math.max(0, flip ? below : above);
    dock.dataset.below = String(flip);
    dock.dataset.compact = String(room < 330);
    dock.dataset.short = String(room < 155);
    dock.style.setProperty('--anchor', anchor + 'px');
    dock.style.setProperty('--room', room + 'px');
    byId('latest').style.setProperty('bottom', flip ? Math.max(8, height - 46) + 'px' : '8px');
  }
  function page(name) {
    for (const [id, pane] of Object.entries(pages)) {
      byId(pane).hidden = name !== id;
      pressed(id, name === id);
    }
    edit.scrollTop = 0;
  }
  function stopRepeat() {
    clearTimeout(repeat);
    repeat = 0;
  }
  function cancelGesture() {
    clearTimeout(holdTimer);
    if (gesture?.moving) {
      dock.dataset.moving = 'false';
      dock.style.removeProperty('--slide');
    }
    gesture = null;
  }
  const grip = byId('grip'), mouseButtons = byId('mouseButtons');
  const desktopPointer = window.amberTerminal.bindDesktop && !window.amberTerminal.touchMode;
  function setOpen(open) {
    dock.dataset.parked = String(!open);
    byId('actions').inert = byId('main').inert = !open;
    grip.setAttribute('aria-expanded', String(open));
    grip.setAttribute('aria-label', tracking ? '退出鼠标模式，长按移动' :
      (open ? '收起' : '展开') + '终端工具栏，长按移动');
  }
  function arm() {
    clearTimeout(idle);
    if (document.hidden || dock.dataset.parked === 'true' || repeat || gesture) return;
    const delay = popup || modified() ? 9000 : 4000;
    idle = setTimeout(fold, delay);
  }
  function sync() {
    const open = !edit.hidden || !variants.hidden;
    popup = open;
    dock.dataset.extra = String(open);
    const expanded = dock.dataset.parked === 'false';
    if (backEnabled !== expanded) {
      backEnabled = expanded;
      onPanel(expanded);
    }
    layer.setAttribute('aria-expanded', String(open));
    layer.setAttribute('aria-label', open ? '收起组合键' : '展开组合键');

    position();
    arm();
  }
  function panel(open, once = false) {
    stopRepeat();
    cancelGesture();
    single = once;
    modifiers(false, false, false);
    variants.hidden = true;
    edit.hidden = !open;
    if (open) {
      if (dock.dataset.parked === 'true') setOpen(true);
      // The IME already supplies letters. Offer only modifier and page keys.
      byId('letters').hidden = direct;
      page(direct ? null : 'letters');
    }
    sync();
  }
  function fold() {
    if (dock.dataset.parked === 'true' && !gesture && !popup && !modified()) return;
    setOpen(false);
    panel(false);
  }
  // A press belongs to one mode and one screen. Replace the object on
  // every transition so a release can never cross a mode change.
  function mouse(active, button = 0, paused = false) {
    if (!active && !tracking) return;
    if (tracking?.button === 2) showHint('');
    if (!active) cancelGesture();
    tracking = active ? {screen:term.buffer.active.type, button, paused} : null;
    mouseButtons.hidden = !active;
    mouseButtons.dataset.paused = String(paused);
    dock.dataset.mouse = String(active);
    pressed('mouse', active);
    pressed('mouseLeft', button === 0);
    pressed('mouseRight', button === 2);
    setOpen(false);
  }
  function mouseState() {
    if (tracking) {
      const paused = term.getViewportY() !== 0;
      if (!canTrack() || tracking.screen !== term.buffer.active.type) mouse(false);
      else if (tracking.paused !== paused) mouse(true, 0, paused);
    }
    return tracking;
  }
  function clearRight() {
    if (tracking?.button === 2) mouse(true);
  }
  function action(id, click) {
    const button = byId(id);
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => { click(); arm(); };
    if (['draft','mouse','direct','layer'].includes(id)) movable(button, button.onclick);
    else if (options[id]) variantsFor(button, id);
    else bindPress(button);
  }
  // Modifiers and ordinary keys share the same hold / slide gesture.
  const options = {
    ctrl: ['C','Z','D','R','L','W','U'].map(letter => ['⌃' + letter,'Key' + letter, true]),
    shift: [['←','left'],['↑','up'],['↓','down'],['→','right'],['Tab','tab'],['↵','enter']]
      .map(([label,key]) => ['⇧'+label,key,false,false,true]),
    esc: [['Esc','esc'],['⌃C','cancel'],['⌃Z','KeyZ',true],['Alt ←','left',false,true],['Alt →','right',false,true]],
    tab: [['⇧ Tab','reverse'],['Ctrl Tab','tab',true],['Ctrl ⇧ Tab','tab',true,false,true]],
    enter: [['⇧ ↵','enter',false,false,true],['Alt ↵','enter',false,true],['Ctrl ↵','enter',true],['⌃J','KeyJ',true]]
  };
  action('draft', openDraft);
  action('mouse', () => {
    fold();
    if (tracking) return mouse(false);
    if (term.getViewportY() !== 0) return showHint('回到底部后可操作远端程序');
    if (!canTrack()) {
      return showHint('链接可直接轻触 · 当前程序未开启鼠标点击');
    }
    if (direct) openKeyboard();
    mouse(true);
  });
  action('layer', () => panel(!popup));
  action('direct', () => { panel(false); openKeyboard(); });
  function toggleModifier(id) {
    if (!variants.hidden) panel(false);
    if (edit.hidden && !direct) panel(true, true);
    modifiers(id === 'ctrl' ? !ctrl : ctrl, alt, id === 'shift' ? !shift : shift);
    if (single && !modified()) panel(false);
  }
  action('ctrl', () => toggleModifier('ctrl'));
  action('alt', () => modifiers(ctrl, !alt, shift));
  action('shift', () => toggleModifier('shift'));
  for (const id of Object.keys(pages)) action(id, () => page(direct && !byId(pages[id]).hidden ? null : id));

  function press(name, hold, explicit) {
    stopRepeat();
    const mods = explicit || [ctrl, alt, shift];
    let text;
    try { text = encode(name, ...mods); } catch (_) { text = ''; }
    modifiers(false, false, false);
    if (!text) return showHint('此按键暂不支持');
    if (single || !variants.hidden || (direct && popup)) panel(false);
    send(text);
    if (hold) {
      const tick = () => {
        if (document.hidden) return;
        send(text);
        repeat = setTimeout(tick, 90);
      };
      repeat = setTimeout(tick, 90);
    }
    arm();
  }

  // Only commit plain ASCII to the one-shot chord. Do not apply modifiers
  // to terminal replies, pasted strings or individual Chinese IME candidates.
  function type(text) {
    if (!direct || !modified()) return send(text);
    let key = ({'\r':'enter','\t':'tab','\x7f':'back','\x1b[3~':'del',' ':'Space'})[text];
    if (/^[a-z]$/i.test(text)) key = 'Key' + text.toUpperCase();
    const symbol = text.length === 1 && Object.entries(symbols).find(([, pair]) => pair.includes(text));
    if (symbol) key = symbol[0];
    if (!key) {
      panel(false);
      return showHint('组合键请用英文单键，未发送文字');
    }
    press(key, false, [ctrl, alt, shift || !!(symbol && symbol[1][1] === text)]);
  }

  // A second gesture path for common chords, without opening another keyboard.
  // A short tap commits only on release. Holding opens a choice strip. A slide
  // selects on release inside the actual button, otherwise nothing is sent.
  function selectOption(option) {
    const [, name, c = false, a = false, s = false] = option;
    press(name, false, [c, a, s]);
  }
  function reveal(g) {
    if (gesture !== g || g.shown) return;
    clearTimeout(holdTimer);
    g.shown = true;
    edit.hidden = true;
    single = false;
    modifiers(false, false, false);
    const keys = options[g.name].map(option => {
      const button = document.createElement('button');
      button.textContent = option[0];
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => selectOption(option);
      bindPress(button);
      return button;
    });
    choices.replaceChildren(...keys);
    variants.hidden = false;
    sync();
  }
  function point(g, e) {
    if (!inside(g.bounds, e) || Math.hypot(e.clientX - g.x, e.clientY - g.y) > 12) g.moved = true;
    const towardChoices = dock.dataset.below === 'true' ? e.clientY - g.y : g.y - e.clientY;
    if (!g.shown && towardChoices > 16) reveal(g);
    if (!g.shown || !g.moved) return -1;
    let picked = -1;
    for (let i = 0; i < choices.children.length; i++) {
      const button = choices.children[i];
      const r = button.getBoundingClientRect();
      const hit = e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
      if (hit) picked = i;
      button.dataset.picked = String(hit);
    }
    return picked;
  }
  function variantsFor(button, name) {
    const tap = button.onclick;
    button.onclick = e => { if (!e?.detail && !e?.pointerType) tap(e); };
    button.oncontextmenu = e => e.preventDefault();
    button.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0 || gesture) return;
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      clearTimeout(idle);
      const g = gesture = {name, id:e.pointerId, x:e.clientX, y:e.clientY, bounds:button.getBoundingClientRect()};
      holdTimer = setTimeout(() => reveal(g), 385);
    };
    button.onpointermove = e => {
      if (gesture?.id === e.pointerId) point(gesture, e);
    };
    button.onpointerup = e => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      const i = point(g, e);
      cancelGesture();
      if (g.moved && i >= 0) selectOption(options[name][i]);
      else if (g.moved) panel(false);
      else if (!g.shown) tap(e);
      arm();
    };
    button.onlostpointercapture = button.onpointercancel = e => {
      if (gesture && gesture.id === e.pointerId) panel(false);
    };
  }
  // Commit taps on release. Crossing a key boundary, scrolling, or losing
  // capture cancels the tap. Never retarget a slide to an adjacent key.
  function inside(r, e) {
    return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
  }
  function bindPress(button, repeatKey) {
    const tap = button.onclick;
    button.onclick = e => { if (!e?.detail && !e?.pointerType) tap(e); };
    const owns = e => gesture?.button === button && (!e || gesture.id === e.pointerId);
    const cancel = e => {
      if (!owns(e)) return;
      stopRepeat();
      cancelGesture();
      arm();
    };
    button.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0 || gesture) return;
      e.preventDefault();
      clearTimeout(idle);
      button.setPointerCapture(e.pointerId);
      const g = gesture = {id:e.pointerId, button, bounds:button.getBoundingClientRect()};
      if (repeatKey) holdTimer = setTimeout(() => {
        if (gesture !== g || document.hidden) return;
        g.repeated = true;
        press(repeatKey, true);
        // A one-shot chord closes the palette, but this finger still owns repeat.
        gesture = g;
      }, 430);
    };
    button.onpointermove = e => { if (owns(e) && !inside(gesture.bounds, e)) cancel(e); };
    button.onpointerup = e => {
      if (!owns(e)) return;
      const commit = !gesture.repeated && inside(gesture.bounds, e);
      cancel(e);
      if (commit) tap(e);
    };
    button.onlostpointercapture = button.onpointercancel = cancel;
  }
  for (const button of buttons) {
    const key = button.dataset.key;
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => press(key, false);
    if (options[key]) variantsFor(button, key);
    else bindPress(button, ['back','left','right','up','down'].includes(key) ? key : null);
  }
  // Taps commit only on release. A hold explicitly transfers this pointer
  // to positioning, so releasing after a drag can never send a key.
  function movable(button, tap) {
    const owns = e => gesture?.handle === button && gesture.id === e.pointerId;
    function cancel(e) {
      if (!owns(e)) return;
      cancelGesture();
      arm();
    }
    button.onclick = e => { if (!e?.detail && !e?.pointerType) tap(); };
    button.onmousedown = e => e.preventDefault();
    button.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0 || gesture) return;
      e.preventDefault();
      clearTimeout(idle);
      button.setPointerCapture(e.pointerId);
      const g = gesture = {id:e.pointerId,handle:button,x:e.clientX,y:e.clientY};
      g.drag = () => {
        if (gesture !== g || document.hidden) return;
        clearTimeout(holdTimer);
        g.moving = true;
        g.start = dock.getBoundingClientRect().bottom;
        g.home = dock.dataset.side === 'left' ? 0 : 1;
        dock.dataset.moving = 'true';
      };
      holdTimer = setTimeout(g.drag, 330);
    };
    button.onpointermove = e => {
      if (!owns(e)) return;
      const g = gesture;
      if (!g.moving) {
        const delta=Math.hypot(e.clientX-g.x,e.clientY-g.y);
        if (desktopPointer && button===grip && e.pointerType==='mouse' && delta>4) g.drag();
        else { if (delta>9) cancel(e); return; }
        if (!g.moving) return;
      }
      const el = byId('term');
      anchor = Math.round(Math.min(el.clientHeight-4, Math.max(58, g.start+e.clientY-g.y)));
      // When compact, the handle follows the finger and docks at the
      // nearest edge on release. The open keys stay inside the viewport.
      if (dock.dataset.parked === 'true') {
        const range = Math.max(0,el.clientWidth-48-(mouseButtons.offsetWidth || 0));
        const travel = Math.max(0, Math.min(range,g.home*range+e.clientX-g.x));
        g.side = travel < range/2 ? 'left' : 'right';
        dock.style.setProperty('--slide',(travel-g.home*range)+'px');
      }
      position();
    };
    button.onpointerup = e => {
      if (!owns(e)) return;
      const g = gesture;
      if (g.side) dock.dataset.side = g.side;
      cancel(e);
      if (!g.moving && Math.hypot(e.clientX-g.x,e.clientY-g.y)<=9) tap();
    };
    button.onlostpointercapture = button.onpointercancel = cancel;
  }
  if (desktopPointer) grip.title='终端按键 · 点击展开或收起，拖动换位';
  movable(grip, () => {
    if (tracking) return mouse(false);
    if (dock.dataset.parked === 'true') { setOpen(true); sync(); }
    else fold();
  });
  movable(byId('mouseLeft'), clearRight);
  movable(byId('mouseRight'), () => {
    const state = mouseState();
    if (!state || state.paused) return;
    if (state.button === 2) return clearRight();
    mouse(true, 2);
    showHint('下一次轻点发送右键，随后恢复左键');
  });
  // Host actions share the same tap, hold-to-drag and cancellation rules.
  window.amberTerminal.bindDock?.(movable, bindPress);
  dock.addEventListener('pointerdown', () => clearTimeout(idle), true);
  dock.addEventListener('pointerup', arm, true);
  dock.addEventListener('pointercancel', arm, true);
  dock.oncontextmenu = e => e.preventDefault();
  setOpen(false);
  return {
    resume: arm,
    mouseState, clearRight,
    busy: () => !!(popup || gesture || repeat || modified()),
    exitMouse() {
      if (!tracking) return false;
      mouse(false);
      return true;
    },
    dismiss() {
      if (dock.dataset.parked === 'true' && !modified() && !gesture) return false;
      fold();
      return true;
    },
    editor(active) {
      if (direct === active) return;
      if (active) mouse(false);
      direct = active;
      dock.dataset.direct = String(active);
      panel(false);
    },
    type, position, fold,
    chordActive: () => direct && modified(),
    reset() { fold(); mouse(false); }
  };
}

(async () => {
  const post = obj => window.amberTerminal.postMessage(JSON.stringify(obj));
  let stopped = false;
  function fail() {
    if (!stopped) post({op: 'error'});
    stopped = true;
  }
  try {
    const el = document.getElementById('term');
    const {init, Ghostty, Terminal, FitAddon} = window.GhosttyWeb;
    let ghostty, compiled, sharedKeys = false;
    if (window.amberTerminal.engine) {
      compiled = await window.amberTerminal.engine;
      if (!compiled) throw Error('Terminal engine unavailable');
      // Reuse the workspace's single KeyEncoder WASM instance when available;
      // each terminal's VT parser, screen and scrollback stay isolated in its Worker.
      const reused = window.amberTerminal.keyInstance && await window.amberTerminal.keyInstance;
      const instance = reused || await WebAssembly.instantiate(compiled, {env: {log() {}}});
      sharedKeys = !!reused;
      ghostty = new Ghostty(instance);
    } else {
      // An older workspace can still create a frame after a server update.
      await init();
    }
    const validSize = n => Number.isInteger(n) && n >= 10 && n <= 18;
    const initialSize = Number(window.location.hash.slice(1));
    const term = new Terminal({
      ghostty,
      fontSize: validSize(initialSize) ? initialSize : 10, fontFamily: 'monospace',
      theme: {background: '#121619', foreground: '#e7e8e9', cursor: '#ffc284'},
      scrollback: 5000, disableStdin: true, cursorBlink: false
    });
    const remote = compiled && await openTerminalWorker(compiled,term,()=>{
      if (!stopped) post({op:'workerError'});
      stopped=true;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const clearLinkHint = installLinkHint(term, mouseCell);
    const renderer = term.renderer;
    // Ghostty Web 0.4.0 measures the Latin capital M. Reserve enough space
    // above and below the baseline for the Android CJK fallback face too.
    let repaint = false, emojiScale = 1;
    // Compose negative z layers below glyphs and above or below cell fills.
    // Install before the contrast and dirty-row adapters, so both still apply.
    let graphics;
    installTextRuns(renderer);
    if (renderer?.renderLine && renderer?.renderCellBackground) {
      const line = renderer.renderLine.bind(renderer);
      renderer.renderLine = (row,y,cols) => {
        const layers = graphics?.under(y);
        if (layers) return kittyRenderLine(renderer,row,y,cols,layers);
        return line(row,y,cols);
      };
    }
    const setContrast = installCodexContrast(renderer);
    window.setCodexContrast = value => {
      if (!setContrast(!!value)) return;
      repaint = true;
      invalidate();
    };
    // An iframe's own visualViewport stays at 1 during a desktop pinch.
    // Ghostty reallocates on every frame if a cell spans fractional pixels.
    const desktopViewport = window.amberTerminal.desktopViewport;
    function backingScale() {
      const native = window.devicePixelRatio || renderer.devicePixelRatio;
      if (!Number.isFinite(native)) return renderer.devicePixelRatio;
      const dpr = desktopViewport
        ? Math.min(4, Math.max(1, native * Math.max(1, desktopViewport.scale || 1))) : native;
      const m = renderer.metrics;
      if (Number.isInteger(dpr) || (m && Number.isInteger(m.width * dpr) && Number.isInteger(m.height * dpr)))
        return dpr;
      return desktopViewport ? Math.ceil(dpr) : Math.max(1, Math.min(2, Math.round(dpr)));
    }
    function fitGlyphs() {
      if (!renderer || typeof renderer.resize !== 'function') return;
      const metrics = renderer.metrics;
      const oldHeight = metrics?.height, oldBaseline = metrics?.baseline, oldWidth = metrics?.width;
      const ctx = renderer.getCanvas?.()?.getContext('2d');
      if (metrics && ctx) {
        ctx.save();
        ctx.font = term.options.fontSize + 'px ' + term.options.fontFamily;
        const sample = ctx.measureText('Agpy测试渲染国█');
        const emoji = ctx.measureText('✅🔥');
        // A 6.00098px Android mono advance is effectively 6px. Avoid
        // rounding a subpixel font-table error into an entire extra column.
        const advance = ctx.measureText('M').width;
        if (advance > 1 && advance - Math.floor(advance) < 0.05)
          metrics.width = Math.floor(advance);
        ctx.restore();
        const ascent = Math.ceil(sample.actualBoundingBoxAscent);
        const descent = Math.ceil(sample.actualBoundingBoxDescent);
        if (ascent > 0 && descent >= 0) {
          // Lay out the text grid using text bounds. Fit taller emoji in
          // their own cells instead of padding every line of the terminal.
          metrics.baseline = ascent;
          metrics.height = Math.max(ascent + Math.max(3, descent), Math.ceil(term.options.fontSize * 1.15));
          emojiScale = Math.min(1, ascent / (emoji.actualBoundingBoxAscent || ascent),
            (metrics.height - ascent) / (emoji.actualBoundingBoxDescent || 1));
        }
      }
      const scale = backingScale();
      if (scale === renderer.devicePixelRatio && oldWidth === metrics?.width && oldHeight === metrics?.height &&
          oldBaseline === metrics?.baseline) return;
      renderer.devicePixelRatio = scale;
      renderer.resize(term.cols, term.rows);
      repaint = true;
    }

    // FitAddon reserves 15 CSS pixels beyond the canvas. Keep the thumb
    // there instead of erasing the rightmost cells on each scroll.
    const gutter = typeof renderer?.renderScrollbar === 'function' &&
      typeof term.showScrollbar === 'function' && typeof el.style.setProperty === 'function';
    if (gutter) {
      renderer.renderScrollbar = () => {};
      term.showScrollbar = () => {};
    }
    fitGlyphs();

    // Android fallback fonts leave gaps in box outlines when line height
    // exceeds glyph height. Connect plain light rules at cell boundaries.
    // Styled text, hyperlinks and selections stay on Ghostty's text path.
    if (renderer?.ctx && typeof renderer.renderCellText === 'function') {
      const glyph = renderer.renderCellText.bind(renderer);
      const rules = new Map(Object.entries({
        '─':'lr','│':'ud','┌':'rd','┐':'ld','└':'ru','┘':'lu',
        '├':'urd','┤':'uld','┬':'lrd','┴':'lru','┼':'lrud',
        '╭':'rd','╮':'ld','╰':'ru','╯':'lu'
      }).map(([ch, edges]) => [ch.codePointAt(0), edges]));
      renderer.renderCellText = (cell, col, row) => {
        const cp = cell.codepoint;
        if (cp === 0x10eeee) return; // Kitty placeholder, never a printable glyph
        if ((cp === 0 || cp === 32) && !cell.flags && !cell.grapheme_len &&
            !cell.hyperlink_id && !renderer.hoveredLinkRange) return;
        if (emojiScale < 1 && (cp >= 0x1f000 && cp <= 0x1faff || cp >= 0x2300 &&
            cp < 0x2c00 && cell.width === 2)) {
          const {width, height, baseline} = renderer.metrics;
          const ctx = renderer.ctx;
          ctx.save();
          try {
            ctx.translate((1-emojiScale)*(col+cell.width/2)*width,(1-emojiScale)*(row*height+baseline));
            ctx.scale(emojiScale,emojiScale);
            return glyph(cell, col, row);
          } finally { ctx.restore(); }
        }
        const edges = cp >= 0x2500 && cp <= 0x2570 && rules.get(cp);
        if (!edges || cell.flags || cell.width !== 1 || cell.hyperlink_id || cell.grapheme_len ||
            renderer.currentSelectionCoords || renderer.hoveredLinkRange) return glyph(cell, col, row);
        const {width:w, height:h} = renderer.metrics;
        const ctx = renderer.ctx;
        const x = col * w, y = row * h;
        const a = x + w / 2, b = y + h / 2;
        ctx.save();
        ctx.strokeStyle = 'rgb(' + cell.fg_r + ',' + cell.fg_g + ',' + cell.fg_b + ')';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (cp >= 0x256d) {
          const end = edges[1] === 'u' ? y : y + h;
          ctx.moveTo(edges[0] === 'l' ? x : x + w, b);
          ctx.arcTo(a, b, a, end, Math.min(w, h) / 2);
          ctx.lineTo(a, end);
        } else {
          ctx.moveTo(edges.includes('l') ? x : a, b);
          ctx.lineTo(edges.includes('r') ? x + w : a, b);
          ctx.moveTo(a, edges.includes('u') ? y : b);
          ctx.lineTo(a, edges.includes('d') ? y + h : b);
        }
        ctx.stroke();
        ctx.restore();
      };
    }

    const invalidateRows = installFrameCache(term, renderer, gutter);
    const selectionAnchor = window.amberTerminal.bindDesktop && followSelection(term);

    // The pinned Ghostty Web 0.4.0 starts a perpetual RAF even with a steady
    // cursor. Drive its normal render pass once per dirty frame instead.
    // If a future build lacks these hooks, leave its own scheduler running.
    let cursorVisible = true;
    let paint = null, writing = false, positionIME;
    let parked = false, missedPaint = false;
    // Chat covers every pane. Continue consuming the stream (including
    // credit, terminal replies and resizes), but leave dirty rows pending.
    const covered = () => window.amberTerminal.covered?.();
    window.revealTerminal = () => { if (missedPaint) invalidate(); };
    // DEC synchronized updates may span many HC packets and animation
    // frames. Ghostty parses the mode, so split escapes and text that merely
    // looks like an escape need no second parser. Only hold presentation:
    // writes, input and flow-control acknowledgements must keep moving.
    let syncTimer = 0, syncTimedOut = false;
    function waitForCommit() {
      if (!term.getMode(2026)) {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = 0;
        syncTimedOut = false;
        return false;
      }
      if (syncTimedOut) return false;
      if (!syncTimer) {
        syncTimer = setTimeout(() => {
          syncTimer = 0;
          syncTimedOut = true;
          invalidate();
        }, 180);
      }
      return true;
    }
    const onDemand = Number.isInteger(term.animationFrameId) &&
      typeof term.startRenderLoop === 'function' && typeof term.onSelectionChange === 'function';
    // While panning an unchanged grid, move the overlapping pixels as one
    // block. Ghostty still draws all exposed rows, including wide characters.
    // Any write, layout or selection change requires a normal pass.
    let paintedOffset = 0, canSlide = typeof term.hasSelection === 'function' &&
      typeof term.getScrollbackLine === 'function' && typeof renderer?.getCanvas === 'function';
    function slide(offset) {
      const delta = offset - paintedOffset;
      if (!canSlide || offset <= 0 || paintedOffset <= 0 || !Number.isInteger(offset) ||
          !delta || Math.abs(delta) >= term.rows || (!gutter && term.scrollbarOpacity !== 1) ||
          term.hasSelection() || renderer.currentSelectionCoords || renderer.hoveredHyperlinkId ||
          renderer.hoveredLinkRange || alternate()) return false;
      const canvas = renderer.getCanvas?.();
      const grid = term.wasmTerm;
      if (!canvas || !grid?.getLine || !renderer.renderLine || !renderer.renderScrollbar) return false;
      const {height, width} = renderer.getMetrics();
      const scale = renderer.devicePixelRatio;
      if (canvas.height !== height * term.rows * scale || canvas.width !== width * term.cols * scale) return false;
      const ctx = canvas.getContext('2d');
      if (!ctx || ctx.isContextLost?.()) return false;
      const shift = delta * height * scale;
      const history = term.getScrollbackLength();
      const start = delta > 0 ? 0 : term.rows + delta;
      const end = delta > 0 ? delta : term.rows;
      ctx.save();
      try {
        ctx.resetTransform();
        invalidateRows();
        ctx.drawImage(canvas, 0, shift);
        ctx.scale(scale, scale);
        // Full redraw clears the next row after rasterizing each line. Near
        // the join, keep subpixel descenders off the already copied pixels.
        if (delta > 0) {
          ctx.beginPath();
          ctx.rect(0, 0, width * term.cols, height * end);
          ctx.clip();
        }
        // A fast swipe can expose many live rows. getLine decodes the entire
        // grid per call. Borrow just one viewport, after all history reads.
        let live;
        for (let y = start; y < end; y++) {
          let row;
          if (y < offset) row = term.getScrollbackLine(history - offset + y);
          else if (grid.getViewport && grid.update) {
            if (!live) {
              grid.update();
              live = grid.getViewport();
            }
            const first = (y - offset) * term.cols;
            row = live.slice(first, first + term.cols);
            if (row.length !== term.cols) return false;
          } else row = grid.getLine(y - offset);
          if (!row) return false;
          renderer.renderLine(row, y, term.cols);
        }
      } finally {
        ctx.restore();
      }
      if (!gutter) renderer.renderScrollbar(offset, history, term.rows, 1);
      return true;
    }
    graphics = window.createKittyGraphics?.(term, () => invalidate(), text => {
      if (ready && !stopped) post({op:'automatic', text});
    });
    const writeOutput = graphics ? graphics.write : term.write.bind(term);
    let lastEcho = -Infinity, echoTimer = null, echoGap = 4;
    function cancelEcho() {
      if (echoTimer !== null) clearTimeout(echoTimer);
      echoTimer = null;
    }
    // Both paint paths use Ghostty's dirty rows, cursor, image layers,
    // synchronized update handling and native IME anchor.
    let paintDeferred = false, checkDensity = false;
    function refreshDensity() {
      if (desktopViewport && !stopped && !parked && backingScale() !== renderer.devicePixelRatio) {
        checkDensity = true;
        invalidate();
      }
    }
    function draw() {
      paint = null;
      cancelEcho();
      if (stopped || waitForCommit()) return;
      const started = performance.now();
      const offset = term.getViewportY();
      if (remote?.needHistory(invalidate)) return;
      // Replacing the buffer clears it. Wait for a drawable frame so the
      // last picture survives a delayed worker or synchronized update.
      if (checkDensity) {
        checkDensity = false;
        const scale = backingScale();
        if (scale !== renderer.devicePixelRatio) {
          renderer.devicePixelRatio = scale;
          renderer.resize(term.cols, term.rows);
          repaint = true;
        }
      }
      selectionAnchor?.reconcile();
      paintDeferred = false;
      const redrawLayers = graphics?.prepare(offset);
      let reused = false;
      try { if (!redrawLayers) reused = slide(offset); } catch (_) { canSlide = false; }
      const visible = offset > 0 || term.getMode(25);
      // Hiding a stationary cursor can leave its painted block behind:
      // the cursor moved neither row nor column, so no row was dirty.
      if ((redrawLayers || repaint || (cursorVisible && !visible)) && renderer?.render && term.wasmTerm) {
        renderer.render(term.wasmTerm, true, offset, term, term.scrollbarOpacity);
      } else if (!reused) {
        term.startRenderLoop();
        cancelAnimationFrame(term.animationFrameId);
      }
      graphics?.paint(offset);
      positionIME?.(renderer?.lastCursorPosition, renderer?.metrics);
      cursorVisible = visible;
      repaint = false;
      paintedOffset = Number.isInteger(offset) ? offset : 0;
      const cost = performance.now() - started;
      // A cheap glyph need not wait behind a 4 ms timer (which can be
      // deferred by a stream of key events). Still coalesce fragments and
      // leave room for other tasks when canvas work becomes expensive.
      echoGap = Math.max(1, Math.min(4, cost * 2));
      window.amberTerminal.afterPaint?.(cost);
    }
    function drawFrame() {
      if (stopped) return;
      if (parked || document.hidden || covered()) { paint = null; missedPaint = true; return; }
      // Keep the paint token set while receive() drains a short tail.
      if (window.amberTerminal.beforePaint?.() === false) {
        paintDeferred = true;
        paint = requestAnimationFrame(drawFrame);
        return;
      }
      draw();
    }
    function invalidate(scrollOnly = false) {
      clearLinkHint?.();
      if (scrollOnly !== true) paintedOffset = 0;
      if (!onDemand || stopped || paint !== null) return;
      if (parked || document.hidden || covered()) { missedPaint = true; return; }
      missedPaint = false;
      paint = requestAnimationFrame(drawFrame);
    }
    function drawEcho(firstReply, trailing = false) {
      if (paint === null || stopped || document.hidden || covered() || window.amberTerminal.active?.() === false ||
          term.getViewportY() > 0) return;
      // Several replies to one key may land together. Whichever runs
      // first (the frame or the short trailing timer) cancels the other.
      const now = performance.now();
      const remaining = echoGap - (now - lastEcho);
      // Consecutive keys may reach the page in one burst. A pending timer
      // for a previous key can otherwise cost the new reply a whole frame.
      // Keep coalescing fragments and paints costing over a millisecond.
      if (!trailing && remaining > 0 && !(firstReply && echoGap <= 2)) {
        if (echoTimer === null) echoTimer = setTimeout(() => {
          echoTimer = null;
          drawEcho(false, true);
        }, Math.ceil(remaining));
        return;
      }
      lastEcho = now;
      cancelAnimationFrame(paint);
      draw();
    }
    if (onDemand) {
      cancelAnimationFrame(term.animationFrameId);
      term.onSelectionChange(invalidate);
      // Ghostty's selection helper requests a render on clear without
      // emitting onSelectionChange. Its built-in loop would notice the
      // dirty rows. Under on-demand painting we must wake the painter.
      const selection = term.selectionManager;
      if (typeof selection?.requestRender === 'function') {
        const request = selection.requestRender.bind(selection);
        selection.requestRender = (...args) => { request(...args); invalidate(); };
      }
      renderer?.getCanvas?.()?.addEventListener('contextrestored', () => {
        if (stopped) return;
        renderer.resize(term.cols, term.rows);
        repaint = true;
        invalidate();
      });
      window.addEventListener('focus', invalidate);
      if (desktopViewport) window.addEventListener('focus', refreshDensity);
      invalidate();
    }

    // Keep WebView editing inside the IME textarea. Ghostty makes its
    // container editable and cancels beforeinput, including on Android.
    el.removeAttribute('contenteditable');
    const keyboard = term.textarea;
    // The canvas is a reader. Only the explicit keyboard control may start
    // an IME session. WebView can keep an editor focused after Android Back.
    const direct = document.getElementById('direct');
    let composing = false, drafting = false, panel;
    function markDirect(active) {
      panel?.editor(active);
      direct.setAttribute('aria-pressed', String(active));
      direct.setAttribute('aria-label', active ? '收起直输键盘' : '打开直输键盘');
    }
    function closeEditor() {
      // IMEs can pause mid-composition without sending compositionend.
      // Never carry a pending candidate over to the next keyboard visit.
      composing = false;
      markDirect(false);
      keyboard.readOnly = true;
      keyboard.setAttribute('inputmode', 'none');
      if (document.activeElement === keyboard) keyboard.blur();
    }
    closeEditor();
    keyboard.setAttribute('enterkeyhint', 'enter');
    keyboard.setAttribute('autocomplete', 'off');
    keyboard.setAttribute('autocapitalize', 'none');
    keyboard.setAttribute('autocorrect', 'off');
    keyboard.spellcheck = false;
    keyboard.addEventListener('blur', closeEditor);
    window.closeTerminalEditor = closeEditor;
    // Ghostty attaches its own mouse/touch focus handlers to the canvas.
    // Keep physical keyboard events on the non-editable terminal container.
    el.addEventListener('mousedown', e => {
      if (window.amberTerminal.bindDesktop || e.target === keyboard) return;
      e.preventDefault();
      e.stopPropagation();
      if (keyboard.readOnly) el.focus({preventScroll:true});
    }, true);
    el.addEventListener('beforeinput', e => {
      if (e.target !== keyboard || keyboard.readOnly || drafting) return;
      e.stopPropagation();
      if (composing || e.isComposing || !e.cancelable) return;
      if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
        e.preventDefault();
        panel.type(e.inputType === 'deleteContentBackward' ? '\x7f' : '\x1b[3~');
        resetIME();
      }
    }, true);
    let ready = false, bracketed = false;
    window.enableInput = () => {
      if (!stopped) {
        term.options.disableStdin = false;
        ready = true;
      }
    };
    window.amberTerminal.onmessage = event => window.receive(event.data);
    window.receive = (encoded, echo = false, firstReply = false) => {
      if (stopped) return;
      try {
        // Make a local-realm view for Ghostty's instanceof checks.
        const bytes = typeof encoded === 'string'
          ? Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
          : ArrayBuffer.isView(encoded)
            ? new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength)
            : new Uint8Array(encoded);
        // The parent reuses its decompression and batching buffers as soon
        // as this call returns. Own a copy until the worker acknowledges.
        if(remote){
          const owned=bytes.slice();
          return remote.enqueue(()=>consume(owned,echo,firstReply));
        }
        return consume(bytes,echo,firstReply);
      } catch (_) { fail(); }
    };
    function consume(bytes,echo,firstReply) {
      try {
        const count = bytes.length;
        const offset = term.getViewportY();
        const history = offset > 0 ? term.getScrollbackLength() : 0;
        if(remote)return graphics.writeAsync(bytes).then(()=>{
          if(stopped)return;
          acknowledge();
          commit();
        });
        writing = true;
        writeOutput(bytes, acknowledge);
        commit();
        function acknowledge(){
          if (stopped) return;
          const mode = term.hasBracketedPaste();
          if (mode !== bracketed) {
            bracketed = mode;
            post({op: 'pasteMode', enabled: mode});
          }
          post({op: 'credit', count});
        }
        function commit(){
          invalidate();
          writing=true;
          if (!remote && offset > 0 && !alternate()) {
            const added = term.getScrollbackLength() - history;
            term.scrollToLine(offset + Math.max(0, added));
          }
          writing = false;
          selectionAnchor?.output();
          panel.mouseState();
          if (offset > 0 || !latest.hidden) indicator();
          // Paint only actual foreground output. The parser callback owns
          // credit even if the echo can be drawn immediately.
          if (echo === true && !offset && bytes.length <= 4096) drawEcho(firstReply);
          else cancelEcho();
        }
      } catch (_) {
        fail();
      }
    };
    const input = text => {
      if (!ready || stopped) return;
      bottom();
      // Keep UTF-16 pairs intact across Android message boundaries.
      for (let start = 0; start < text.length;) {
        let end = Math.min(text.length, start + 16000);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        post({op: 'input', text: text.slice(start, end)});
        start = end;
      }
    };
    term.onData(input);
    // Handle committed IME text once. Ghostty handles physical control keys.
    // Some Android IMEs do not issue DEL on an empty input connection.
    function resetIME() {
      keyboard.value = '\u200b';
      keyboard.setSelectionRange(1, 1);
    }
    resetIME();
    el.addEventListener('keydown', e => {
      // The Web host has already handled workspace shortcuts in document
      // capture. Leave Command defaults (reload, copy, paste...) to the
      // browser before Ghostty can consume them as plain terminal text.
      if (e.metaKey && window.amberTerminal.bindDesktop) {
        e.stopImmediatePropagation();
        return;
      }
      if (drafting) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (e.keyCode === 229 || composing || e.isComposing) {
        e.stopPropagation();
      } else if (panel.chordActive() && (e.key === 'Enter' || e.key === 'Tab') &&
                 !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        panel.type(e.key === 'Enter' ? '\r' : '\t');
        resetIME();
      } else if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        panel.type('\x7f');
        resetIME();
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        panel.type(e.key);
      }
    }, true);
    el.addEventListener('compositionstart', e => {
      e.stopPropagation();
      if (!keyboard.readOnly && !drafting) composing = true;
    }, true);
    el.addEventListener('compositionupdate', e => e.stopPropagation(), true);
    el.addEventListener('compositionend', e => {
      e.stopPropagation();
      composing = false;
      if (keyboard.readOnly || drafting) return;
      if (e.data) panel.type(e.data);
      resetIME();
    }, true);
    el.addEventListener('input', e => {
      e.stopPropagation();
      if (keyboard.readOnly || drafting || composing || e.isComposing) return;
      if (e.inputType === 'deleteContentBackward') panel.type('\x7f');
      else if (e.inputType === 'deleteContentForward') panel.type('\x1b[3~');
      else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') panel.type('\r');
      else if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') {
        // Some keyboards commit via a replacement and omit InputEvent.data.
        // Only inspect our single-use editor, never the terminal or clipboard.
        const committed = e.data ?? keyboard.value.replace(/^\u200b/, '');
        if (committed) panel.type(committed);
      }
      resetIME();
    }, true);

    // Scroll local history directly. Full-screen programs only receive wheel
    // reports if they explicitly opted into SGR mouse tracking, never arrows.
    const latest = document.getElementById('latest');
    const hint = document.getElementById('hint');
    const alternate = () => term.buffer.active.type === 'alternate';
    let frame = 0, hintTimer = 0, drag = null;
    function stopFling() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
    function showHint(text) {
      clearTimeout(hintTimer);
      if (!text) { hint.hidden = true; return; }
      hint.textContent = text;
      hint.hidden = false;
      hintTimer = setTimeout(() => { hint.hidden = true; }, 1500);
    }
    function indicator() {
      const n = Math.round(term.getViewportY());
      const max = term.getScrollbackLength();
      latest.hidden = !n || !max || alternate();
      if (gutter) {
        if (latest.hidden) el.style.removeProperty('--thumb-size');
        else {
          el.style.setProperty('--thumb-size', (100 * term.rows / (term.rows + max)) + '%');
          el.style.setProperty('--thumb-pos', (100 * (1 - n / max)) + '%');
        }
      }
      if (latest.hidden) return;
      hint.hidden = true;
      latest.textContent = '↓ 回到底部 · ' + n + ' 行';
    }
    function bottom() {
      stopFling();
      if (term.getViewportY() > 0) term.scrollToBottom();
    }
    term.onScroll(() => {
      if (!term.getViewportY()) remote?.releasePrefix();
      if (writing || remote?.adjusting) return;
      window.amberTerminal.gesture?.();
      panel.mouseState();
      indicator();
      invalidate(true);
    });
    latest.onclick = bottom;
    function move(lines) {
      if (!lines) return true;
      const before = term.getViewportY();
      term.scrollLines(-lines);
      const after = term.getViewportY();
      // No mousemove fires when the pointer stays still during a wheel drag.
      // Keep the original anchor in history and the moving end under the mouse.
      const s = term.selectionManager;
      if (s?.isSelecting && s.selectionEnd && after !== before) {
        s.selectionEnd.absoluteRow += Math.floor(before) - Math.floor(after);
        s.requestRender();
      }
      return after !== before;
    }
    // Trackpads deliver many sub-row deltas. Accumulate the remainder
    // locally, never leave the terminal parked a fraction above live output.
    let wheelCarry = 0, lastWheel = -Infinity, wheelTarget, lastSpeed;
    function mouseWheel(point, lines, limit = 4) {
      // Ghostty Web's default alternate-screen handler sends arrow keys,
      // even when the program requests mouse reports. Never fall through.
      if (!term.hasMouseTracking() || !term.getMode(1006) || term.getMode(1016)) return false;
      const cell = mouseCell(point, true);
      if (cell) {
        selectionAnchor?.beforeWheel();
        const report = '\x1b[<' + (lines < 0 ? 64 : 65) + ';' + cell + 'M';
        input(report.repeat(Math.min(limit, Math.abs(lines))));
      }
      return true;
    }
    term.attachCustomWheelEventHandler?.(event => {
      if (stopped || document.hidden || event.ctrlKey || event.metaKey || !event.deltaY) return true;
      const h = renderer.getMetrics().height;
      if (!h) return true;
      const alt = alternate();
      const speed = window.amberTerminal.wheelSpeed?.() ?? 1;
      const delta = event.deltaY * (event.deltaMode === 1 ? 1 : event.deltaMode === 2 ? term.rows : 1 / h);
      // A slow, discrete mouse notch can be less than one row at 0.25×.
      // Retain its fraction between notches, but discard stale trackpad noise.
      const idle = event.timeStamp - lastWheel > 180 && (speed >= 1 || Math.abs(delta) < 1);
      const fresh = wheelTarget !== alt || lastSpeed !== speed || idle;
      if (fresh || wheelCarry * event.deltaY < 0) wheelCarry = 0;
      wheelTarget = alt;
      lastSpeed = speed;
      lastWheel = event.timeStamp;
      // Limit a wheel notch to the usual four SGR steps *before* scaling.
      // Even a page-sized delta sends at most one small input batch.
      wheelCarry += (alt ? Math.max(-4, Math.min(4, delta)) : delta) * speed;
      const lines = Math.trunc(wheelCarry);
      wheelCarry -= lines;
      if (!lines) return true;
      stopFling();
      if (alt) {
        if (!mouseWheel(event, lines, 16) && hint.hidden) showHint('当前程序没有开启滚轮滚动');
      } else if (!move(-lines)) wheelCarry = 0;
      return true;
    });
    function fling(speed, rowHeight) {
      let time = performance.now(), carry = 0;
      function step(now) {
        frame = 0;
        if (stopped || alternate()) return;
        const dt = Math.min(35, Math.max(1, now - time));
        time = now;
        carry += speed * dt;
        speed *= Math.exp(-dt / 215);
        const lines = Math.trunc(carry / rowHeight);
        carry -= lines * rowHeight;
        if (move(lines) && Math.abs(speed) > 0.055) frame = requestAnimationFrame(step);
      }
      frame = requestAnimationFrame(step);
    }
    // Only a live, explicitly mouse-aware program may receive taps. Ignore
    // the canvas gutter and partial rows, using the actual cell rectangle.
    function canTrack() {
      return ready && !stopped && !document.hidden && window.amberTerminal.active?.() !== false &&
        term.hasMouseTracking() && term.getMode(1006) && !term.getMode(1016) &&
        (term.getMode(1000) || term.getMode(1002) || term.getMode(1003));
    }
    function mouseCell(t, clamp = false) {
      const canvas = term.renderer.getCanvas?.() || el;
      const r = canvas.getBoundingClientRect();
      const w = r.width / term.cols;
      const h = r.height ? r.height / term.rows : term.renderer.getMetrics().height;
      const x = 1 + Math.floor((t.clientX - r.left) / w);
      const y = 1 + Math.floor((t.clientY - r.top) / h);
      if (clamp && Number.isFinite(x) && Number.isFinite(y))
        return Math.min(term.cols, Math.max(1, x)) + ';' + Math.min(term.rows, Math.max(1, y));
      if (x >= 1 && x <= term.cols && y >= 1 && y <= term.rows) return x + ';' + y;
    }
    // Local links and images work even when the remote program has not
    // requested mouse reports. Both touch and hardware clicks use the same
    // cell coordinates and must finish on the same visible screen.
    function pressAt(point) {
      // The held canvas may still show a different link or remote control.
      return {cell:paintDeferred ? null : mouseCell(point), offset:term.getViewportY(), alt:alternate(),
        history:term.getScrollbackLength(), cols:term.cols, rows:term.rows};
    }
    function sameCell(p,point) {
      return p.cell && ready && !stopped && !document.hidden && p.alt===alternate() &&
        p.offset===term.getViewportY() && p.history===term.getScrollbackLength() &&
        p.cols===term.cols && p.rows===term.rows && p.cell===mouseCell(point);
    }
    function activateCell(cell,desktop=false) {
      const [x,y] = cell.split(';').map(Number);
      return window.amberTerminal.activateAt?.(term,x-1,y-1,desktop);
    }
    function sendClick(cell, button = 0) {
      const report = '\x1b[<' + button + ';' + cell;
      input(report + 'M' + report + 'm');
    }
    let press;
    if (window.amberTerminal.bindDesktop) {
      const canvas = renderer.getCanvas();
      const desktopMouse = {button:0};
      const reportMouse = () => window.amberTerminal.touchMode ? panel.mouseState() :
        term.getViewportY() === 0 && canTrack() ? desktopMouse : null;
      const reset = () => {
        if (press?.mode?.button === 2 && press.mode === panel.mouseState()) panel.clearRight();
        press = null;
      };
      const hardware = e => !e.shiftKey && !e.altKey && e.detail<=1 &&
        !e.sourceCapabilities?.firesTouchEvents && e.pointerType!=='touch';
      canvas.addEventListener('mousedown', e => {
        reset();
        if (!hardware(e)) return;
        const mode = reportMouse();
        if (e.button && !(e.button === 2 && window.amberTerminal.touchMode && mode && !mode.paused)) return;
        press = {...pressAt(e), x:e.clientX, y:e.clientY, mode, button:e.button, modified:e.ctrlKey || e.metaKey};
      }, true);
      canvas.addEventListener('mousemove', e => {
        if (press && Math.hypot(press.x-e.clientX, press.y-e.clientY) > 4) reset();
      });
      canvas.addEventListener('mouseleave', reset);
      canvas.addEventListener('pointercancel', reset);
      canvas.addEventListener('wheel', reset, {passive:true});
      window.addEventListener('blur', reset);
      // Keep the desktop context menu. Only the explicit mobile mouse
      // mode owns the secondary button of an attached physical mouse.
      canvas.addEventListener('contextmenu', e => {
        const touch = drag || e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents;
        if (!touch && (!window.amberTerminal.touchMode || !panel.mouseState() || term.getViewportY())) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (drag) drag.noTap = true;
      }, true);
      function finishClick(e) {
        const p = press;
        if (!p) return;
        const mouse = reportMouse();
        reset();
        if (e.button !== p.button || !hardware(e) || term.hasSelection() || !sameCell(p,e)) return;
        if (window.amberTerminal.touchMode && mouse !== p.mode) return;
        const live = mouse && mouse === p.mode && !mouse.paused && !p.modified && !e.ctrlKey && !e.metaKey;
        if (e.button === 2 || mouse?.button === 2) {
          if (live) sendClick(p.cell, 2);
          return;
        }
        if (graphics?.preview(e) || activateCell(p.cell,true)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        if (live) sendClick(p.cell);
      }
      canvas.addEventListener('click', finishClick, true);
      canvas.addEventListener('mouseup', e => { if (e.button === 2) finishClick(e); }, true);
      // The pinned selection helper also calls copy on an ordinary click
      // and reuses the IME editor on HTTP. Copy only a real selection,
      // keeping the editor and the last clipboard contents intact on click.
      const selection = term.selectionManager;
      if (selection?.copyToClipboard) selection.copyToClipboard = async text => {
        if (!term.hasSelection() || !text || stopped || document.hidden) return;
        let copied = false;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
          }
        } catch {}
        // The web surface supplies text/plain on the native copy event.
        if (!copied && term.hasSelection()) {
          try { copied = document.execCommand('copy'); } catch {}
        }
        if (!stopped) showHint(copied ? '已复制选区' : '自动复制受限，请使用浏览器的复制命令');
      };
    }
    el.addEventListener('touchstart', e => {
      const consumed = panel.busy() || !!frame;
      const dismissed = panel.dismiss();
      stopFling();
      const t = e.touches[0];
      // Keep the same sensitivity until release, even across a preference update.
      const {historySpeed=1,tuiSpeed=1,tuiImmediate=false} = window.amberTerminal.touchScroll?.() ?? {};
      drag = e.touches.length === 1 ? {
        press: pressAt(t), consumed,
        image: graphics?.hit(t),
        mouse: panel.mouseState(), dismissed,
        start: t.clientY, last: t.clientY, x: t.clientX, time: e.timeStamp,
        historySpeed, tuiSpeed, wheelStart: tuiImmediate ? 6 : 8,
        wheelInterval: tuiImmediate ? 0 : 30 / tuiSpeed,
        speed: 0, carry: 0, moved: false, alt: alternate(), h: term.renderer.getMetrics().height || 18
      } : null;
    }, {capture:true, passive:true});
    el.addEventListener('touchmove', e => {
      const d = drag;
      if (!d || e.touches.length !== 1 || alternate() !== d.alt) { drag = null; return; }
      const t = e.touches[0];
      // Allow slight drift while holding, but never turn a drag back into
      // a link tap or a remote mouse click when the finger returns.
      const distance = Math.hypot(t.clientY-d.start,t.clientX-d.x);
      if (distance >= 5) d.noTap = true;
      if (!d.moved && (d.alt ? Math.abs(t.clientY-d.start) < d.wheelStart : distance < 12)) return;
      d.moved = true;
      e.preventDefault();
      e.stopPropagation();
      const delta = t.clientY - d.last;
      if (d.alt) {
        // Keep the turning point through small tremors. A deliberate
        // reversal should respond as quickly as the start of a drag.
        if (!delta) return;
        const direction = Math.sign(delta);
        if (direction !== d.direction) {
          if (Math.abs(delta) < d.wheelStart) return;
          d.direction = direction;
          d.carry = 0;
          d.lastReport = undefined;
        }
        d.last = t.clientY;
        d.carry += Math.abs(delta);
        const step = 2 * d.h / d.tuiSpeed;
        const threshold = d.lastReport === undefined ? d.wheelStart : step;
        if (d.carry < threshold || (d.lastReport !== undefined && e.timeStamp - d.lastReport < d.wheelInterval)) return;
        // TUIs can accelerate wheel input. Preserve fractional travel, but
        // drop excess whole notches instead of replaying a burst on redraw.
        d.carry = (d.carry - threshold) % step;
        if (mouseWheel(t, -direction, 1)) d.lastReport = e.timeStamp;
        else if (!d.notified) {
          d.notified = true;
          showHint('当前程序没有开启滚轮滚动');
        }
        return;
      }
      const dt = Math.max(5, e.timeStamp - d.time);
      d.speed = Math.max(-3.5, Math.min(3.5, .4 * d.speed + .6 * delta / dt));
      d.time = e.timeStamp;
      d.last = t.clientY;
      d.carry += delta * 1.25 * d.historySpeed;
      const lines = Math.trunc(d.carry / d.h);
      if (!lines) return;
      d.carry -= lines * d.h;
      if (!term.getScrollbackLength()) {
        if (!d.notified) showHint('还没有可滚动的历史');
        d.notified = true;
      } else move(lines);
    }, {capture:true, passive:false});
    el.addEventListener('touchend', e => {
      const d = drag;
      drag = null;
      // Also consume long presses, interrupted flings and multi-touch
      // endings before they reach Ghostty's unconditional touchend focus.
      e.preventDefault();
      e.stopPropagation();
      const mouse = panel.mouseState();
      panel.clearRight();
      const up = e.changedTouches?.[0];
      if (d?.press && !d.consumed && !d.noTap && d.mouse === mouse && !d.moved && up && e.timeStamp-d.time < 350 &&
          Math.hypot(up.clientX-d.x,up.clientY-d.start)<5 && sameCell(d.press,up)) {
        // An explicitly armed right click is never a local activation.
        if (mouse?.button === 2) return sendClick(d.press.cell, 2);
        if (d.image) {
          if (d.image===graphics?.hit(up)) graphics.preview(up);
          return;
        }
        if (activateCell(d.press.cell)) return;
        if (d.dismissed || d.press.offset !== 0) return;
        if (mouse) {
          if (!mouse.paused) sendClick(d.press.cell);
        } else if (e.timeStamp-d.time<330) {
          window.amberTerminal.tap?.({x:d.x,y:d.start,time:d.time});
        }
      }
      if (d?.moved && !d.alt && e.timeStamp - d.time < 95 && Math.abs(d.speed) > .24) fling(d.speed * d.historySpeed, d.h);
    }, {capture:true, passive:false});
    el.addEventListener('touchcancel', () => { drag = null; panel.clearRight(); stopFling(); }, true);

    function openKeyboard() {
      if (!ready || stopped || document.hidden || document.getElementById('kitty-preview')?.open) return;
      if (document.activeElement === keyboard && !keyboard.readOnly) {
        closeEditor();
        post({op:'hideKeyboard'});
        return;
      }
      keyboard.readOnly = false;
      resetIME();
      keyboard.setAttribute('inputmode', 'text');
      keyboard.focus({preventScroll:true});
      markDirect(true);
      post({op:'keyboard'});
    }
    function openDraft() {
      if (!ready || stopped || document.hidden) return;
      // Stop accepting commits synchronously. Leave DOM focus intact until
      // Compose takes the input connection, since blur asks Android to hide it.
      drafting = true;
      composing = false;
      panel.reset();
      markDirect(false);
      post({op:'draft'});
    }
    const dock = document.getElementById('dock'), draft = document.getElementById('draft');
    window.setDraftState = (open, pending) => {
      drafting = open;
      if (open && !dock.hidden) panel.reset();
      dock.hidden = open;
      dock.dataset.pending = draft.dataset.pending = String(pending);
      draft.setAttribute('aria-label', pending ? '继续输入草稿与附件' : '输入草稿与附件');
    };
    panel = installKeyPanel(term, input, openKeyboard, openDraft, showHint, canTrack,
      open => post({op:'keyPanel', open}));
    window.dismissKeyPanel = () => {
      const dialog = document.getElementById('kitty-preview');
      if (dialog?.open) { dialog.close(); return true; }
      return panel.dismiss() || panel.exitMouse();
    };
    // Let the desktop host retain Ghostty's mouse selection and focus the IME
    // directly. The Android bridge has no desktop hooks.
    // Read backing dimensions, not layout. The host asks only on tab switches.
    window.terminalBytes = () => {
      const canvas = renderer?.getCanvas?.();
      const heap = remote ? remote.retainedBytes() + (sharedKeys ? 0 : ghostty.memory.buffer.byteLength) : term.wasmTerm?.memory?.buffer.byteLength || (8 << 20);
      return heap + (canvas ? 8 * canvas.width * canvas.height : 0) + (graphics?.retainedBytes?.() || 0);
    };
    positionIME = window.amberTerminal.bindDesktop?.(term, input, openKeyboard);
    function suspend() {
      clearLinkHint?.();
      cancelEcho();
      stopFling();
      press = drag = null;
      panel.reset();
      closeEditor();
    }
    function pausePainting() {
      if (paint !== null) {
        cancelAnimationFrame(paint);
        paint = null;
        missedPaint = true;
      }
      suspend();
    }
    function resumePainting() {
      if (parked || document.hidden) return;
      refreshDensity();
      if (missedPaint) invalidate();
      panel.resume();
    }
    // A hidden iframe still receives the parent page's visibility events.
    // Leave cached tabs dormant until the user actually selects them.
    window.suspendTerminal = () => { parked = true; pausePainting(); };
    window.resumeTerminal = (remeasure = false) => {
      parked = false;
      resumePainting();
      // A host pause can span a rotation without a new ResizeObserver event.
      if (remeasure) resize();
    };
    window.addEventListener('blur', suspend);
    document.addEventListener('visibilitychange', () => { if (document.hidden) pausePainting(); else resumePainting(); });
    window.jumpToLive = bottom;
    let previous = '';
    function resize() {
      if (stopped || parked || el.clientWidth < 40 || el.clientHeight < 24) return;
      panel.position();
      // Avoid losing the final IME animation step to FitAddon's cooldown.
      const size = fit.proposeDimensions();
      if (!size || size.cols < 2 || size.rows < 1) return;
      const id = size.cols + 'x' + size.rows;
      if (id === previous) return refreshDensity();
      previous = id;
      if(remote)return remote.enqueue(()=>applySize(size));
      applySize(size);
    }
    async function applySize(size) {
      // Preserve the first visible history row across a height-only resize.
      // The offset is relative to the *new* live grid after Ghostty resizes.
      const offset = term.getViewportY();
      const anchor = offset > 0 && size.cols === term.cols && !alternate()
        ? term.getScrollbackLength() - offset : null;
      press = drag = null;
      panel.clearRight();
      const oldHistory = term.getScrollbackLength();
      if(remote)await remote.resize(size.cols,size.rows);
      // Allocate once at the new grid dimensions, never at the old size
      // multiplied by the new pinch scale.
      if (desktopViewport) renderer.devicePixelRatio = backingScale();
      term.resize(size.cols, size.rows);
      selectionAnchor?.output();
      graphics?.resize(term.getScrollbackLength()-oldHistory);
      if (anchor !== null) term.scrollToLine(Math.max(0, term.getScrollbackLength() - anchor));
      if (anchor !== null || !latest.hidden) indicator();
      invalidate();
      if (renderer.metrics?.width && renderer.metrics?.height)
        window.amberTerminal.cellMetrics?.(renderer.metrics.width, renderer.metrics.height, term.options.fontSize);
      post({op: 'size', cols: term.cols, rows: term.rows});
    }
    window.setTerminalFontSize = size => {
      if (stopped || !validSize(size) || size === term.options.fontSize) return;
      term.options.fontSize = size;
      fitGlyphs();
      invalidate();
      resize();
    };
    let pending = 0, densityMedia;
    function scheduleResize() {
      if (stopped || parked) return;
      clearTimeout(pending);
      pending = setTimeout(resize, 80);
    }
    function densityChanged() {
      bindDensity();
      scheduleResize();
    }
    function bindDensity() {
      if (!desktopViewport) return;
      densityMedia?.removeEventListener('change', densityChanged);
      densityMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      densityMedia.addEventListener('change', densityChanged);
    }
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(el);
    desktopViewport?.addEventListener('resize', scheduleResize);
    bindDensity();
    window.addEventListener('pagehide', () => {
      stopped = true;
      clearTimeout(pending);
      clearLinkHint?.();
      clearTimeout(syncTimer);
      cancelEcho();
      if (paint !== null) cancelAnimationFrame(paint);
      stopFling();
      panel.reset();
      clearTimeout(hintTimer);
      observer.disconnect();
      desktopViewport?.removeEventListener('resize', scheduleResize);
      densityMedia?.removeEventListener('change', densityChanged);
      graphics?.dispose();
      term.dispose();
    }, {once:true});
    resize();
  } catch (_) {
    fail();
  }
})();
