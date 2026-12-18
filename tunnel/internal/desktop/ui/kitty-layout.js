'use strict';
// Kitty's row/column numbering is a fixed Unicode 6.0 lookup, not arithmetic.
// https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders
const kittyMarks = [
  0x305,0x30d,0x30e,0x310,0x312,0x33d,0x33e,0x33f,0x346,0x34a,0x34b,0x34c,
  0x350,0x351,0x352,0x357,0x35b,0x363,0x364,0x365,0x366,0x367,0x368,0x369,
  0x36a,0x36b,0x36c,0x36d,0x36e,0x36f,0x483,0x484,0x485,0x486,0x487,0x592,
  0x593,0x594,0x595,0x597,0x598,0x599,0x59c,0x59d,0x59e,0x59f,0x5a0,0x5a1,
  0x5a8,0x5a9,0x5ab,0x5ac,0x5af,0x5c4,0x610,0x611,0x612,0x613,0x614,0x615,
  0x616,0x617,0x657,0x658,0x659,0x65a,0x65b,0x65d,0x65e,0x6d6,0x6d7,0x6d8,
  0x6d9,0x6da,0x6db,0x6dc,0x6df,0x6e0,0x6e1,0x6e2,0x6e4,0x6e7,0x6e8,0x6eb,
  0x6ec,0x730,0x732,0x733,0x735,0x736,0x73a,0x73d,0x73f,0x740,0x741,0x743,
  0x745,0x747,0x749,0x74a,0x7eb,0x7ec,0x7ed,0x7ee,0x7ef,0x7f0,0x7f1,0x7f3,
  0x816,0x817,0x818,0x819,0x81b,0x81c,0x81d,0x81e,0x81f,0x820,0x821,0x822,
  0x823,0x825,0x826,0x827,0x829,0x82a,0x82b,0x82c,0x82d,0x951,0x953,0x954,
  0xf82,0xf83,0xf86,0xf87,0x135d,0x135e,0x135f,0x17dd,0x193a,0x1a17,0x1a75,0x1a76,
  0x1a77,0x1a78,0x1a79,0x1a7a,0x1a7b,0x1a7c,0x1b6b,0x1b6d,0x1b6e,0x1b6f,0x1b70,0x1b71,
  0x1b72,0x1b73,0x1cd0,0x1cd1,0x1cd2,0x1cda,0x1cdb,0x1ce0,0x1dc0,0x1dc1,0x1dc3,0x1dc4,
  0x1dc5,0x1dc6,0x1dc7,0x1dc8,0x1dc9,0x1dcb,0x1dcc,0x1dd1,0x1dd2,0x1dd3,0x1dd4,0x1dd5,
  0x1dd6,0x1dd7,0x1dd8,0x1dd9,0x1dda,0x1ddb,0x1ddc,0x1ddd,0x1dde,0x1ddf,0x1de0,0x1de1,
  0x1de2,0x1de3,0x1de4,0x1de5,0x1de6,0x1dfe,0x20d0,0x20d1,0x20d4,0x20d5,0x20d6,0x20d7,
  0x20db,0x20dc,0x20e1,0x20e7,0x20e9,0x20f0,0x2cef,0x2cf0,0x2cf1,0x2de0,0x2de1,0x2de2,
  0x2de3,0x2de4,0x2de5,0x2de6,0x2de7,0x2de8,0x2de9,0x2dea,0x2deb,0x2dec,0x2ded,0x2dee,
  0x2def,0x2df0,0x2df1,0x2df2,0x2df3,0x2df4,0x2df5,0x2df6,0x2df7,0x2df8,0x2df9,0x2dfa,
  0x2dfb,0x2dfc,0x2dfd,0x2dfe,0x2dff,0xa66f,0xa67c,0xa67d,0xa6f0,0xa6f1,0xa8e0,0xa8e1,
  0xa8e2,0xa8e3,0xa8e4,0xa8e5,0xa8e6,0xa8e7,0xa8e8,0xa8e9,0xa8ea,0xa8eb,0xa8ec,0xa8ed,
  0xa8ee,0xa8ef,0xa8f0,0xa8f1,0xaab0,0xaab2,0xaab3,0xaab7,0xaab8,0xaabe,0xaabf,0xaac1,
  0xfe20,0xfe21,0xfe22,0xfe23,0xfe24,0xfe25,0xfe26,0x10a0f,0x10a38,0x1d185,0x1d186,0x1d187,
  0x1d188,0x1d189,0x1d1aa,0x1d1ab,0x1d1ac,0x1d1ad,0x1d242,0x1d243,0x1d244,
];
const kittyPlaceholder = 0x10eeee;
const kittyUnderBackground = -1073741824;

