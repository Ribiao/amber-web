// One renderer per attachment. The parent owns the socket, not this frame.
'use strict';
const owner = parent.surfaceFor(window);
window.setPaneFocus=selected=>document.documentElement.classList.toggle('unfocusedPane',!selected);
window.setPaneFocus(owner.foreground?.()!==false);
// Select on the down event, ahead of Ghostty's selection, link, touch
// and IME handlers. Hover and incidental iframe focus must never select.
if(owner.select)document.addEventListener('pointerdown',owner.select,{passive:true,capture:true});
// Leave room for a selection or a drag, even before the viewport moves.
if(owner.gesture)document.addEventListener('pointerdown',owner.gesture,{passive:true,capture:true});
const touchMode=owner.touchMode??matchMedia('(pointer:coarse)').matches;
document.documentElement.classList.toggle('touch',touchMode);
// Ghostty draws into a canvas, but the OS asks the focused textarea for
// IME coordinates. Both share #term's origin. Use the last painted grid in
// CSS pixels, including horizontal-only moves and hidden TUI cursors.
function desktopIME(term,el){
  const editor=term.textarea;
  // The selection helper temporarily writes fixed pointer coordinates
  // and then resets the editor to 0 x 0 on context-menu dismissal.
  // Reveal the actual native editor only while composing. Keep browser
  // selection, marked text, caret and the OS candidate anchor together.
  const style=document.createElement('style');
  style.textContent=`#term textarea{
    position:absolute!important; left:var(--ime-x,0px)!important; top:var(--ime-y,0px)!important;
    width:calc(100% - var(--ime-x,0px))!important;
    height:var(--ime-line,1px)!important; line-height:var(--ime-line,1px);
    font-family:monospace; pointer-events:none!important; clip-path:none!important;
  }
  #term textarea[data-preedit]:focus:not([readonly]){
    opacity:1!important; z-index:1!important; outline:0; border-radius:2px;
    width:min(100%,var(--ime-width))!important;
    left:clamp(0px,var(--ime-x,0px),100% - var(--ime-width))!important;
    white-space:pre!important; color:#291905; caret-color:#341d03;
    background:#ffcd8d; box-shadow:0 0 0 1px #ffcd8d;
  }
  #term textarea[data-preedit]::selection{
    background:#895b2e; color:#fff;
  }`;
  document.head.append(style);
  let x,y,line,font,measure;
  function preedit(text){
    if(!text||editor.readOnly){
      editor.removeAttribute('data-preedit');
      editor.style.removeProperty('--ime-width');
      return;
    }
    // Measure without changing the composition range or forcing layout.
    // At the right edge slide the editor left only as far as necessary.
    measure??=document.createElement('canvas').getContext('2d');
    measure.font=term.options.fontSize+'px monospace';
    const width=Math.ceil(measure.measureText(text).width)+4;
    editor.style.setProperty('--ime-width',width+'px');
    editor.setAttribute('data-preedit','');
  }
  el.addEventListener('compositionstart',e=>{
    if(e.target===editor&&!editor.readOnly)window.jumpToLive();
  },true);
  el.addEventListener('compositionupdate',e=>{
    if(e.target===editor)preedit(e.data);
  },true);
  el.addEventListener('compositionend',()=>preedit(''),true);
  editor.addEventListener('blur',()=>preedit(''));
  return (cursor,metrics)=>{
    if(!cursor||!metrics)return;
    const left=Math.min(term.cols-1,Math.max(0,cursor.x))*metrics.width;
    const top=Math.min(term.rows-1,Math.max(0,cursor.y))*metrics.height;
    if(left!==x)editor.style.setProperty('--ime-x',left+'px');
    if(top!==y)editor.style.setProperty('--ime-y',top+'px');
    if(metrics.height!==line)editor.style.setProperty('--ime-line',metrics.height+'px');
    if(term.options.fontSize!==font){
      editor.style.fontSize=term.options.fontSize+'px';
      if(editor.hasAttribute('data-preedit'))preedit(editor.value);
    }
    x=left;y=top;line=metrics.height;font=term.options.fontSize;
  };
}
// Read OSC 8 metadata from the exact cell, even for identical labels, page
// changes and scrollback. The bundled JS wrapper exposes only a boolean ID.
// A malformed explicit target must never fall back to its visible label.
function cellLink(grid,row,col){
  if(grid.linkAt)return grid.linkAt(row,col);
  const api=grid.exports;
  if(!api?.amber_link_at)return null;
  const length=api.amber_link_at(grid.handle,row,col,0,0);
  if(!length)return null;
  if(length>8192)return '';
  const ptr=api.ghostty_wasm_alloc_u8_array(length);
  if(!ptr)return '';
  try{
    if(api.amber_link_at(grid.handle,row,col,ptr,length)!==length)return '';
    return new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(grid.memory.buffer,ptr,length));
  }catch{return ''}
  finally{api.ghostty_wasm_free_u8_array(ptr,length)}
}
// Join only soft wraps for normal activation. Bound the work for commands
// which print one enormous logical line.
function clickedLine(term,history,absoluteRow,col){
  const limit=Math.min(128,Math.ceil(8192/term.cols));
  let start=absoluteRow,end=absoluteRow;
  while(start>0&&absoluteRow-start<limit&&terminalRowContinues(term,start,history))start--;
  while(end<history+term.rows-1&&end-absoluteRow<limit&&terminalRowContinues(term,end+1,history))end++;
  const result=terminalTextRange(term,{absoluteRow:start,col:0},{absoluteRow:end,col:term.cols-1},{absoluteRow,col});
  // Don't activate a truncated URL at the edge of the read window.
  if(end<history+term.rows-1&&terminalRowContinues(term,end+1,history))result.text=result.text.replace(/\S+$/,'');
  result.single=start===end;
  result.start=start;result.end=end;
  return result;
}
function textLink(line,hit){
  const urls=/(?:https?:\/\/|\/download\?)[^\s<>"`\x00-\x1f\x7f，。！？；、“”‘’（）【】《》]+/gi;
  for(const match of line.matchAll(urls)){
    const start=match.index;
    if(start>0&&/[\w+.-]/.test(line[start-1]))continue;
    if(match[0][0]==='/'&&start>0&&!/[\s(\[<"'`]/.test(line[start-1]))continue;
    let href=match[0].replace(/[.,;:!?']+$/,'');
    // Keep balanced URL path characters such as /wiki/Foo_(bar).
    for(const [open,close] of ['()','[]','{}']){
      let extra=href.split(close).length-href.split(open).length;
      while(extra>0&&href.endsWith(close)){href=href.slice(0,-1);extra--}
    }
    const end=start+href.length;
    if(hit>=start&&hit<end)return href;
    // Some programs print literal Markdown instead of emitting OSC 8.
    if(line.slice(start-2,start)===']('&&line[end]===')'){
      const label=line.lastIndexOf('[',start-2);
      if(label>=0&&hit>label&&hit<start-2&&!line.slice(label+1,start-2).includes(']'))return href;
    }
  }
  return null;
}
// Some reattached screens contain plain rows without wrap metadata. Offer
// a *review*, never an automatic join, for a full-width standalone Amber
// URL followed by just a filename fragment. No lookup or network request.
function splitDownload(term,history,row,line,hit,url){
  const fragment=/^ *([A-Za-z0-9_~.%+-]+)$/;
  if(url){
    if(line.length!==term.cols||!url.includes('/download?')||row+1>=history+term.rows)return;
  }else if(!row||!fragment.test(line)||line[hit]===' ')return;
  const other=row+(url?1:-1);
  const adjacent=terminalTextRange(term,{absoluteRow:other,col:0},{absoluteRow:other,col:term.cols-1}).text;
  const first=url?line:adjacent,second=url?adjacent:line;
  if(first.length!==term.cols||second.length>=term.cols)return;
  const prefix=first.match(/^[ •>]*((?:https?:\/\/[^/\s]+)?\/download\?[\x21-\x7e]+)$/i)?.[1];
  const suffix=second.match(fragment)?.[1];
  if(!prefix||!suffix)return;
  const href=prefix+suffix;
  try{
    const target=new URL(href,location.origin);
    if(target.origin===location.origin&&target.pathname==='/download'&&target.searchParams.has('name'))return href;
  }catch{}
}
function terminalImage(line,hit){
  const root=owner.projectPath?.();
  if(root){
    const prefix=owner.screenshotPrefix?.(root)??(root==='/'?'':root)+'/.amber/screenshots/';
    const start=line.lastIndexOf(prefix,hit);
    if(start>=0){
      const image=line.slice(start+prefix.length).match(/^screenshot-[a-z0-9-]+\.(?:png|jpe?g|gif|webp)(?!\w)/i);
      if(image&&hit<start+prefix.length+image[0].length)return prefix+image[0];
    }
  }
  const pattern=/\[(?:Image|图片|图像|附件)\s*#?\d+\]|(?:[A-Za-z]:\\(?:[^\r\n<>\"|?*]+?\\)?Amber\\|~?\/Amber\/|\/(?:[^\s"'<>\x00-\x1f]+?\/)Amber\/)[^\r\n<>]*?\.(?:png|jpe?g|gif|webp|avif)(?![\w])/gi;
  for(const match of line.matchAll(pattern)){
    if(hit>=match.index&&hit<match.index+match[0].length)return match[0];
  }
}
// Hover and activation agree on what is under the pointer. Never reuse
// hover results for a click: the cell may have changed in the meantime.
function targetAt(term,col,row){
  if(!owner.active())return;
  const history=term.getScrollbackLength();
  const absoluteRow=history+row-Math.floor(term.getViewportY());
  const explicit=cellLink(term.wasmTerm,absoluteRow,col);
  if(explicit!==null)return {href:explicit};
  const {text,hit,single,start,end}=clickedLine(term,history,absoluteRow,col);
  if(hit<0||hit>=text.length)return;
  const href=textLink(text,hit);
  const review=single&&splitDownload(term,history,absoluteRow,text,hit,href);
  if(review||href)return review?{href:review,review:true}:{href};
  const image=terminalImage(text,hit);
  if(image)return {image};
  let viewport;
  const near=delta=>{
    const n=(delta<0?start:end)+delta;
    if(n<0||n>=history+term.rows)return;
    if(n>=history&&!viewport){term.wasmTerm.update();viewport=term.wasmTerm.getViewport()}
    return terminalTextRange(term,{absoluteRow:n,col:0},{absoluteRow:n,col:term.cols-1},null,null,viewport).text;
  };
  near.cols=term.cols;
  const file=owner.fileAt?.(text,hit,near);
  if(file)return {file};
}
function copyVisible(term){
  if(!owner.copyText)return owner.warn?.('请重新加载网页以使用复制功能');
  const first=term.getScrollbackLength()-Math.floor(term.getViewportY());
  const glyphs=[];
  try{
    const {text}=terminalTextRange(term,{absoluteRow:first,col:0},
      {absoluteRow:first+term.rows-1,col:term.cols-1},null,glyphs);
    return owner.copyText(text,null,{glyphs,cols:term.cols,rows:term.rows,
      canvas:term.renderer.getCanvas()});
  }catch{owner.warn('无法读取屏幕，请重新加载网页后再试')}
}
// Delay only ordinary desktop file activation so the second press of a
// double-click can select a word. A redraw must never open a different path.
let pendingFile;
function cancelFile(){
  clearTimeout(pendingFile);
  pendingFile=undefined;
}
function selectPreview(term){
  if(touchMode||!owner.selectedFile)return;
  const button=document.createElement('button');
  button.id='selectionPreview';button.hidden=true;
  document.body.append(button);
  const hide=()=>{button.hidden=true};
  const read=()=>owner.active()&&term.hasSelection()&&owner.selectedFile(term.selectionManager.getSelection());
  window.addEventListener('mousedown',e=>{
    if(e.target===button){e.preventDefault();return}
    hide();
  },true);
  window.addEventListener('mouseup',e=>{
    if(e.button||e.target===button||!term.hasSelection())return;
    const file=read();
    if(!file)return;
    button.textContent='预览 · '+file.split('/').pop();
    button.title=file;
    button.hidden=false;
    button.style.left=Math.max(4,Math.min(innerWidth-button.offsetWidth-6,e.clientX-12))+'px';
    button.style.top=(e.clientY>54?e.clientY-button.offsetHeight-16:e.clientY+15)+'px';
  });
  button.onclick=()=>{
    hide();
    if(read()===button.title)owner.openFile(button.title);
  };
  term.onSelectionChange(()=>{if(!button.hidden&&read()!==button.title)hide()});
  for(const event of ['wheel','keydown','resize','blur'])window.addEventListener(event,hide,event!=='blur');
}
for(const event of ['pointerdown','wheel','keydown','resize','blur'])window.addEventListener(event,cancelFile,event!=='blur');
window.amberTerminal = {
  isLink(term,col,row){
    const target=targetAt(term,col,row);
    return target?.file||!!owner.openLink&&!!target?.href;
  },
  activateAt(term,col,row,desktop=false){
    const target=targetAt(term,col,row);
    if(!target)return false;
    if(target.href!==undefined){
      if(owner.openLink)owner.openLink(target.href,target.review);
      return true;
    }
    if(target.file){
      if(!desktop)return owner.openFile(target.file);
      const root=owner.projectPath();
      cancelFile();
      pendingFile=setTimeout(()=>{
        pendingFile=undefined;
        if(!document.hidden&&owner.active()&&!term.hasSelection()&&owner.projectPath()===root&&
            targetAt(term,col,row)?.file===target.file)owner.openFile(target.file);
      },260);
      return true;
    }
    return !!target.image&&owner.previewImage?.(target.image);
  },
  tap(point){
    if(owner.active())owner.tools()?.tap(point,owner);
  },
  touchMode,
  desktopViewport:touchMode?null:parent.visualViewport,
  // Frames opened by an older workspace still use an isolated parser.
  engine:owner.engine || WebAssembly.compileStreaming(fetch('ghostty-vt.wasm'+new URL(document.currentScript.src).search)),
  keyInstance:owner.keyInstance,
  pictures:owner.pictures,
  active:owner.active,
  covered:owner.covered,
  wheelSpeed:()=>owner.tools?.()?.wheelSpeed?.()??1,
  touchScroll:()=>owner.tools?.()?.touchScroll?.(),
  afterPreview:()=>owner.focus?.(),
  beforePaint() { return owner.beforePaint?.(); },
  afterPaint:owner.afterPaint,
  cellMetrics:owner.cellMetrics,
  gesture:owner.gesture,
  postMessage(data) { owner.message(JSON.parse(data)); },
  bindDock(movable, bindPress) {
    // A tab left open across a Web upgrade can still own the old header.
    if(!owner.tools()?.settings)return;
    if(!touchMode && owner.tools().desktopButtons){
      // The physical keyboard and mouse are already active on desktop.
      const row=document.getElementById('actions');
      for(const key of owner.tools().desktopButtons(owner)){
        row.insertBefore(key,document.getElementById('back'));
        const run=key.onclick;
        movable(key,()=>{window.dismissKeyPanel();run()});
      }
    }
    const button=document.createElement('button');
    button.type='button';
    button.id='keyActions';
    button.title='常用快捷操作';
    button.textContent='常用';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-haspopup','dialog');
    document.getElementById('tools').append(button);
    button.onmousedown=e=>e.preventDefault();
    button.onclick=()=>{
      window.closeTerminalEditor();
      window.dismissKeyPanel();
      owner.tools()?.settings(owner);
    };
    bindPress(button);
  },
  bindDesktop(term, input, openKeyboard) {
    selectPreview(term);
    owner.copyVisible=()=>copyVisible(term);
    const keys=terminalKeys(term,window.GhosttyWeb.KeyEncoderOption);
    owner.encode=(code,mods)=>keys.encode(code,...mods);
    owner.typeText=text=>{if(owner.active())input(text)};
    owner.bracketed=()=>term.hasBracketedPaste();
    owner.showKeyboard=()=>{if(owner.active()&&term.textarea.readOnly)openKeyboard()};
    owner.focus=()=>{
      if(touchMode||!owner.active()||document.getElementById('dock').hidden)return;
      if(parent.document.querySelector('dialog[open]'))return;
      if(term.textarea.readOnly||document.activeElement!==term.textarea)openKeyboard();
    };
    window.addEventListener('focus',()=>requestAnimationFrame(owner.focus));
    // Ghostty temporarily focuses the grid for mouse selection. Restore
    // the native editor on release, before a fast IME commit can arrive.
    window.addEventListener('mouseup',e=>{
      if(e.button===0&&el.contains(e.target))owner.focus();
    });
    document.addEventListener('mouseup',()=>requestAnimationFrame(owner.focus),true);
    // Floating controls commit on pointerup. Without cancelling the
    // compatibility tap, Android retargets a second click to the *new*
    // draft or shortcut sheet underneath. Cover the tray as well as the strip.
    document.getElementById('dock').addEventListener('touchend',e=>{
      if(e.cancelable)e.preventDefault();
    },{passive:false});
    const el=document.getElementById('term');
    // Take the next committed single key for a virtual modifier. Physical
    // shortcuts and terminal control responses are handled by Ghostty.
    document.addEventListener('keydown',e=>{
      if(!owner.active()||e.isComposing||e.keyCode===229||e.ctrlKey||e.metaKey||e.altKey)return;
      if(owner.tools()?.chord(e.code,owner)){e.preventDefault();e.stopImmediatePropagation()}
    },true);
    el.addEventListener('beforeinput',e=>{
      if(e.isComposing||!e.cancelable||e.inputType!=='insertText'||!owner.active())return;
      if(/^[a-z]$/i.test(e.data||'')&&owner.tools()?.chord('Key'+e.data.toUpperCase(),owner)){
        e.preventDefault();e.stopImmediatePropagation();
      }
    },true);
    document.addEventListener('keydown', owner.shortcut, true);
    document.addEventListener('copy', event => {
      if(!term.hasSelection())return;
      const text = term.getSelection();
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      event.clipboardData.setData('text/plain', text);
    }, true);
    document.addEventListener('paste', event => {
      event.preventDefault();
      event.stopPropagation();
      if(!owner.active()||!event.clipboardData)return;
      if(owner.tools()?.receiveFiles?.(event.clipboardData,owner))return;
      const text = event.clipboardData.getData('text/plain');
      if (!text || !owner.active()) return;
      if (text.length > 256 * 1024 || /[\x00\x1b]/.test(text)) {
        owner.warn('粘贴内容过长或含控制字符，已取消');
        return;
      }
      if (/[\r\n]/.test(text) && !confirm('粘贴内容包含换行，可能执行多条命令。确认粘贴？')) return;
      input(term.hasBracketedPaste() ? '\x1b[200~' + text + '\x1b[201~' : text);
    }, true);
    document.addEventListener('dragover',e=>{
      e.preventDefault();
      e.dataTransfer.dropEffect=e.dataTransfer.types.includes('Files')?'copy':'none';
    });
    document.addEventListener('drop',e=>{
      e.preventDefault();
      if(e.dataTransfer?.files?.length)owner.select?.();
      if(owner.active())owner.tools()?.receiveFiles?.(e.dataTransfer,owner,'drop');
    });
    if(!touchMode)return desktopIME(term,el);
  }
};
