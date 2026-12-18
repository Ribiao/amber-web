// One renderer per attachment. The parent owns the socket, not this frame.
'use strict';
const owner = parent.surfaceFor(window);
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
// Resolve only the clicked cells, never scan output on writes or hover.
// A single code point can occupy two columns. Keep a UTF-16 hit offset.
function terminalImage(term,col,row){
  const grid=term.wasmTerm,offset=Math.floor(term.getViewportY());
  const history=term.getScrollbackLength();
  const wraps=y=>y>=offset&&grid.isRowWrapped?.(y-offset);
  let start=row,end=row;
  while(start>0&&row-start<4&&wraps(start-1))start--;
  while(end<term.rows-1&&end-row<4&&wraps(end))end++;
  const point=(y,x)=>({absoluteRow:history+y-offset,col:x});
  const {text:line,hit}=terminalTextRange(term,point(start,0),point(end,term.cols-1),point(row,col));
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
window.amberTerminal = {
  previewAt(term,col,row){
    if(!owner.active()||!owner.previewImage)return false;
    const ref=terminalImage(term,col,row);
    return !!ref&&owner.previewImage(ref);
  },
  touchMode,
  pictures:owner.pictures,
  active:owner.active,
  wheelSpeed:()=>owner.tools?.()?.wheelSpeed?.()??1,
  afterPreview:()=>owner.focus?.(),
  beforePaint() { owner.beforePaint?.(); },
  gesture:owner.gesture,
  postMessage(data) { owner.message(JSON.parse(data)); },
  bindDock(movable) {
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
    button.id='keySettings';
    button.title='快捷操作';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-haspopup','dialog');
    button.innerHTML='<svg viewBox="0 0 24 24"><path stroke-width="3.2" stroke-linecap="round" d="M5 12h.2M12 12h.2M19 12h.2"/></svg>';
    document.getElementById('actions').append(button);
    movable(button,()=>{
      window.closeTerminalEditor();
      window.dismissKeyPanel();
      owner.tools()?.settings(owner);
    });
  },
  bindDesktop(term, input, openKeyboard) {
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
    document.addEventListener('mouseup',()=>requestAnimationFrame(owner.focus),true);
    // Floating controls commit on pointerup. Without cancelling the
    // compatibility tap, Android retargets a second click to the *new*
    // draft underneath, sometimes blurring the IME or hitting Send.
    if(touchMode)document.getElementById('access').addEventListener('touchend',e=>{
      if(e.cancelable)e.preventDefault();
    },{passive:false});
    let start;
    const el=document.getElementById('term');
    el.addEventListener('touchstart',e=>{
      const t=e.touches[0];
      start=e.touches.length===1?{x:t.clientX,y:t.clientY,time:e.timeStamp}:null;
    },{passive:true,capture:true});
    el.addEventListener('touchmove',e=>{
      const t=e.touches[0];
      if(start&&(e.touches.length!==1||Math.hypot(t.clientX-start.x,t.clientY-start.y)>5))start=null;
    },{passive:true,capture:true});
    el.addEventListener('touchcancel',()=>start=null,true);
    el.addEventListener('touchend',e=>{
      if(start&&owner.active()&&!window.kittyImageAt?.(start)&&document.getElementById('dock').dataset.mouse!=='true'&&e.timeStamp-start.time<330)owner.tools()?.tap(start,owner);
      start=null;
    },{passive:true,capture:true});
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
      e.dataTransfer.dropEffect=owner.active()&&e.dataTransfer.types.includes('Files')?'copy':'none';
    });
    document.addEventListener('drop',e=>{
      e.preventDefault();
      if(owner.active())owner.tools()?.receiveFiles?.(e.dataTransfer,owner,'drop');
    });
    if(!touchMode)return desktopIME(term,el);
  }
};