// Ghostty Web 0.4 resolves indexed colors to RGB in the WASM cell pool.
// Prefer an exact truecolor id. Only consider the palette if it identifies
// an existing virtual placement. Do not turn arbitrary colored text into ids.
let indexedKittyColors;
function kittyPalette() {
  if (indexedKittyColors) return indexedKittyColors;
  const colors = [0x1d1f21,0xcc6666,0xb5bd68,0xf0c674,0x81a2be,0xb294bb,0x8abeb7,0xc5c8c6,
    0x666666,0xd54e53,0xb9ca4a,0xe7c547,0x7aa6da,0xc397d8,0x70c0b1,0xeaeaea];
  const channel = i => i ? 55+40*i : 0;
  for (let i=0; i<216; i++)
    colors.push(channel(Math.floor(i/36))*65536+channel(Math.floor(i/6)%6)*256+channel(i%6));
  for (let i=0; i<24; i++) colors.push((8+i*10)*0x10101);
  indexedKittyColors=colors;
  return colors;
}

function kittyVirtualRows(term, offset, templates) {
  const grid = term.wasmTerm, history = term.getScrollbackLength();
  const palette = kittyPalette(), byColor = new Map(), byId = new Map();
  for (const t of templates) {
    const id = t.image.key, low = id & 0xffffff;
    byId.set(id,t);
    if (low < 256) byColor.set(palette[low]+id-low,t);
  }
  const result = [];
  let live;
  // Only called while a virtual placement exists and text or layout changed.
  // Read history first because the two accessors can share WASM scratch space.
  for (let y=0; y<term.rows; y++) {
    const row = y-offset;
    if (row>=0 && !live) { grid.update(); live = grid.getViewport(); }
    const cells = row<0 ? term.getScrollbackLine(history+row) : live;
    if (!cells) continue;
    const base = row<0 ? 0 : row*term.cols;
    let prior, run;
    for (let x=0; x<term.cols; x++) {
      const cell = cells[base+x];
      if (cell?.codepoint !== kittyPlaceholder) { prior = run = null; continue; }
      const color = (cell.fg_r<<16) | (cell.fg_g<<8) | cell.fg_b;
      const marks = cell.grapheme_len ? (row<0 ? grid.getScrollbackGrapheme(history+row,x) :
        grid.getGrapheme(row,x)) : null;
      const index = n => marks?.[n] ? kittyMarks.indexOf(marks[n]) : -1;
      const same = prior && prior.color === color;
      let r=index(1), c=index(2), high=index(3);
      if (r<0) r = same ? prior.r : 0;
      if (c<0) c = same && r===prior.r ? prior.c+1 : 0;
      if (high<0) high = same && r===prior.r && c===prior.c+1 ? prior.high : 0;
      prior = {r,c,high,color};
      const id = high*0x1000000 + color;
      const t = byId.get(id) || byColor.get(id);
      if (!t || c>=t.cols || r>=t.rows) { run=null; continue; }
      if (run && run.t===t && run.left===x-c && run.top===y-r) run.right++;
      else {
        run = {t,left:x-c,top:y-r,x,y,right:x+1};
        result.push(run);
        if (result.length>=8192) return result;
      }
    }
  }
  return result;
}

// Work in grid units until rasterization. Clip the destination and source
// together, including holes in a virtual image and partially scrolled rows.
function kittyLayout(term, offset, tiles) {
  const {width:cw,height:ch} = term.renderer.metrics;
  const here = term.wasmTerm.isAlternateScreen();
  const draw = [], templates = [], children = new Map();
  for (const t of tiles) {
    if (t.alt !== here) continue;
    if (t.parent) {
      if (!children.has(t.parent)) children.set(t.parent,[]);
      children.get(t.parent).push(t);
    } else if (t.virtual) templates.push(t);
  }
  function project(t,left,top,clip) {
    if (!t.image.bitmap || draw.length>=8192) return;
    const x0=left+t.X/cw, y0=top+t.Y/ch;
    const w=t.width, h=t.height;
    const x=Math.max(0,x0,clip?.x ?? 0), y=Math.max(0,y0,clip?.y ?? 0);
    const right=Math.min(term.cols,x0+w,clip?.right ?? term.cols);
    const bottom=Math.min(term.rows,y0+h,clip ? clip.y+1 : term.rows);
    if (right<=x || bottom<=y) return;
    draw.push({t,x,y,right,bottom,sx:t.x+(x-x0)*t.w/w,sy:t.y+(y-y0)*t.h/h,
      sw:(right-x)*t.w/w,sh:(bottom-y)*t.h/h});
  }
  function group(t,left,top) {
    project(t,left,top);
    for (const child of children.get(t) || []) group(child,left+child.dx,top+child.dy);
  }
  for (const t of tiles) {
    if (!t.virtual && !t.parent && t.alt===here) group(t,t.left,t.top+offset);
  }
  if (templates.length) {
    // A virtual parent has one anchor at the minimum x/y of all its runs.
    const anchors=new Map();
    for (const run of kittyVirtualRows(term,offset,templates)) {
      project(run.t,run.left,run.top,run);
      if (children.has(run.t)) {
        const at=anchors.get(run.t) || {left:run.left,top:run.top};
        at.left=Math.min(at.left,run.left);
        at.top=Math.min(at.top,run.top);
        anchors.set(run.t,at);
      }
    }
    for (const [t,at] of anchors) for (const child of children.get(t))
      group(child,at.left+child.dx,at.top+child.dy);
  }
  return draw.sort((a,b)=>a.t.z-b.t.z || a.t.image.key-b.t.image.key);
}

