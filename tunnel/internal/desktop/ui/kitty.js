'use strict';
// Kitty graphics APCs share the byte stream with the VT parser. Only consume
// ESC _ G ... ST. Never decode/re-encode the surrounding terminal text.
function createKittyGraphics(term, invalidate, reply) {
  const ESC = 27, maxEncoded = 16 << 20, maxPixels = 8 << 20;
  const images = new Map(), cache = window.amberTerminal.pictures ||
    (!window.amberTerminal.bindDesktop ? nativeKittyCache() : null);
  const decoder = new TextDecoder();
  let layer, host, dirty = false, disposed = false, painted = '';
  let tiles = [], serial = 0, pixels = 0, pendingBytes = 0, work = Promise.resolve();
  let partial, carry, discard = false, queued = 0;
  const alt = () => term.wasmTerm.isAlternateScreen();
  const cursor = () => term.wasmTerm.getCursor();
  const changed = () => { dirty = true; invalidate(); };
  const invalid = 'EINVAL:invalid image';
  const unsupported = 'ENOTSUP:unsupported graphics option';
  const quota = 'ENOSPC:image limit exceeded';

  function answer(o, error) {
    if (disposed || !o.i || o.q === 2 || (!error && o.q === 1)) return;
    const number = o.I ? ',I=' + o.I : '';
    const placement = o.p ? ',p=' + o.p : '';
    reply('\x1b_Gi=' + o.i + number + placement + ';' + (error || 'OK') + '\x1b\\');
  }
  function release(image) {
    if (!image || images.get(image.key) !== image) return;
    images.delete(image.key);
    pixels -= image.width * image.height;
    image.bitmap?.close();
    image.bytes = null;
    tiles = tiles.filter(t => t.image !== image);
    prune();
    changed();
  }
  function clear() {
    partial = null;
    for (const image of images.values()) release(image);
  }
  function remove(o) {
    partial = null;
    const d = o.d || 'a', mode = d.toLowerCase();
    const here = alt(), at = mode === 'c' ? cursor() : {x:o.x-1, y:o.y-1};
    const candidates = new Set(), virtualChanges = new Set();
    const byId = image => mode === 'i' || mode === 'n' ? image.key === o.i :
      mode === 'r' && image.key >= o.x && image.key <= o.y;
    for (const image of images.values()) {
      if (byId(image) || (mode === 'a' && image.alt === here)) candidates.add(image);
    }
    tiles = tiles.filter(t => {
      if (t.alt !== here) return true;
      if (t.virtual && !byId(t.image)) return true;
      if (t.parent && !byId(t.image)) return true;
      const col = t.left <= at.x && at.x < t.left + t.cols;
      const row = t.top <= at.y && at.y < t.top + t.rows;
      const hit = mode === 'a' ? t.top + t.rows > 0 :
        mode === 'x' ? col : mode === 'y' ? row : mode === 'z' ? t.z === o.z :
        mode === 'p' || mode === 'c' ? col && row : mode === 'q' ? col && row && t.z === o.z :
        byId(t.image) && (!o.p || o.p === t.p);
      if (hit) candidates.add(t.image);
      if (hit && t.virtual) virtualChanges.add(t.image);
      return !hit;
    });
    prune();
    for (const im of virtualChanges) save(im);
    if (d === 'I' && !o.p) cache?.forget(o.i);

    if (d !== mode) for (const image of candidates) {
      if (!tiles.some(t => t.image === image)) { cache?.forget(image.key); release(image); }
    }
    changed();
  }
  // Bound expanded bytes as well as the base64 payload. Never give the
  // browser a filename, shared-memory handle, external URL or vector image.
  async function inflate(bytes, size) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const result = new Uint8Array(size);
    let n = 0;
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        if (n + value.length > size) throw invalid;
        result.set(value, n);
        n += value.length;
      }
    } finally { await reader.cancel().catch(()=>{}); }
    if (n !== size) throw invalid;
    return result;
  }
  async function decode(image, o) {
    const {width, height, bytes} = image;
    if (o.f === 100) return createImageBitmap(new Blob([bytes], {type:'image/png'}));
    const count = width * height * (o.f / 8);
    const data = o.o === 'z' ? await inflate(bytes, count) : bytes;
    if (data.length !== count) throw invalid;
    const rgba = new Uint8ClampedArray(width * height * 4);
    if (o.f === 32) rgba.set(data);
    else for (let i = 0, j = 0; i < count;) {
      rgba[j++] = data[i++]; rgba[j++] = data[i++]; rgba[j++] = data[i++]; rgba[j++] = 255;
    }
    return createImageBitmap(new ImageData(rgba, width, height));
  }
  function transmit(o, encoded, query = false) {
    if (![24,32,100].includes(o.f) || (o.o && (o.o !== 'z' || o.f === 100))) throw unsupported;
    if (!encoded || encoded.length > maxEncoded) throw invalid;
    const binary = atob(encoded);
    if (queued >= 64 || pendingBytes + binary.length > (16 << 20)) throw quota;
    const bytes = new Uint8Array(binary.length);
    for (let i=0; i<bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    let width = o.s, height = o.v;
    if (o.f === 100) {
      const view = new DataView(bytes.buffer);
      if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 ||
          view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 ||
          view.getUint32(12) !== 0x49484452) throw invalid;
      width = view.getUint32(16); height = view.getUint32(20);
    }
    if (!width || !height || width > 16384 || height > 16384 || width*height > maxPixels) throw quota;
    if (o.f !== 100 && !o.o && bytes.length !== width * height * (o.f/8)) throw invalid;
    if (query) { answer(o); return; }
    const key = o.i || -(++serial);
    cache?.forget(key);
    release(images.get(key));
    while (images.size >= 48 || pixels + width*height > maxPixels) {
      const all = [...images.values()];
      release(all.find(im => !tiles.some(t => t.image === im)) || all[0]);
    }
    const image = {key, number:o.I, width, height, bytes, alt:alt()};
    images.set(key, image);
    pixels += width*height;
    pendingBytes += bytes.length; queued++;
    // Bound concurrent allocations. Deletion also cancels queued decodes.
    const charge = bytes.length;
    work = work.then(async () => {
      try {
        if (!image.bytes) return;
        const bitmap = await decode(image, o);
        if (images.get(key) !== image) { bitmap.close(); return; }
        image.bitmap = bitmap;
        if (key>0 && cache && encoded.length<=131000) {
          image.stored=[o.f,o.s,o.v,o.o,encoded];
          save(image);
        }
        changed();
        answer(o);
      } catch {
        if (images.get(key) === image) { release(image); answer(o, invalid); }
      } finally {
        image.bytes = null; pendingBytes -= charge; queued--;
      }
    });
    return image;
  }

  function prune() {
    // Remove the whole subtree if a parent has gone away. Links are actual
    // placement objects so moving an existing id moves its children too.
    const alive = new Set(tiles);
    tiles = tiles.filter(t => {
      for (let p=t.parent; p; p=p.parent) if (!alive.has(p)) return false;
      return true;
    });
  }
  function place(o, image) {
    if (!image) throw 'ENOENT:image not found';
    const {x=0,y=0,X=0,Y=0,z=0,p=0} = o;
    const w = Math.min(o.w || image.width, image.width-x);
    const h = Math.min(o.h || image.height, image.height-y);
    const {width:cw,height:ch} = term.renderer.metrics;
    const virtual = o.U===1, here=alt();
    if (w<=0 || h<=0 || X>=cw || Y>=ch || o.c>65535 || o.r>65535 ||
        (virtual && (o.P || !o.i)) || (o.Q && !o.P)) throw invalid;
    const existing = p && o.i && tiles.find(t => t.image===image && t.p===p && t.alt===here);
    let parent;
    if (o.P) {
      parent = tiles.find(t=>t.image.key===o.P && t.alt===here && (!o.Q || t.p===o.Q));
      if (!parent) throw 'ENOPARENT:parent not found';
      let depth=0;
      for (let link=parent; link; link=link.parent) {
        if (link===existing) throw 'ECYCLE:placement cycle';
        if (++depth>32) throw 'ETOODEEP:placement chain too long';
      }
    }
    // Size the bounding cells independently from the raster. Preserve the
    // source aspect ratio even if the requested rectangle is wider or taller.
    const scale = o.c || o.r ? Math.min(o.c ? (o.c*cw-X)/w : Infinity,
      o.r ? (o.r*ch-Y)/h : Infinity) : 1;
    const width=w*scale, height=h*scale;
    const cols=o.c || Math.ceil((width+X)/cw), rows=o.r || Math.ceil((height+Y)/ch);
    const origin = virtual || parent ? {x:0,y:0} : cursor();
    const t=existing || {};
    if (!existing) {
      if (tiles.length>=128) {
        const victim = tiles.find(k=>k!==parent && !tiles.some(child=>child.parent===k));
        if (!victim) throw quota;
        tiles.splice(tiles.indexOf(victim),1);
      }
      tiles.push(t);
    }
    Object.assign(t,{image,p,alt:here,left:origin.x,top:origin.y,cols,rows,x,y,w,h,X,Y,z,
      width:width/cw,height:height/ch,virtual,parent,dx:o.H||0,dy:o.V||0,options:o});
    if (o.C!==1 && !virtual && !parent) {
      const down = Math.min(term.rows-1-origin.y,rows);
      const right = Math.min(term.cols-1-origin.x,cols);
      cursorMove=((down>0 ? '\x1b['+down+'B' : '')+(right>0 ? '\x1b['+right+'C' : ''));
    }
    if (virtual && image.bitmap) save(image);
    changed();
  }
  function save(image) {
    if (!image.stored || !cache) return;
    // Persist only numeric geometry. Never keep an iframe, File, or bitmap
    // alive in the parent after a view has detached.
    const virtual=tiles.filter(t=>t.image===image && t.virtual).map(t=>t.options);
    cache.put(image.key,JSON.stringify([...image.stored,virtual]),virtual.length>0);
  }
  function restore(id, placeholders=false) {
    if (images.has(id)) return images.get(id);
    const payload = cache?.get(id);
    if (!payload) return;
    const [f,s,v,compression,encoded,templates] = JSON.parse(payload);
    if (placeholders && !templates?.length) return;
    const image = transmit({i:id,f,s,v,o:compression,q:2},encoded);
    if (templates?.length) for (const o of templates)
      if (o.i===id && o.U===1) place(o,image);
    return image;
  }
  function command(data) {
    const cut = data.indexOf(';'), fields = cut<0 ? data : data.slice(0,cut);
    const body = cut<0 ? '' : data.slice(cut+1);
    let o = Object.create(null);
    for (const field of fields ? fields.split(',') : []) {
      if (!/^[a-zA-Z]=([a-zA-Z]|-?\d{1,10})$/.test(field)) { partial = null; return; }
      const k = field[0], v = field.slice(2);
      if ('aetod'.includes(k)) o[k] = v;
      else {
        const n = Number(v);
        if (!Number.isInteger(n) || n > 0xffffffff || n < ('zHV'.includes(k) ? -2147483648 : 0)) { partial=null; return; }
        o[k] = n;
      }
    }
    // Capability probes are independent of an in-flight chunked upload.
    if (o.a==='q' && o.e) {
      if (!o.i || o.q) return;
      const keys={t:'fsvot',T:'fsvotpcCrxXyYwhzUPQHV',p:'pcCrxXyYwhzUPQHV',d:'dpxyz'}[o.e];
      let result='i='+o.i;
      if (keys) {
        result+=',e='+o.e;
        for (const key of keys) {
          const val=o[key];
          if (!val || (key==='f' && ![24,100].includes(val)) || key==='t' ||
              (key==='d' && !/^[iInNxXyYzZrRpPcCqQA]$/.test(val)) ||
              (key==='o' && val!=='z') || ('CU'.includes(key) && val!==1)) continue;
          result+=','+key+'='+val;
        }
      }
      reply('\x1b_G'+result+';OK\x1b\\');
      return;
    }
    if (o.a === 'd') {
      if (o.I) o.i = [...images.values()].reverse().find(im => im.number===o.I)?.key;
      remove(o); return;
    }
    if (partial && !o.a && Object.keys(o).every(k => k==='m'||k==='q')) {
      const {parts,options} = partial;
      partial.length += body.length;
      if (partial.length > maxEncoded || parts.length >= 8192 || body.length > 4096) {
        answer(options, quota); partial = null; return;
      }
      parts.push(body);
      if (o.m === 1) return;
      partial = null;
      dispatch(options,parts.join(''));
      return;
    }
    partial = null;
    if (body.length > 4096) { answer(o,quota); return; }
    if (o.m === 1) {
      partial = {parts:[body], options:o, length:body.length};
      return;
    }
    dispatch(o,body);
  }
  function dispatch(o, body) {
    try {
      const action = o.a || 't';
      o.f = o.f || 32;
      if ((o.t && o.t !== 'd') || o.U>1 || o.e || (o.i && o.I)) throw unsupported;
      if (action === 'q') {
        transmit(o,body,true); return;
      }
      if (o.I && action !== 'p') {
        do { o.i = (++serial) >>> 0; } while (!o.i || images.has(o.i));
      } else if (o.I) o.i = [...images.values()].reverse().find(im => im.number===o.I)?.key;
      if (action === 'p') {
        place(o,restore(o.i)); answer(o); return;
      }
      if (action !== 'T' && action !== 't') throw unsupported;
      const image = transmit(o,body);
      if (action === 'T') {
        try { place(o,image); } catch (e) { release(image); throw e; }
      }
    } catch (e) { answer(o, typeof e==='string' ? e : invalid); }
  }

  let margins=null, cursorMove;
  // Track screen-relative positions. History growth on the main screen
  // moves positions above row zero. Scrolling within DECSTBM or the alternate
  // screen never contributes additional scrollback.
  function shift(first,last,delta,history=false) {
    if (!delta || !tiles.length) return;
    const here=alt(), floor=history ? -term.getScrollbackLength() : first;
    let moved=false;
    tiles=tiles.filter(t=>{
      if (t.virtual || t.parent || t.alt!==here || t.top>=last ||
          (!history && t.top+t.rows<=first)) return true;
      moved=true;
      t.top+=delta;
      return t.top+t.rows>floor && t.top<last;
    });
    if (moved) { prune(); changed(); }
  }
  function* text(bytes) {
    if (!bytes.length) return;
    if (cache?.virtual && bytes.indexOf(0xf4)>=0) {
      restoreVirtual();
    }
    if (!tiles.length) { yield bytes; return; }
    if (hasVirtual) dirty=true;
    const here=alt();
    const first=margins?.first ?? 0, last=margins?.last ?? term.rows;
    const restricted=here || first!==0 || last!==term.rows;
    const before=here?0:term.getScrollbackLength();
    if (restricted && bytes.indexOf(10)>=0) {
      let start=0;
      while (start<bytes.length) {
        const lf=bytes.indexOf(10,start);
        if (lf<0) { yield bytes.subarray(start); break; }
        if (lf>start) yield bytes.subarray(start,lf);
        let end=lf+1;
        while (bytes[end]===10) end++;
        const y=cursor().y;
        yield bytes.subarray(lf,end);
        if (y>=first && y<last) shift(first,last,-Math.max(0,y+end-lf-last+1));
        start=end;
      }
      return;
    }
    yield bytes;
    if (!restricted) {
      const delta=term.wasmTerm.scrollAdvance?.() ?? term.getScrollbackLength()-before;
      if (delta>0) shift(0,last,-delta,true);
      // Ghostty evicts whole pages at its history limit.
      if (delta<0) {
        let lines=0;
        for (let i=bytes.indexOf(10);i>=0;i=bytes.indexOf(10,i+1)) lines++;
        shift(0,last,-lines,true);
      }
    }
  }
  function restoreVirtual() {
    for (const id of cache?.virtual?.() || []) {
      if (!images.has(id)) try { restore(id,true); } catch { cache.forget(id); }
    }
  }
  function* control(sequence,bytes) {
    if (sequence==='2J') remove({d:'a'});
    if (sequence==='3J') {
      tiles=tiles.filter(t=>t.alt || t.virtual || t.parent || t.top+t.rows>0);
      prune(); changed();
    }
    const switchScreen=/^\?(47|1047|1049)[hl]$/.test(sequence);
    const region=/^(\d*)(?:;(\d*))?r$/.exec(sequence);
    const scroll=/^(\d*)([STLM])$/.exec(sequence);
    let first=margins?.first ?? 0, last=margins?.last ?? term.rows;
    if (region) {
      const top=Number(region[1])||1, bottom=Number(region[2])||term.rows;
      if (top<bottom && bottom<=term.rows) margins={first:top-1,last:bottom};
    }
    if (scroll) {
      const type=scroll[2];
      if (type==='L'||type==='M') {
        const y=cursor().y;
        first=y<first || y>=last ? last : y;
      }
      const count=Math.min(last-first,Number(scroll[1])||1);
      if (count) shift(first,last,(type==='S'||type==='M')?-count:count);
    }
    if (sequence==='IND' && cursor().y===last-1) shift(first,last,-1,!alt() && first===0 && last===term.rows);
    if (sequence==='RI' && cursor().y===first) shift(first,last,1);
    yield bytes;
    if (switchScreen) {
      margins=null;
      if (!alt()) {
        tiles=tiles.filter(t=>!t.alt);
        for (const image of images.values()) if (image.alt) { cache?.forget(image.key); release(image); }
      }
      changed();
    }
  }
  // A placement may depend on the cursor after preceding text. Advance
  // the same decoder only once the owning VT has consumed that text.
  function write(bytes, done) {
    for(const part of consume(bytes)) term.write(part);
    queueMicrotask(done);
  }
  async function writeAsync(bytes) {
    for(const part of consume(bytes)) await term.write(part);
  }
  function* consume(bytes) {
    // The normal output path does not construct strings or touch the grid.
    if (!carry && !discard && !images.size && !partial && (bytes.indexOf(ESC)===-1 ||
        (bytes.indexOf(95)<0 && bytes.indexOf(114)<0 && bytes[bytes.length-1]!==ESC &&
         !bytes.subarray(-20).includes(ESC) && bytes.indexOf(0xf4)<0))) {
      if (cache?.virtual && bytes.indexOf(0xf4)>=0) restoreVirtual();
      return yield bytes;
    }
    if (carry) {
      const joined = new Uint8Array(carry.length+bytes.length);
      joined.set(carry); joined.set(bytes,carry.length);
      bytes = joined; carry = null;
    }
    let start = 0, i = 0;
    const hold = at => { carry = bytes.slice(at); start = bytes.length; };
    while (i < bytes.length) {
      if (discard) {
        const end = bytes.indexOf(ESC,i);
        if (end < 0) { start = bytes.length; break; }
        discard = false;
        start = i = end;
        if (bytes[end+1] === 92) { start = i = end+2; continue; }
      }
      i = bytes.indexOf(ESC,i);
      if (i < 0) break;
      if (i+1 === bytes.length || (bytes[i+1]===95 && i+2===bytes.length)) {
        yield* text(bytes.subarray(start,i)); hold(i); break;
      }
      if (bytes[i+1]===95 && bytes[i+2]===71) {
        yield* text(bytes.subarray(start,i));
        const end = bytes.indexOf(ESC,i+3);
        if (end < 0 || end+1 === bytes.length) {
          if (bytes.length-i <= 5120) hold(i);
          else { partial = null; discard = true; start = bytes.length; if (end>=0) hold(end); }
          break;
        }
        if (bytes[end+1] !== 92) { partial = null; start = i = end; continue; }
        if (end-i <= 5120) command(decoder.decode(bytes.subarray(i+3,end)));
        else partial = null;
        if (cursorMove) { yield cursorMove; cursorMove=null; }
        start = i = end+2;
        continue;
      }
      if (images.size || partial || bytes[i+1]===91 || bytes[i+1]===99) {
        const kind=bytes[i+1];
        if (kind===99) {
          yield* text(bytes.subarray(start,i)); clear(); margins=null; cache?.reset(); start=i;
        } else if (kind===91) {
          let j=i+2;
          while (j<bytes.length && j-i<24 && bytes[j]>=0x30 && bytes[j]<=0x3f) j++;
          if (j===bytes.length) { yield* text(bytes.subarray(start,i)); hold(i); break; }
          const final=bytes[j];
          // Avoid string allocation for SGR, cursor addressing and text.
          if (final===114 || (images.size || partial) &&
              (final===74 || final===83 || final===84 || final===76 || final===77 ||
               ((final===104 || final===108) && bytes[i+2]===63))) {
            const sequence=decoder.decode(bytes.subarray(i+2,j+1));
            if (/^(?:[23]J|\?(?:47|1047|1049)[hl]|\d*(?:;\d*)?r|\d*[STLM])$/.test(sequence)) {
              yield* text(bytes.subarray(start,i));
              yield* control(sequence,bytes.subarray(i,j+1));
              start=i=j+1; continue;
            }
          }
        } else if (tiles.length && (kind===68 || kind===77 || kind===69)) {
          yield* text(bytes.subarray(start,i));
          yield* control(kind===77?'RI':'IND',bytes.subarray(i,i+2));
          start=i=i+2; continue;
        }
      }
      i++;
    }
    yield* text(bytes.subarray(start));
  }

  function unmount() {
    host?.remove();
    if (layer) layer.width = 0;
    host = layer = null;
  }
  let visible=[], below=new Map(), overlayDirty=false, hasVirtual=false;
  function prepare(rawOffset) {
    if (!dirty && !tiles.length && !visible.length) return false;
    const offset=Math.max(0,Math.floor(rawOffset));
    const canvas=term.renderer.getCanvas();
    const signature=[offset,alt(),term.cols,term.rows,canvas.width,canvas.height].join('/');
    if (!dirty && signature===painted) return false;
    const unchangedSize=signature===painted;
    painted=signature;
    dirty=false;
    const oldBelow=below.size;
    hasVirtual=tiles.some(t=>t.virtual);
    const next=kittyLayout(term,offset,tiles);
    // If only ordinary text changed, keep the last raster and damage map.
    // Moving or replacing a placement must still invalidate the whole group.
    if (unchangedSize && next.length===visible.length && next.every((d,i)=>{
      const old=visible[i];
      return old.t===d.t && old.depth===d.t.z && old.x===d.x && old.y===d.y &&
        old.right===d.right && old.bottom===d.bottom && old.sx===d.sx &&
        old.sy===d.sy && old.sw===d.sw && old.sh===d.sh;
    })) return false;
    visible=next;
    below.clear();
    for (const d of visible) {
      d.depth=d.t.z;
      if (d.t.z<0) for (let y=Math.floor(d.y);y<d.bottom;y++) {
        if (!below.has(y)) below.set(y,[]);
        below.get(y).push(d);
      }
    }
    overlayDirty=true;
    return !!(oldBelow || below.size);
  }
  function paint() {
    if (!overlayDirty) return;
    overlayDirty=false;
    const above=visible.filter(d=>d.t.z>=0);
    if (!above.length) { if (layer) unmount(); return; }
    const canvas=term.renderer.getCanvas();
    if (!layer) {
      host=document.createElement('div');
      host.className='kitty-graphics';
      host.setAttribute('aria-hidden','true');
      host.style.cssText='position:absolute;pointer-events:none;overflow:hidden;inset:0';
      layer=document.createElement('canvas');
      host.attachShadow({mode:'open'}).append(layer);
      canvas.parentNode.append(host);
    }
    const cw=canvas.width/term.cols, ch=canvas.height/term.rows;
    const scale=term.renderer.devicePixelRatio || 1;
    let left=canvas.width, top=canvas.height, right=0, bottom=0;
    for (const d of above) {
      left=Math.min(left,Math.floor(d.x*cw));
      top=Math.min(top,Math.floor(d.y*ch));
      right=Math.max(right,Math.ceil(d.right*cw-1e-7));
      bottom=Math.max(bottom,Math.ceil(d.bottom*ch-1e-7));
    }
    const width=right-left, height=bottom-top;
    if (layer.width!==width) layer.width=width;
    if (layer.height!==height) layer.height=height;
    layer.style.cssText='display:block;position:absolute;left:'+left/scale+'px;top:'+top/scale+
      'px;width:'+width/scale+'px;height:'+height/scale+'px';
    const ctx=layer.getContext('2d');
    ctx.clearRect(0,0,width,height);
    for (const d of above) kittyDraw(ctx,d,cw,ch,left,top);
  }
  function hit(point) {
    if (!visible.length || !point) return;
    const rect=term.renderer.getCanvas().getBoundingClientRect();
    const x=((point.clientX ?? point.x)-rect.left)*term.cols/rect.width;
    const y=((point.clientY ?? point.y)-rect.top)*term.rows/rect.height;
    for (let i=visible.length-1; i>=0; i--) {
      const d=visible[i];
      if (d.t.image.bitmap && images.get(d.t.image.key)===d.t.image &&
          x>=d.x && x<d.right && y>=d.y && y<d.bottom) return d.t.image;
    }
  }
  function preview(point) {
    const image=hit(point);
    return image && (cache?.preview?.(image.bitmap) || kittyPreview(image.bitmap));
  }
  function resize(delta) {
    margins=null;
    if (delta && !alt()) for (const t of tiles)
      if (!t.alt && !t.parent && !t.virtual) t.top-=delta;
    if (tiles.length) changed();
  }
  return {write,writeAsync,prepare,paint,hit,preview,resize,under:y=>below.get(y),
    retainedBytes:()=>4*pixels + pendingBytes + (partial?.length || 0) + (carry?.byteLength || 0) +
      (layer ? 4*layer.width*layer.height : 0),
    dispose() { disposed=true; clear(); unmount(); carry=null; visible=[]; below.clear(); }};
}

// The native WebView can be recreated on tab change. Send only bounded
// encoded thumbnails through the existing fixed-origin renderer bridge.
function nativeKittyCache() {
  const previous = new Map();
  window.seedKitty = (id,payload) => previous.set(id,payload);
  const send = (id,payload) => window.amberTerminal.postMessage(JSON.stringify({op:'picture', id, payload}));
  return {
    get:id=>previous.get(id),
    virtual:()=>previous.keys(),
    reset(){previous.clear(); send(0,'')},
    forget(id){if(id>0){previous.delete(id);send(id,'')}},
    put(id,payload){if (payload.length<=65536) send(id,payload)}
  };
}