function kittyDraw(ctx,d,cw,ch,left=0,top=0) {
  ctx.drawImage(d.t.image.bitmap,d.sx,d.sy,d.sw,d.sh,d.x*cw-left,d.y*ch-top,
    (d.right-d.x)*cw,(d.bottom-d.y)*ch);
}

// Insert negative layers into Ghostty's normal background / glyph passes.
// Positive layers stay in their own tightly cropped, pointer-transparent canvas.
function kittyRenderLine(renderer,row,y,cols,layers) {
  const ctx=renderer.ctx, {width,height}=renderer.metrics;
  const paint = deep => {
    ctx.save();
    ctx.beginPath(); ctx.rect(0,y*height,cols*width,height); ctx.clip();
    for (const d of layers) if ((d.t.z < kittyUnderBackground) === deep)
      kittyDraw(ctx,d,width,height);
    ctx.restore();
  };
  ctx.fillStyle=renderer.theme.background;
  ctx.fillRect(0,y*height,cols*width,height);
  paint(true);
  for (let x=0;x<row.length;x++) if (row[x].width) renderer.renderCellBackground(row[x],x,y);
  paint(false);
  for (let x=0;x<row.length;x++) if (row[x].width) renderer.renderCellText(row[x],x,y);
}

// Snapshot the actual transmitted raster on explicit click. A terminal may
// send a thumbnail rather than an original file, or delete it while open.
function kittyPreview(bitmap) {
  const dialog=document.createElement('dialog');
  dialog.id='kitty-preview';
  dialog.setAttribute('aria-label','终端图片预览');
  const bar=document.createElement('header'), area=document.createElement('div');
  const canvas=document.createElement('canvas'), size=document.createElement('span');
  canvas.width=bitmap.width; canvas.height=bitmap.height;
  canvas.getContext('2d').drawImage(bitmap,0,0);
  const small=Math.max(bitmap.width,bitmap.height)<256;
  size.textContent=(small?'终端小图 · ':'')+bitmap.width+' × '+bitmap.height;
  size.title='此处显示终端程序传来的像素';
  bar.append(size);
  function button(name,caption,action) {
    const b=document.createElement('button');
    b.setAttribute('aria-label',name); b.textContent=caption; b.onclick=action;
    bar.append(b);
  }
  let ratio=0;
  // Fitting down is useful. Enlarging a small protocol thumbnail by
  // twenty times on open cannot reveal detail that was never transmitted.
  const fit = () => Math.min(1,area.clientWidth/canvas.width,area.clientHeight/canvas.height);
  function zoom(value) {
    const old = ratio || fit();
    const x = (area.scrollLeft+area.clientWidth/2)/Math.max(canvas.width*old,area.clientWidth);
    const y = (area.scrollTop+area.clientHeight/2)/Math.max(canvas.height*old,area.clientHeight);
    ratio=value ? Math.min(Math.max(fit()*3,16),Math.max(0.01,value)) : 0;
    const scale = ratio || fit();
    canvas.style.width=canvas.width*scale+'px';
    canvas.style.height=canvas.height*scale+'px';
    canvas.style.maxWidth=canvas.style.maxHeight='none';
    area.scrollTo(x*canvas.width*scale-area.clientWidth/2,y*canvas.height*scale-area.clientHeight/2);
  }
  button('缩小','−',()=>zoom((ratio || fit())/1.5));
  button('适应窗口','适应',()=>zoom(0));
  button('实际像素','1:1',()=>zoom(1));
  button('放大','＋',()=>zoom((ratio || fit())*1.5));
  button('关闭图片预览','✕',()=>dialog.close());
  canvas.onclick=()=>zoom(ratio?0:(fit()>=1?2:1));
  area.onclick=e=>{ if (e.target===area) dialog.close(); };
  area.append(canvas); dialog.append(bar,area); document.body.append(dialog);
  const tell = open => {
    if (!window.amberTerminal.bindDesktop) window.amberTerminal.postMessage(JSON.stringify({op:'keyPanel',open}));
  };
  const observer=new ResizeObserver(()=>{ if (dialog.open && !ratio) zoom(0); });
  dialog.onclose=()=>{
    observer.disconnect();
    canvas.width=0; dialog.remove(); tell(false);
    window.amberTerminal.afterPreview?.();
  };
  dialog.showModal(); zoom(0); observer.observe(area); tell(true);
  return true;
}
