'use strict';
// Use the same version for every iframe spawned by this workspace.
const resourceQuery=new URL(document.currentScript.src).search;
const rendererURL='/surface'+resourceQuery;
const get = id => document.getElementById(id);
const composingKey = event => event.isComposing || event.keyCode === 229;
const paths = {
  splitRight:'M3 4h18v16H3zM12 4v16M15 12h3m-1.5-1.5v3',
  splitDown:'M3 4h18v16H3zM3 12h18M10 16h4m-2-2v4',
  pin:'M7 3h10M8 3v7l-3 4v1h14v-1l-3-4V3M12 15v6',
  maximizePane:'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  restorePane:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  extractPane:'M10 4H4v16h16v-6M14 4h6v6m0-6-10 10',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5m0-9v.5',
  mouse:'M5 9a7 7 0 0 1 14 0v6a7 7 0 0 1-14 0V9M12 6v4',
  palette:'M12 3a9 9 0 1 0 0 18c1.6 0 2.2-1.2 1.5-2.4-1-1.7.1-3.6 2.2-3.6H17c3 0 4-2 4-4 0-4.5-4-8-9-8ZM7 13h.25M8.5 9h.25M13 7h.25M17 10h.25',
  keyboard:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2z M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15.5h8',
  phone:'M7 3h10q1 0 1 1v16q0 1-1 1H7q-1 0-1-1V4q0-1 1-1z M11 18h2 M2.5 8v8m19 0V8',
  sun:'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  moon:'M20.8 14a9 9 0 0 1-11-11 9.1 9.1 0 1 0 11 11Z',
  type:'M4 19 10 4l6 15M6 14h8M17 11q5-2 5 2v6m0-5c-8-1-6 8 0 4',
  undo:'M4 10h10a6 6 0 0 1 0 12H9M9 5l-5 5 5 5',
  redo:'M20 10H10a6 6 0 0 0 0 12h5m0-17 5 5-5 5',
  reset:'M4 10a8.3 8.3 0 1 1 1 7M4 4v6h6',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  drive:'M3 14l3-9h12l3 9M3 14h18v6H3zM16 17h.2M7 17h3',
  house:'m3 11 9-8 9 8v10h-6v-7H9v7H3z',
  up:'M12 20V4m-7 7 7-7 7 7',forward:'M4 12h16m-7-7 7 7-7 7',
  eye:'M2 12c5-9 15-9 20 0-5 9-15 9-20 0m7 0a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  folderPlus:'M2 6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM12 10v7m-3.5-3.5h7',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  upload:'M12 16V3M6.5 8.5 12 3l5.5 5.5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  copy:'M8 8h12v13H8zM16 5V3H4v13h1',
  file:'M6 2h8l5 5v15H5V2zM14 2v6h5M9 13h6M9 17h4',
  package:'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 5l9 5',
  image:'M3 4h18v16H3zM3 17l5-5 4 4 3-3 6 6M16 8h.5',
  check:'M4 12l5 5L20 6',
  sort:'M6 21V3m-4 4 4-4 4 4m8-4v18m-4-4 4 4 4-4',left:'m14 6-6 6 6 6',
  chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
  send:'M21 4v10H3m6-6-6 6 6 6',
  clip:'M20 11 11 20a6 6 0 0 1-8-8L13 2a4 4 0 1 1 6 6L9 18a2 2 0 0 1-3-3L16 5',
  pad:'M12 2v20m-3-17 3-3 3 3m-6 14 3 3 3-3M2 12h20M5 9l-3 3 3 3m14-6 3 3-3 3',
  edit:'M4 5h4M4 19h4M6 5v14M10 7h10v10H10',
  rename:'M4 16 16.5 3.5a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1zM15 5l4 4M14 20h7',
  move:'M3 17V6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v1M3 17a2 2 0 0 0 2 2h5M12 16h9m-4-4 4 4-4 4',
  stop:'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM9 9h6v6H9z',
  reply:'M4 6h16M10 12h10M10 18h10M4 12v6',
  folder:'M2 6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z',
  monitor:'M3 4h18v13H3z M8 21h8m-4-4v4',
  shell:'M4 5l7 7-7 7m9 0h7',
  agent:'M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7z',
  gear:'M10 2h4l.5 2.3 1.4.6 2-1.3 2.5 2.5-1.3 2 .6 1.4L22 10v4l-2.3.5-.6 1.4 1.3 2-2.5 2.5-2-1.3-1.4.6L14 22h-4l-.5-2.3-1.4-.6-2 1.3-2.5-2.5 1.3-2-.6-1.4L2 14v-4l2.3-.5.6-1.4-1.3-2 2.5-2.5 2 1.3 1.4-.6Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  menu:'M3 5h18M3 12h18M3 19h13',
  panel:'M3 4h18v16H3z M9 4v16',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  plus:'M5 12h14M12 5v14',minus:'M5 12h14',close:'M6 6l12 12M18 6 6 18',
  more:'M5 12h.6m6 0h.6m6 0h.6',down:'M6 9l6 6 6-6',right:'M9 6l6 6-6 6',
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  bell:'M6 10a6 6 0 0 1 12 0c0 6 3 7 3 7H3s3-1 3-7ZM10 20q2 2 4 0',
  refresh:'M20 10a8 8 0 1 0-2 8M20 4v6h-6'
};
function icon(name) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  // Paths are local constants. Terminal metadata is always plain text.
  svg.innerHTML='<path fill="none" stroke="currentColor" stroke-width="'+(name==='more'?3.4:1.8)+'" stroke-linecap="round" stroke-linejoin="round" d="'+paths[name]+'"/>';
  return svg;
}
for(const el of document.querySelectorAll('[data-icon]')) {
  el.prepend(icon(el.dataset.icon));
  if(el.title) el.setAttribute('aria-label',el.title);
}
function node(tag,text='',cls=''){
  const el=document.createElement(tag);
  el.textContent=text;el.className=cls;
  return el;
}
function btn(title,click,symbol) {
  const el=node('button');
  el.type='button';el.title=title;el.setAttribute('aria-label',title);
  if(symbol) el.append(icon(symbol));
  el.onclick=click;
  return el;
}
function set(id,value){get(id).textContent=value}
function read(name,fallback) {
  try {return JSON.parse(localStorage.getItem('amber.'+name)) ?? fallback} catch {return fallback}
}
function save(name,value){try{localStorage.setItem('amber.'+name,JSON.stringify(value))}catch{}}
// Drop credentials stored by releases before direct NetBird access.
if(location.hash)history.replaceState(null,'','/');
try{localStorage.removeItem('amber.access')}catch{}
// Android can pause a WebView while the document still reports visible.
// Both sources must agree before waking the active view. The host writes
// data-amber-active before dispatching amber:active. Read it only on transitions.
const pageActivity=new EventTarget();
function pageHidden(){
  return document.hidden||document.documentElement.dataset.amberActive==='false';
}
pageActivity.hidden=pageHidden();
function syncActivity(){
  const hidden=pageHidden();
  if(hidden===pageActivity.hidden)return;
  pageActivity.hidden=hidden;
  pageActivity.dispatchEvent(new Event('change'));
}
document.addEventListener('visibilitychange',syncActivity);
window.addEventListener('amber:active',syncActivity);
// Trackpad pinch zoom pans a smaller visual viewport inside a desktop
// window. Keep the split view, terminal and controls in that same rectangle.
let zoomWidth=0;
// Some WebViews accept dvh but resolve it to zero. Never use a transient
// zero measurement to resize a live terminal. The native host takes over
// after it binds this page, and Ghostty observes the resulting stage size.
function bindViewport(){
  const root=document.documentElement,viewport=window.visualViewport;
  let frame=0,previous=0,overlayHeight=0;
  function measure(){
    frame=0;
    if(pageActivity.hidden||root.hasAttribute('data-amber-active'))return;
    const zoomed=!touchMode&&viewport?.scale>1&&viewport.width>0&&viewport.height>0;
    const visible=viewport&&(zoomed||viewport.scale===1)&&viewport.height>0?viewport.height:window.innerHeight;
    if(zoomed||zoomWidth){
      const width=zoomed?viewport.width:0,wasDrawer=useDrawer();
      if(zoomed){
        root.style.setProperty('--view-left',viewport.offsetLeft+'px');
        root.style.setProperty('--view-top',viewport.offsetTop+'px');
      }
      if(width!==zoomWidth){
        zoomWidth=width;
        root.classList.toggle('zoomed',zoomed);
        get('pinchHint').hidden=!zoomed;
        if(zoomed)set('pinchScale',Math.round(viewport.scale*100)+'%');
        if(zoomed)root.style.setProperty('--view-width',width+'px');
        else for(const axis of ['width','left','top'])root.style.removeProperty('--view-'+axis);
        if(wasDrawer!==useDrawer())placeNavigation();
        else measureSidebar();
      }
    }
    // A search or custom reply can summon the phone IME. Fit the open
    // panel to it, keeping the terminal behind it at its layout height.
    const overlay=document.querySelector('#preferences[open],#files[open],#folderPicker[open]');
    const height=overlay&&!zoomed?Math.max(visible,window.innerHeight):visible;
    if(visible>0&&visible!==overlayHeight){
      overlayHeight=visible;
      root.style.setProperty('--overlay-height',visible+'px');
      root.classList.toggle('shortOverlay',visible<440&&height-visible>80);
      if(overlay?.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select'))
        document.activeElement.scrollIntoView({block:'nearest'});
    }
    if(height>0&&height!==previous){
      previous=height;
      root.style.setProperty('--web-height',height+'px');
    }
  }
  function schedule(){
    if(!frame&&!pageActivity.hidden&&!root.hasAttribute('data-amber-active'))frame=requestAnimationFrame(measure);
  }
  measure();
  viewport?.addEventListener('resize',schedule);
  if(!touchMode)viewport?.addEventListener('scroll',schedule);
  window.addEventListener('resize',schedule);
  window.addEventListener('pageshow',schedule);
  pageActivity.addEventListener('change',schedule);
  document.addEventListener('close',schedule,true);
}
set('machine',location.hostname);
// Keep the input model stable for the lifetime of a page, including
// rotations and a software keyboard changing the available viewport.
const touchMode=matchMedia('(pointer:coarse)').matches;
document.body.classList.toggle('touch',touchMode);
const compact=matchMedia('(max-width:760px)');
const defaultFont=touchMode?10:14;
const fontKey=touchMode?'touchFont':'font';
let layout=read('layout',{groups:[],prefs:{},fold:[],open:[],hide:false});
// Old saved splitter positions were fractions of the viewport in dvh.
if(typeof layout.agentHeight==='string'&&/^\d+dvh$/.test(layout.agentHeight))
  layout.agentHeight=layout.agentHeight.replace('dvh','%');
const fontSize=()=>layout[fontKey]??defaultFont;
let revision=0,dragKey=null,dragKind='',selection=0,filterComposing=false;
const warm=new Map();
const mounted=new Map();
const panes=terminalPanes.forest(layout);
// An HC first paint contains cells, not Kitty image data. Keep small direct
// transfers in this page only. A fresh renderer may use them on an explicit
// placement, never by guessing which thumbnail belongs at an old position.
const pictureStore=new Map();
function pictureCache(k){
  const key=n=>k+':'+n;
  return {
    preview:bitmap=>window.amberImages?.fromTerminal(k,bitmap),
    get:n=>pictureStore.get(key(n))?.payload,
    virtual:()=>[...pictureStore.values()].filter(e=>e.k===k && e.virtual).map(e=>e.n),
    forget(n){pictureStore.delete(key(n))},
    reset(){
      for(const [id,entry] of pictureStore)if(entry.k===k)pictureStore.delete(id);
    },
    put(n,payload,virtual){
      pictureStore.delete(key(n));
      if(payload.length>131072||!find(k))return;
      if(pictureStore.size>=24)pictureStore.delete(pictureStore.keys().next().value);
      pictureStore.set(key(n),{k,n,payload,virtual});
    }
  };
}
let pendingRefresh=false;
let restore='';
try{
  // A history entry identifies its own view, even when the browser had to
  // discard the document. A new window may inherit sessionStorage but must
  // never resize a terminal simply because somebody opened a link.
  const navigation=performance.getEntriesByType('navigation')[0]?.type;
  if(navigation==='back_forward')restore=history.state?.amberView||'';
  else if(navigation==='reload'||document.wasDiscarded)
    restore=history.state?.amberView??sessionStorage.getItem('amber.current');
}catch{}
function remember(k){
  const key=k||'';
  try{sessionStorage.setItem('amber.current',key)}catch{}
  try{
    if(history.state?.amberView!==key)history.replaceState({...history.state,amberView:key},'');
  }catch{}
}
let rows=[],current=null,active=null,loaded=false,events,refreshing,refreshAgain=false;
let refreshTimer,eventTimer,noticeTimer,eventDelay=600,refreshRetries=0,leaving=false;
let resumeChecks=false,chatWatchSupport=false,surfacePreload=false,hiddenSince=pageActivity.hidden?Date.now():0;
const cellMetrics=(()=>{
  let map={};
  try{map=JSON.parse(sessionStorage.getItem('amber.cellMetrics')||'{}')||{}}catch{}
  const key=size=>(touchMode?'t':'d')+':'+size;
  return {
    get:size=>{const m=map[key(size)];return m&&m.cw>0&&m.ch>0?m:null},
    set(size,cw,ch){
      if(!(size>=10&&size<=18&&cw>1&&ch>1))return;
      const k=key(size),prev=map[k];
      if(prev&&prev.cw===cw&&prev.ch===ch)return;
      map[k]={cw,ch};
      try{sessionStorage.setItem('amber.cellMetrics',JSON.stringify(map))}catch{}
    }
  };
})();
const localHost=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
// An OS offline report is only a reason to defer automatic retries after
// failure. It must never close a working LAN connection or block a user.
let offline=!localHost&&navigator.onLine===false;
const persist=()=>save('layout',layout);
const id=t=>t.Address+'#'+t.Created;
const find=k=>rows.find(t=>id(t)===k);
const pref=t=>layout.prefs[id(t)]||{};
const group=t=>spaces.group(t);
const title=t=>pref(t).name||t.Title||t.Program||t.Address;
const label=t=>title(t)===t.Program?t.Program:title(t)+' · '+t.Program;
const state=s=>({working:'运行中',running:'运行中',live:'在线',blocked:'待处理',waiting:'等待输入',done:'完成',error:'出错',idle:'空闲',finished:'已结束'})[s]||s;
const spaces=workspaceCatalog(layout);
const deck=createPaneDeck(get('stage'));
const conversation=createConversation();
const groups=()=>[...new Set(['默认',...spaces.names(),...rows.map(group)])];
function warn(msg) {
  set('toast',msg);get('toast').hidden=false;
  clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>get('toast').hidden=true,3600);
}
function status(text,cls=''){
  set('status',text);get('light').className=cls;
  set('homeSignal',cls==='ok'?'已同步':text);get('homeSignal').className='badge '+cls;
}
function showCompression(){
  get('compression').hidden=!active?.output?.active();
}
// Touch layouts deliberately have no footer beneath the terminal grid.
if(touchMode)get('preferencesBtn').before(get('compression'));
get('compression').onclick=()=>{
  if(!active?.output?.active())return;
  closeDrawer();
  warn(active.output.summary());
  focus();
};
function notice(slot,text,actions=false){
  const box=slot.notice;
  box.hidden=!text;box.replaceChildren();
  if(!text)return;
  box.append(node('span',text));
  if(!actions)return;
  const key=slot.key;
  const retry=btn('重新连接',()=>{
    if(mounted.get(key)!==slot)return;
    const t=find(key);
    if(t)attachPane(slot);else queueRefresh();
  },'refresh');
  retry.append('重试');
  const back=btn('返回工作区',home);
  back.append('工作区');
  box.append(retry,back);
}
function focus(){if(!conversation.opened()&&!pageActivity.hidden&&active?.active()&&!document.querySelector('dialog[open]')&&get('compose').hidden)active.focus?.()}
// Wide desktop windows have a persistent split view. The same navigation
// tree becomes a modal drawer only on touch devices and compact screens.
const drawer=get('drawer'),navigation=get('navigation');
const divider=get('sidebarResize');
const useDrawer=()=>touchMode||compact.matches||!!zoomWidth&&zoomWidth<=760;
const minSidebar=200;
let maxSidebar,sidebarWidth,dragWidth;
function closeDrawer(){if(drawer.open)drawer.close()}
function showNavigation(){
  if(useDrawer()){
    if(!drawer.open)drawer.showModal();
  }else if(layout.hide){
    layout.hide=false;
    persist();placeNavigation();focus();
  }
}
function boundedWidth(value){
  return Math.min(maxSidebar,Math.max(minSidebar,Math.round(value)));
}
function measureSidebar(){
  if(useDrawer()||layout.hide)return;
  const width=zoomWidth||window.innerWidth;
  // Leave at least 480 CSS pixels for the terminal. Window resizes only
  // constrain the visible width, never overwrite the user's saved value.
  maxSidebar=Math.min(520,Math.floor(width*.45),width-480);
  const automatic=Math.min(320,Math.max(228,width*.23));
  const preferred=Number.isFinite(layout.sidebarWidth)?layout.sidebarWidth:automatic;
  sidebarWidth=boundedWidth(preferred);
  navigation.style.setProperty('--sidebar-width',sidebarWidth+'px');
  divider.setAttribute('aria-valuemax',maxSidebar);
  divider.setAttribute('aria-valuenow',sidebarWidth);
}
function commitWidth(value){
  if(value==null)delete layout.sidebarWidth;
  else layout.sidebarWidth=boundedWidth(value);
  measureSidebar();persist();
}
function placeNavigation(){
  cancelResize();
  const overlay=useDrawer(),pinned=!overlay&&!layout.hide;
  document.body.classList.toggle('pinned',pinned);
  navigation.hidden=!overlay&&!pinned;
  if(overlay){
    if(navigation.parentElement!==drawer)drawer.append(navigation);
  }else{
    closeDrawer();
    if(navigation.parentElement===drawer)drawer.before(navigation);
    measureSidebar();
  }
  get('toggle').setAttribute('aria-haspopup',overlay?'dialog':'false');
  const collapse=get('collapse');
  collapse.title=overlay?'关闭侧栏':'收起侧栏';
  collapse.setAttribute('aria-label',collapse.title);
  collapse.replaceChildren(icon(overlay?'close':'panel'));
}

// Drag the guide, not the flex row. In particular, never send a sequence
// of intermediate grid sizes to a full-screen program while dragging.
function cancelResize(){
  if(!dragWidth)return;
  const id=dragWidth.id;
  dragWidth=null;
  if(divider.hasPointerCapture(id))divider.releasePointerCapture(id);
  document.body.classList.remove('resizingSidebar');
  divider.style.removeProperty('transform');
  delete divider.dataset.width;
}
function previewWidth(e){
  if(dragWidth?.id!==e.pointerId)return;
  const next=boundedWidth(sidebarWidth+e.clientX-dragWidth.start);
  if(next===dragWidth.next)return;
  dragWidth.next=next;
  divider.style.transform='translateX('+(next-sidebarWidth)+'px)';
  divider.dataset.width=next+' px';
}
divider.setAttribute('aria-valuemin',minSidebar);
divider.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||dragWidth||useDrawer())return;
  e.preventDefault();
  divider.focus({preventScroll:true});
  divider.setPointerCapture(e.pointerId);
  dragWidth={id:e.pointerId,start:e.clientX};
  document.body.classList.add('resizingSidebar');
  previewWidth(e);
};
divider.onpointermove=previewWidth;
divider.onpointerup=e=>{
  if(dragWidth?.id!==e.pointerId)return;
  previewWidth(e);
  const next=dragWidth.next;
  cancelResize();
  if(next!==sidebarWidth)commitWidth(next);
  focus();
};
divider.onpointercancel=divider.onlostpointercapture=e=>{
  if(dragWidth?.id===e.pointerId)cancelResize();
};
divider.ondblclick=()=>{commitWidth(null);focus()};
divider.onkeydown=e=>{
  if(e.key==='Escape'&&dragWidth){e.preventDefault();cancelResize();focus();return}
  if(dragWidth||e.ctrlKey||e.altKey||e.metaKey)return;
  const step=e.shiftKey?32:8;
  const choices={ArrowLeft:sidebarWidth-step,ArrowRight:sidebarWidth+step,Home:minSidebar,End:maxSidebar,Enter:null};
  if(!Object.hasOwn(choices,e.key))return;
  e.preventDefault();commitWidth(choices[e.key]);
};
window.addEventListener('blur',cancelResize);
window.addEventListener('resize',()=>{cancelResize();measureSidebar()});
drawer.onclick=e=>{if(e.target===drawer)closeDrawer()};
drawer.oncancel=e=>{if(filterComposing)e.preventDefault()};
drawer.onclose=focus;
compact.addEventListener('change',placeNavigation);
placeNavigation();
bindViewport();
function search(show){
  get('searchBox').hidden=!show;
  if(show){showNavigation();get('filter').focus();get('filter').select()}
  else{get('filter').value='';selection=0;render();focus()}
}
function shortcut(e) {
  if(document.querySelector('dialog[open]')||composingKey(e))return;
  if((e.metaKey||e.ctrlKey&&e.shiftKey)&&e.code==='KeyK') {
    search(true);
  } else if(e.ctrlKey&&e.shiftKey&&['ArrowLeft','ArrowRight'].includes(e.code)&&visibleTabs().length) {
    const ids=visibleTabs().map(id),n=ids.length, step=e.code==='ArrowLeft'?-1:1;
    openTab(find(ids[(ids.indexOf(current)+step+n)%n]));
  } else return;
  e.preventDefault();e.stopPropagation();
}
document.addEventListener('keydown',shortcut,true);
// Only accept internal layout drags. Never interpret an external drop
// (or text from a terminal) as a request to send input.
function draggable(el,k,kind='row'){
  el.draggable=true;
  el.ondragstart=e=>{
    dragKey=k;dragKind=kind;deck.dragStart();
    e.dataTransfer.effectAllowed='move';
    e.dataTransfer.setData('application/x-amber-tab',k);
  };
  el.ondragend=deck.dragStop;
}
function destination(el,onDrop){
  el.ondragover=e=>{
    if(!dragKey)return;
    e.preventDefault();el.classList.add('over');
  };
  el.ondragleave=()=>el.classList.remove('over');
  el.ondrop=e=>{
    el.classList.remove('over');
    if(!dragKey||!find(dragKey)||e.dataTransfer.getData('application/x-amber-tab')!==dragKey)return;
    e.preventDefault();onDrop(dragKey);deck.dragStop();
    persist();render();revealCurrentTab();focus();
  };
}
// A tab can be hidden without closing its remote HC process. The sidebar
// keeps all processes reachable, including those hidden in the strip.
function workspace(){
  const t=find(current);
  return t?group(t):groups().includes(layout.space)?layout.space:groupOrDefault(rows[0]);
}
function groupOrDefault(t){return t?group(t):'默认'}
function visibleTabs(){
  const name=workspace(),seen=new Set(),tabs=[];
  for(const k of layout.open){
    const t=find(k),tree=panes.root(k);
    if(!t||group(t)!==name||seen.has(tree))continue;
    seen.add(tree);
    const members=panes.members(k);
    const selected=members.includes(current)?current:layout.recent?.find(x=>members.includes(x));
    tabs.push(find(selected)||t);
  }
  return tabs;
}
function revealCurrentTab(){
  get('tabs').querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
async function moveWorkspace(k,name){
  try{
    if(spaces.shared)await spaces.edit({kind:'move',key:k,name});
    if(!find(k))return;
    assignWorkspace(k,name);persist();render();
    if(current===k)revealCurrentTab();
    warn('已移至「'+group(find(k))+'」');
  }catch(error){warn(error.message)}
}
function assignWorkspace(k,name){
  if(find(k)&&panes.members(k).some(other=>paneSpace(other)!==name)&&panes.members(k).length>1){
    const before=panes.members(k);
    panes.detach(k);sharePanes(before);
  }
  if(!spaces.shared)layout.prefs[k]={...layout.prefs[k],group:name};
  if(current===k)layout.space=name;
  if(layout.expanded&&!layout.expanded.includes(name))layout.expanded.push(name);
}
const paneSpace=k=>find(k)&&group(find(k));
let canSharePanes=false,pendingGroups=0,groupWrites=Promise.resolve();
function sharePanes(changed){
  if(!canSharePanes)return;
  const keys=[...new Set(changed)];
  const groups=panes.groups().filter(g=>g.some(k=>keys.includes(k)));
  pendingGroups++;layout.localPanes=true;
  // Serialize edits so an earlier response can never undo a later drop.
  groupWrites=groupWrites.then(()=>api({op:'panes',change:{keys,groups}}))
    .then(()=>{
      revision++;
      if(pendingGroups===1){delete layout.localPanes;persist()}
    })
    .catch(()=>warn('分屏暂时仅保存在此浏览器'))
    .finally(()=>{pendingGroups--});
}
function syncTabs(incoming){
  layout.closed=(layout.closed||[]).filter(find);
  const hidden=new Set(layout.closed);
  const next=[...new Set([...layout.open.filter(find),...rows.map(id)])].filter(k=>!hidden.has(k));
  const before=JSON.stringify(layout.panes);
  const changed=JSON.stringify(next)!==JSON.stringify(layout.open);
  layout.open=next;
  panes.reconcile(paneSpace);
  canSharePanes=Array.isArray(incoming);
  if(canSharePanes&&!pendingGroups&&!layout.localPanes){
    // Never let a remote edit silently resize a working desktop PTY.
    // A narrow screen always projects just its current member.
    if(!loaded||!current||!deck.wide())panes.follow(incoming,paneSpace);
  }
  const regrouped=JSON.stringify(layout.panes)!==before;
  if(changed||regrouped)persist();
  return regrouped;
}
function joinPane(k,target,side,whole=false){
  const t=find(k),owner=find(target);
  if(!t||!owner||!layout.open.includes(target)){warn('原终端已经结束或关闭');return false}
  if(group(t)!==group(owner)){warn('只能合并同一工作区的终端');return false}
  const changed=[...panes.members(k),...panes.members(target)];
  const size=new Set([...panes.members(target),...(whole?panes.members(k):[k])]).size;
  if(size>terminalPanes.max){
    warn('一个标签最多放 4 个终端');return false;
  }
  if(!panes.join(k,target,side,whole,deck.fits)){
    warn('空间不足，请换个分屏方向或扩大窗口');return false;
  }
  deck.unzoom();sharePanes(changed);openTab(t);return true;
}
function extractPane(k){
  const t=find(k),before=panes.members(k);
  if(!t||before.length<2)return;
  panes.detach(k);
  layout.open=layout.open.filter(v=>v!==k);
  layout.open.splice(1+layout.open.findLastIndex(v=>before.includes(v)),0,k);
  deck.unzoom();sharePanes(before);openTab(t);
}
function dotFor(t){
  const dot=node('i','',t.State);dot.title=state(t.State);return dot;
}
function programIcon(t){return icon(t.Agent?'agent':'shell')}
const tabAgents={
  codex:{label:'Codex',image:'/agent-codex.png'},claude:{label:'Claude',image:'/agent-claude.png'},
  kimi:{label:'Kimi',image:'/agent-kimi.png'},gemini:{label:'Gemini',image:'/agent-gemini.png'},
  opencode:{label:'OpenCode',image:'/agent-opencode.png'},aider:{label:'Aider'},
  antigravity:{label:'agy',image:'/agent-antigravity.png'},shell:{label:'Shell'},agent:{label:'Agent'}
};
function compactTabLabel(t,kind){
  // Unknown tools can supply a short identifier, never a title or command.
  const name=[t.Agent,t.Program].find(s=>typeof s==='string'&&/^(?!sk-)[a-z0-9][a-z0-9._+-]{0,63}$/i.test(s));
  const text=(kind==='shell'||kind==='agent')&&name?name.replace(/\.(exe|cmd|bat|js)$/i,''):tabAgents[kind].label;
  const label=node('span',text,'agentName');label.dataset.agent=kind;
  return label;
}
function compactTabIcon(t){
  const source=t.Agent?(typeof t.Agent==='string'?t.Agent:'agent'):typeof t.Program==='string'?t.Program:'';
  const name=source.trim().toLowerCase().replace(/\.(exe|cmd|bat|js)$/i,'').replace(/^(kimi|claude)-code$/,'$1')
    .replace(/^(?:agy|antigravity(?:-cli)?)$/,'antigravity');
  const kind=Object.hasOwn(tabAgents,name)?name:t.Agent?'agent':'shell';
  if(!tabAgents[kind].image)return compactTabLabel(t,kind);
  const img=node('img');img.src=tabAgents[kind].image+resourceQuery;img.alt='';
  img.dataset.agent=kind;img.draggable=false;img.setAttribute('aria-hidden','true');
  img.onerror=()=>{img.onerror=null;img.replaceWith(compactTabLabel(t,kind))};
  return img;
}
function tabRow(t,agent=false) {
  const k=id(t);
  const b=btn(t.Address+' · '+label(t)+' · '+state(t.State)+'\n'+t.Folder,()=>openTab(t));
  const desc=node('span',shortTitle(t,group(t)),'clip');
  b.append(programIcon(t),desc);
  if(agent){
    desc.append(node('span',' · '+group(t),'context'));
    const mins=Math.max(0,Math.floor((Date.now()-t.Created)/60000));
    b.append(node('small',mins<1?'<1m':mins<60?mins+'m':mins<1440?Math.floor(mins/60)+'h':Math.floor(mins/1440)+'d','context'));
  }
  b.append(node('code',t.Address),dotFor(t));
  const wrap=node('div','','row'+(current===k?' active':''));
  const edit=tabMenuButton(t,'edit');
  tabContext(b,t);
  draggable(b,k);wrap.append(b,edit);return wrap;
}
// Only shorten the displayed HC title. Keep aliases, the accessible
// label and the original directory intact for search and management.
function shortTitle(t,space){
  if(pref(t).name)return title(t);
  const full=title(t);
  for(const separator of [' | ',' - ',' — ']){
    const suffix=separator+space;
    if(full.length>suffix.length&&full.endsWith(suffix))return full.slice(0,-suffix.length);
  }
  return full;
}
function homeRow(t,space,shared){
  const name=shortTitle(t,space);
  const row=node('div','','homeRow');
  const open=btn(['连接 '+t.Address,label(t),state(t.State),t.Folder].filter(Boolean).join(' · '),()=>openTab(t));
  open.className='recent';
  const mark=node('span','','programMark'+(t.Agent?' agentMark':''));
  mark.append(programIcon(t));
  const desc=node('span','','recentText');
  const meta=[t.Address];
  if(t.Program&&name!==t.Program)meta.push(t.Program);
  const leaf=t.Folder?hostPath.leaf(t.Folder):'';
  if(!shared&&leaf&&leaf!==space&&leaf!==name)meta.push(leaf);
  desc.append(node('span',name,'clip'),node('small',meta.join('  ·  '),'clip'));
  const badge=node('span',state(t.State),'badge '+t.State);
  open.append(mark,desc,badge);
  const edit=tabMenuButton(t,'homeEdit');
  tabContext(open,t);
  row.append(open,edit);
  return row;
}
function attentionState(items){
  const count=items.filter(t=>['blocked','waiting','error'].includes(t.State)).length;
  return {count,error:items.some(t=>t.State==='error')};
}
function renderHome(){
  const space=workspace();
  set('welcome',loaded?space:'工作区');
  get('welcome').title=space;
  const recent=[...new Set([...(layout.recent||[]),...layout.open,...rows.map(id)])].map(find).filter(t=>t&&group(t)===space);
  const folder=recent[0]?.Folder;
  const shared=folder&&recent.every(t=>t.Folder===folder);
  get('homeCount').hidden=!loaded;
  set('homeCount',recent.length);
  const attention=attentionState(recent);
  get('homeAttention').hidden=!loaded||!attention.count;
  get('homeAttention').className='attention'+(attention.error?' error':'');
  set('homeAttention',attention.count+' 项需关注');
  get('summary').hidden=loaded&&recent.length>0;
  set('summary',loaded?'还没有终端，点「新建终端」开始。':get('status').textContent==='HC 未连接'?'暂时无法读取终端，仍可浏览文件。':'正在读取工作区…');
  get('recents').replaceChildren(...recent.map(t=>homeRow(t,space,shared)));
  const others=new Map(spaces.names().map(name=>[name,0]));
  for(const t of rows)others.set(group(t),(others.get(group(t))||0)+1);
  others.delete(space);
  get('otherSpaces').hidden=!loaded||!others.size;
  get('spaceLinks').replaceChildren(...Array.from(others,([name,count])=>{
    const link=btn('查看工作区 '+name,()=>{
      layout.space=name;persist();render();get('stage').scrollTop=0;
    },'folder');
    const flag=attentionState(rows.filter(t=>group(t)===name));
    const mark=node('span',flag.count+' 项需关注','attention'+(flag.error?' error':''));
    mark.hidden=!flag.count;
    if(flag.count)link.setAttribute('aria-label','查看工作区 '+name+'，'+flag.count+' 项需关注');
    link.append(node('span',name,'clip'),mark,node('small',count+' 个终端'),icon('right'));
    return link;
  }));
  get('create').hidden=!loaded;
  get('shortcuts').hidden=!loaded;
}
function selectSpace(name){
  const t=[...(layout.recent||[]),...layout.open,...rows.map(id)].map(find).find(t=>t&&group(t)===name);
  if(t){openTab(t);return}
  layout.space=name;persist();home();closeDrawer();
}
function renderSpaces(q){
  const spans=[];
  const here=workspace();
  const open=layout.expanded??[here];
  for(const name of groups()){
    const list=rows.filter(t=>group(t)===name&&(!q||[name,t.Address,label(t),t.Folder,t.Agent].join(' ').toLowerCase().includes(q)));
    if(!list.length&&(q||name==='默认'&&groups().length>1&&name!==here))continue;
    const head=node('div','','section'+(here===name?' active':''));
    const expanded=q||open.includes(name);
    const expand=btn(expanded?'折叠终端':'展开终端',()=>{
      layout.expanded=expanded?open.filter(x=>x!==name):[...open,name];persist();render();
    },expanded?'down':'right');
    expand.className='expand';expand.disabled=!list.length;
    expand.setAttribute('aria-expanded',String(!!expanded));
    const b=btn(name,()=>selectSpace(name),'folder');
    b.className='space';b.append(node('span',name,'clip'));
    const busy=list.find(t=>['blocked','waiting','error'].includes(t.State))||list.find(t=>['working','running'].includes(t.State));
    if(busy)b.append(dotFor(busy));
    const actions=node('div','','spaceActions');
    actions.append(btn('在 '+name+' 新建终端',()=>newTab(name),'plus'));
    const settings=btn('设置工作区 '+name,()=>editGroup(name),'gear');
    settings.className='spaceSettings';
    actions.append(settings);
    head.append(expand,b,actions);
    destination(head,k=>{if(paneSpace(k)!==name)moveWorkspace(k,name)});
    spans.push(head);
    if(expanded)spans.push(...list.map(t=>tabRow(t)));
  }
  if(q&&!spans.length)spans.push(node('p','没有匹配的终端'));
  get('spaces').replaceChildren(...spans);
  if(q)highlight();
  const agents=rows.filter(t=>t.Agent);
  if(layout.oldest)agents.sort((a,b)=>a.Created-b.Created);else agents.sort((a,b)=>b.Created-a.Created);
  get('sortAgents').title=layout.oldest?'按创建时间从新到旧':'按创建时间从旧到新';
  get('agents').hidden=!!q||!agents.length;
  get('agents').style.height=layout.foldAgents?'auto':(layout.agentHeight||'');
  get('newSpace').hidden=!!q||!loaded;
  get('importGroups').hidden=!!q||!loaded||!spaces.importable();
  set('agentCount',agents.length);
  get('agentToggle').setAttribute('aria-expanded',String(!layout.foldAgents));
  get('agentList').hidden=!!layout.foldAgents;
  get('agentList').replaceChildren(...agents.map(t=>tabRow(t,true)));
}
// A list response can arrive between pointerdown and click. Commit the
// data immediately (including removals), but keep the pressed controls
// mounted until the browser has dispatched the click.
let pressed=null,redrawPending=false,releaseTimer;
function releasePress(e){
  if(pressed===null||(e?.pointerId!=null&&e.pointerId!==pressed))return;
  clearTimeout(releaseTimer);
  releaseTimer=setTimeout(()=>{
    pressed=null;
    if(redrawPending)render();
  },0);
}
document.addEventListener('pointerdown',e=>{
  if(!e.isPrimary||e.button!==0||!e.target.closest('#recents,#spaceLinks,#tabs,#spaces,#agentList'))return;
  pressed=e.pointerId;
  clearTimeout(releaseTimer);
  releaseTimer=setTimeout(releasePress,5000);
},true);
for(const event of ['pointerup','pointercancel','dragend','blur'])window.addEventListener(event,releasePress);
function redrawList(){
  if(pressed!==null||dragKey)redrawPending=true;
  else render();
}
function render(){
  redrawPending=false;
  const q=get('filter').value.trim().toLowerCase();
  renderSpaces(q);
  const matches=q?get('spaces').querySelectorAll('.row').length:0;
  set('searchCount',q?(matches?matches+' 个结果':'无匹配'):'');
  get('searchCount').hidden=!q;
  const tabs=(!current&&touchMode?[]:visibleTabs()).map(t=>{
    const k=id(t),wrap=node('div','','tab'+(current===k?' active':''));
    const b=terminalTab(t);
    tabContext(wrap,t);
    b.onauxclick=e=>{if(e.button===1){e.preventDefault();closeTab(k,true)}};
    if(!touchMode)draggable(b,k,'tab');
    destination(wrap,src=>{
      if(group(find(src))!==group(t))return;
      if(dragKind==='pane'){extractPane(src);return}
      const source=panes.members(src),dest=panes.members(k);
      const old=layout.open.findIndex(v=>source.includes(v)),to=layout.open.findIndex(v=>dest.includes(v));
      if(old<0||to===old)return;
      layout.open=layout.open.filter(v=>!source.includes(v));
      const at=old<to?layout.open.findLastIndex(v=>dest.includes(v))+1:layout.open.findIndex(v=>dest.includes(v));
      layout.open.splice(at,0,...source);
    });
    wrap.append(b);
    const members=panes.members(k),grouped=members.length>1;
    if(grouped){
      const pos=(members.indexOf(k)+1)+'/'+members.length;
      const choose=btn('切换窗格 '+pos,e=>showTabMenu(t,e.currentTarget,null,'members'));
      choose.className='paneCount';choose.setAttribute('aria-haspopup','dialog');
      choose.append(pos);wrap.append(choose);
    }
    if(current===k)b.setAttribute('aria-current','page');
    return wrap;
  });
  get('tabs').replaceChildren(...tabs);
  get('home').hidden=!!current;document.body.classList.toggle('inTerminal',!!current);
  deck.update();
  window.keyTools?.sync(current);
  window.amberImages?.sync(current);
  const t=find(current),machine=spaces.shared?.machine||'';
  conversation.sync(t);
  set('machine',machine||location.hostname);
  document.title=loaded?(machine||'Amber')+' · '+workspace():'Amber · 工作区';
  set('path',t?.Folder||'');
  get('path').hidden=!t?.Folder;
  get('path').title=t?.Folder?'复制目录 '+t.Folder:'';
  set('state',t?[t.Program,state(t.State)].filter(Boolean).join(' · '):'');
  set('breadcrumb',loaded?workspace():'');
  set('count',loaded?rows.length+' 个终端':'');
  if(tabMenu.open&&!find(menuKey))tabMenu.close();
  if(t)eachView(v=>v.contrast());
  get('create').disabled=!loaded;
  if(!current){set('dims','');renderHome()}
}
async function api(data) {
  let res;
  if(data.op==='list'&&data.includePanes&&window.__amberBootList){
    const boot=window.__amberBootList;window.__amberBootList=null;
    const settled=await boot;
    if(settled.err)throw settled.err;
    res=settled.res;
  }else{
    res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
      keepalive:data.op==='panes',signal:AbortSignal.timeout(15000)});
  }
  if(res.status===401||res.status===403) {
    spaces.clear();loaded=false;rows=[];pictureStore.clear();home();events?.close();events=null;
    if(res.status===401)window.checkAccess?.();
    const error=Error('请检查 NetBird 连接和设备权限');error.status=res.status;throw error;
  }
  if(!res.ok){const error=Error(await res.text());error.status=res.status;throw error}
  if(data.op==='list'){
    resumeChecks=res.headers.get('Amber-Resume')==='1';
    chatWatchSupport=res.headers.get('Amber-Chat-Watch')==='1';
    surfacePreload=res.headers.get('Amber-Surface-Preload')==='1';
    hostUsage.enable(res.headers.get('Amber-Resources')==='1');
    reachedHost();
  }
  return res.json();
}
function applyListSnapshot(snapshot){
  const next=Array.isArray(snapshot)?snapshot:snapshot.tabs;
  const metadataChanged=spaces.receive(snapshot.workspaces,snapshot.workspaceError);
  const changed=metadataChanged||!loaded||JSON.stringify(rows)!==JSON.stringify(next);
  const siblings=current?panes.members(current):[];
  rows=next;
  if(changed)for(const [id,item] of pictureStore)if(!find(item.k))pictureStore.delete(id);
  const regrouped=syncTabs(snapshot.groups);
  loaded=true;
  if(!events)watch();
  for(const k of warm.keys())if(!find(k))evict(k);
  if(current&&!find(current)){
    const survivor=siblings.map(find).find(Boolean);
    if(survivor)openTab(survivor);else home();
    warn('原终端已经结束');
  }
  if(spaces.problem)status('分组读取失败','error');else status('已连接','ok');
  if(changed||regrouped)redrawList();
  if(restore&&pageActivity.hidden)pendingRefresh=true;
  else if(restore){
    const tab=find(restore);restore='';
    if(tab&&!current)openTab(tab);
    else if(!tab)remember(null);
  }
  if(!restore)finishStartup();
}
async function refresh(){
  if(refreshing){refreshAgain=true;return refreshing}
  clearTimeout(refreshTimer);refreshTimer=null;pendingRefresh=false;
  let retryable=true;
  refreshing=(async()=>{
    try{
      const before=revision;
      const snapshot=await api({op:'list',includePanes:true});
      refreshRetries=0;
      if(before!==revision){refreshAgain=true;return}
      if(leaving)return;
      applyListSnapshot(snapshot);
    }catch(e){
      retryable=!e.status||e.status===408||e.status===429||e.status>=500;
      status('HC 未连接','error');warn(e.message);redrawList();
      finishStartup();
      clearTimeout(refreshTimer);refreshTimer=null;
      if(!retryable)pendingRefresh=false;
      if(retryable&&!leaving){
        const delay=Math.min(30000,(events?1000:4000)*2**Math.min(refreshRetries++,5));
        queueRefresh(delay);
      }
    }
  })();
  await refreshing;refreshing=null;
  if(refreshAgain){refreshAgain=false;if(retryable)queueRefresh()}
}
function queueRefresh(delay=450){
  if(pageActivity.hidden||offline){pendingRefresh=true;return}
  if(refreshTimer||leaving)return;
  refreshTimer=setTimeout(()=>{
    refreshTimer=null;
    if(pageActivity.hidden||offline)pendingRefresh=true;else refresh();
  },delay);
}
let reachability;
function reachedHost(){
  // A successful private-network request outweighs an OS offline hint.
  if(offline){offline=false;queueMicrotask(()=>resumeNetwork(true))}
}
async function checkReachability(){
  // The WebView can miss 'online' while frozen. Check this origin once on
  // return without loading a workspace or depending on public Internet.
  if(reachability||leaving||pageActivity.hidden)return;
  const request=reachability=new AbortController();
  const timeout=setTimeout(()=>request.abort(),3000);
  try{
    const res=await fetch('/version.json',{method:'HEAD',cache:'no-store',
      redirect:'error',signal:request.signal});
    if(request.signal.aborted||!offline||leaving||pageActivity.hidden)return;
    if(res.ok)reachedHost();
    else if(res.status===401)window.checkAccess?.();
  }catch{/* Keep retries paused until the next return or network event. */}
  finally{
    clearTimeout(timeout);
    if(reachability===request)reachability=null;
  }
}
function canWatch(){
  return !leaving&&!offline&&loaded&&(!pageActivity.hidden||
    layout.notify&&window.Notification?.permission==='granted');
}
function pauseNetwork(){
  reachability?.abort();reachability=null;
  hostUsage.stop();
  if(refreshTimer){clearTimeout(refreshTimer);refreshTimer=null;pendingRefresh=true}
  if(!canWatch())clearTimeout(eventTimer);
  events?.cancelProbe();
  eachView(v=>v.pauseRecovery());
}
function resumeNetwork(check){
  if(offline||leaving)return;
  if(!events)watch();
  if(pageActivity.hidden)return;
  // Probe only on a real return, never on a periodic idle timer. Online
  // and visibilitychange can arrive together, both paths are idempotent.
  if(check)events?.probe();
  hostUsage.poll();
  if(pendingRefresh){
    pendingRefresh=false;
    if(!loaded)refresh();else queueRefresh();
  }
  eachView(v=>v.resumeRecovery(check));
}
pageActivity.addEventListener('change',()=>{
  if(pageActivity.hidden){
    hiddenSince=Date.now();
    pauseNetwork();
  }else{
    const check=touchMode||Date.now()-hiddenSince>=5000;
    hiddenSince=0;
    if(offline)checkReachability();
    else resumeNetwork(check);
  }
  if(!pageActivity.hidden&&!leaving)deck.update();
  eachView(v=>v.syncActivity());
});
window.addEventListener('offline',()=>{if(!localHost){offline=true;pauseNetwork()}});
window.addEventListener('online',()=>{offline=false;resumeNetwork(true)});

const mobileProbeMs=1800;
// A half-open TCP connection may still look OPEN to the browser. Only a
// round trip proves liveness. Buffered output can arrive after a resume.
function socket(path,stale){
  const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/'+path);
  let timer,pendingProbes=0,wakeUntil=0;
  // Android sometimes delivers the old socket's close after visibilitychange.
  // Only that existing socket gets a fast retry. Its replacement starts cold.
  ws.justResumed=()=>performance.now()<wakeUntil;
  ws.cancelProbe=()=>{clearTimeout(timer);timer=null};
  ws.addEventListener('close',ws.cancelProbe);
  if(path==='events'&&location.protocol==='https:')ws.addEventListener('close',()=>window.checkAccess?.());
  ws.addEventListener('message',e=>{
    if(offline)reachedHost();
    if(e.data!=='"alive"')return;
    e.stopImmediatePropagation();
    // The server answers each probe in order. A late reply to a check
    // cancelled by another pause must not satisfy the current one.
    if(pendingProbes>0)pendingProbes--;
    if(!pendingProbes)ws.cancelProbe();
  });
  ws.probe=()=>{
    if(touchMode&&ws.readyState!==WebSocket.CONNECTING)wakeUntil=performance.now()+mobileProbeMs;
    if(!resumeChecks||timer||pageActivity.hidden||ws.readyState!==WebSocket.OPEN)return;
    ws.send(JSON.stringify({op:'probe'}));
    pendingProbes++;
    timer=setTimeout(()=>{
      timer=null;
      if(pageActivity.hidden||leaving||ws.readyState!==WebSocket.OPEN)return;
      ws.close(4000,'resume timeout');
      stale(ws);
    },touchMode?mobileProbeMs:5000);
  };
  return ws;
}
const notificationLabels={done:'任务完成',blocked:'等待处理',error:'任务出错',finished:'终端已结束'};
function notifyTask(address,kind){
  if(kind==='refresh'||kind==='ready'||!layout.notify||layout.alertTypes?.[kind]===false||
     window.Notification?.permission!=='granted'||(document.hasFocus()&&find(current)?.Address===address))return;
  // Some mobile browsers expose permission but do not offer page notifications.
  try{
    const n=new Notification('Amber · '+address,{body:notificationLabels[kind]||'状态更新',tag:'hc-'+address});
    const t=rows.find(r=>r.Address===address);
    n.onclick=()=>{window.focus();if(t)openTab(find(id(t)));n.close()};
  }catch{ /* An unavailable notification must not interrupt the state stream. */ }
}
// Sample only when the desktop footer has room. Never involve HC, an
// attachment or the list-refresh path in a resource update.
const hostUsage=(()=>{
  const bar=get('hostUsage');
  let timer,deadline,warming=false;
  function capacity(n){
    const [size,unit]=n>=2**40?[2**40,'TiB']:n>=2**30?[2**30,'GiB']:[2**20,'MiB'];
    return (n/size).toFixed(1)+' '+unit;
  }
  function meter(id,label,pct,detail){
    const el=get(id),value=pct==null?'—':pct+'%';
    if(el.firstElementChild.textContent!==value){
      el.firstElementChild.textContent=value;
      el.style.setProperty('--used',pct==null?'0%':value);
    }
    el.title=label+' · '+(detail||value);
  }
  function render(sample){
    meter('hostCPU','整机 CPU 使用率',sample?.cpu);
    function volume(id,label,data){
      meter(id,label,data?.total?Math.round(data.used*100/data.total):null,
        data?.total?'已用 '+capacity(data.used)+' / '+capacity(data.total):'');
    }
    volume('hostMemory','物理内存',sample?.memory);
    volume('hostDisk','系统盘',sample?.disk);
  }
  function stop(){
    clearTimeout(timer);clearTimeout(deadline);warming=false;render(null);
  }
  function visible(){
    return !pageActivity.hidden&&!leaving&&!offline&&events?.readyState===WebSocket.OPEN&&bar.offsetWidth>0;
  }
  function poll(){
    clearTimeout(timer);
    if(!visible()){stop();return}
    if(!events.bufferedAmount)events.send('{"op":"resources"}');
    timer=setTimeout(poll,5000);
  }
  function update(sample){
    if(!visible())return;
    render(sample);
    clearTimeout(deadline);
    deadline=setTimeout(()=>render(null),12000);
    // The first CPU value needs two readings. A disk-only build has no memory sample either.
    if(sample.cpu!=null)warming=false;
    else if(!warming&&sample.memory){
      warming=true;
      clearTimeout(timer);timer=setTimeout(poll,1250);
    }
  }
  // A wider reading or a change between compact and full bars does not
  // need a new sample. Only react to the strip appearing or disappearing.
  let shown=false;
  new ResizeObserver(([entry])=>{
    const next=entry.contentRect.width>0;
    if(next!==shown){shown=next;poll()}
  }).observe(bar);
  return {enable:on=>bar.classList.toggle('enabled',on),poll,update,stop};
})();
let watchedChat=null;
function syncChatWatch(target){
  watchedChat=target||null;
  if(!chatWatchSupport||events?.readyState!==WebSocket.OPEN)return;
  events.send(JSON.stringify(watchedChat?{op:'watch-chat',address:watchedChat.address,created:watchedChat.created}:{op:'watch-chat'}));
}
function watch() {
  if(events||!canWatch())return;
  clearTimeout(eventTimer);
  const ws=events=socket('events',lost=>{
    if(events===lost){events=null;watch()}
  });
  ws.onopen=()=>{if(ws===events){hostUsage.poll();if(watchedChat&&chatWatchSupport)syncChatWatch(watchedChat);window.amberSettings?.connected?.()}};
  ws.onmessage=e=>{
    if(ws!==events)return;
    const msg=JSON.parse(e.data);
    if(msg.resources){hostUsage.update(msg.resources);return}
    const [address,kind]=msg;
    eventDelay=600;
    if(kind==='chat'){if(address)conversation.changed(address,kind);return}
    if(address){notifyTask(address,kind);conversation.changed(address,kind)}
    queueRefresh(kind==='panes'||kind==='workspaces'?40:450);
  };
  ws.onclose=()=>{
    if(events!==ws||leaving||!loaded)return;
    hostUsage.stop();
    events=null;
    if(ws.justResumed()&&!pageActivity.hidden&&canWatch()){watch();return}
    status('正在恢复状态同步','blocked');
    if(!canWatch())return;
    eventTimer=setTimeout(watch,eventDelay);eventDelay=Math.min(20000,eventDelay*2);
  };
}

// Limit both the number of idle HC attachments and their estimated size.
// The heap, two canvas buffers and Kitty images vary with the session. Add
// headroom for the decoder, the bounded HC backlog and frame overhead.
function trimWarm(){
  const MiB=1024*1024;
  const memory=navigator.deviceMemory||(navigator.hardwareConcurrency<=2?2:touchMode?4:8);
  const small=memory<=2;
  const slots=Math.max(0,(small?2:touchMode||memory<=4?4:6)-Math.max(1,mounted.size));
  let budget=(small?36:touchMode?64:memory<=4?96:144)*MiB;
  let retained=0;
  // Newest first. An oversized canvas shouldn't evict every smaller tab.
  for(const [key,view] of [...warm].reverse()){
    const estimate=(view.frame.contentWindow?.terminalBytes?.()??16*MiB)+4*MiB;
    if(retained>=slots||estimate>budget){evict(key);continue}
    retained++;budget-=estimate;
  }
}
function evict(k){
  const view=warm.get(k);
  if(!view)return;
  warm.delete(k);view.dispose();view.slot.el.remove();
}
function releaseViews(){
  for(const k of warm.keys())evict(k);
  for(const slot of mounted.values()){
    slot.view?.dispose();slot.el.remove();
  }
  active=null;mounted.clear();showCompression();
}
function eachView(fn){
  for(const slot of mounted.values())if(slot.view)fn(slot.view);
}
// Diff by generation, never by position. A focus change within an existing
// split needs no new iframe, socket, PTY resize or history replay.
function syncVisible(leaves,decorate){
  const previous=active;
  if(previous&&previous.slot.key!==current){
    window.amberReview?.close();
    previous.frame.contentWindow?.setPaneFocus?.(false);
    previous.frame.contentWindow?.closeTerminalEditor?.();
    previous.frame.contentWindow?.setDraftState?.(false,false);
  }
  for(const [k,slot] of mounted){
    if(leaves.has(k))continue;
    mounted.delete(k);slot.notice.id='';
    const v=slot.view;
    if(v?.connected()&&layout.open.includes(k)&&find(k)&&loaded&&!leaving){
      v.pause();warm.set(k,v);
    }else{v?.dispose();slot.el.remove()}
  }
  const wake=[];
  for(const [k,box] of leaves){
    let slot=mounted.get(k);
    if(!slot){
      const cached=warm.get(k);
      if(cached&&!cached.connected())evict(k);
      slot=warm.get(k)?.slot||deck.create(k);
      warm.delete(k);mounted.set(k,slot);wake.push(slot);
    }
    decorate(slot,box);
  }
  if(warm.size)trimWarm();
  active=mounted.get(current)?.view||null;
  // Establish the selected pane first on a cold multi-terminal restore.
  wake.sort((a,b)=>Number(b.key===current)-Number(a.key===current));
  for(const slot of wake){
    if(slot.view)slot.view.show();
    else attachPane(slot);
  }
  if(active!==previous){
    if(active)active.promote();
    else set('dims','');
    showCompression();
  }
}
function home(){
  window.amberReview?.close();
  if(!loaded)releaseViews();
  current=null;remember(null);render();
}
function closeTab(k,whole=false){
  const groupKeys=panes.members(k);
  const remove=whole?groupKeys:[k];
  const index=visibleTabs().findIndex(t=>groupKeys.includes(id(t)));
  const sibling=groupKeys.find(key=>!remove.includes(key)&&find(key));
  layout.closed=[...new Set([...(layout.closed||[]),...remove])];
  layout.open=layout.open.filter(x=>!remove.includes(x));
  for(const key of remove){evict(key);panes.detach(key)}
  persist();
  if(remove.includes(current)){
    const tabs=visibleTabs();
    const next=find(sibling)||tabs[Math.min(index,tabs.length-1)];
    if(next)openTab(next);else home();
  }else render();
}
window.surfaceFor=source=>{
  for(const {view} of mounted.values())if(view?.frame.contentWindow===source)return view;
  throw Error('stale surface');
};
function openTab(t){
  if(!loaded)return;
  t=t&&find(id(t));
  if(!t){warn('原终端已经结束');return}
  const k=id(t);
  if(!current)get('stage').scrollTop=0;
  closeDrawer();
  const retry=k===current&&mounted.has(k)&&!active?.active()&&!active?.connecting();
  current=k;layout.space=group(t);remember(k);
  layout.recent=[k,...(layout.recent||[]).filter(x=>x!==k)].slice(0,12);
  get('filter').value='';selection=0;
  if(!layout.open.includes(k))layout.open.push(k);
  layout.closed=(layout.closed||[]).filter(x=>x!==k);
  get('searchBox').hidden=true;persist();render();
  if(retry&&mounted.has(k))attachPane(mounted.get(k));
  revealCurrentTab();focus();
}
function attachPane(slot,retries=0){
  const k=slot.key,t=find(k);
  if(!t||mounted.get(k)!==slot||leaving)return;
  // Preserve only this terminal's frozen pixels during a reconnect.
  let lastScreen=slot.view?.dispose(true);
  notice(slot,lastScreen?'':'正在接入 '+t.Address+'…');
  if(k===current&&!lastScreen)set('dims','');
  // Start loading the VT, worker script and optional decoder in parallel with the iframe.
  const engine=window.amberVt?.();
  const keyInstance=window.amberKeyInstance?.();
  if(surfacePreload)window.amberPrefetchWorker?.();
  const output=window.amberStream?.open();
  const frame=node('iframe');frame.title='终端 '+t.Address;
  let ws,ready=false,surfaceReady=false,dimensions,initial,expires,credit=0,creditTimer,framed=false;
  let reconnect,interrupted=false,parkedAt=0;
  let screenTimer,received=false,painted=false;
  function releaseScreen(){
    if(!lastScreen)return;
    clearTimeout(screenTimer);
    lastScreen.remove();lastScreen=null;
  }
  // A slow or empty attachment must not keep two renderers indefinitely.
  if(lastScreen)screenTimer=setTimeout(()=>{
    releaseScreen();
    if(visible()&&!ready)notice(slot,'正在恢复 '+t.Address+' · 输入已暂停',true);
  },touchMode?1600:400);
  const encode=new TextEncoder();
  const batches=window.createTerminalBatcher({
    mobile:touchMode,
    visible:()=>surfaceReady&&visible()&&view.connected()&&!pageActivity.hidden,
    foreground:()=>view===active,
    decode:p=>framed?output.decode(p):p,
    receive:(bytes,echo,firstReply)=>{
      return frame.contentWindow.receive(bytes,echo,firstReply);
    },
    invalid:invalidOutput
  });
  let connecting=true;
  function visible(){return mounted.get(k)===slot&&slot.view===view}
  function failed(reason){
    if(!visible())return;
    slot.view=null;view.dispose();
    if(active===view){active=null;showCompression();set('dims','')}
    notice(slot,reason,true);
  }
  function retryNow(){
    clearTimeout(reconnect);
    if(!interrupted||!visible()||pageActivity.hidden||offline||leaving||!find(k))return;
    interrupted=false;
    attachPane(slot,retries+1);
  }
  function lost(code){
    if(interrupted)return;
    releaseScreen();
    batches.clear();output?.close();
    if(warm.get(k)===view){evict(k);queueRefresh();return}
    if(!visible())return;
    connecting=false;ready=false;clearTimeout(pending);queueRefresh();
    showCompression();
    if(code===4004||code===4001||code===1008){
      failed(code===4004?'HC 未能接入 '+t.Address:code===4001?'终端已结束':'终端请求被拒绝');return;
    }
    interrupted=true;
    // Leave the background snapshot clean until the foreground can retry.
    if(touchMode&&pageActivity.hidden)return;
    if(!pageActivity.hidden&&!offline&&ws?.justResumed()){
      retryNow();
      return;
    }
    notice(slot,'正在恢复 '+t.Address+' · 输入已暂停',true);
    if(pageActivity.hidden||offline)return;
    // Back off only while visible. A long outage must not exhaust a
    // fixed retry count and strand the terminal after connectivity returns.
    reconnect=setTimeout(retryNow,Math.min(30000,450*2**Math.min(retries,7)));
  }
  const pending=setTimeout(()=>{
    if(ready||!visible())return;
    if(!ws&&!pageActivity.hidden){failed('终端界面加载超时');return}
    ws?.close();lost();
  },15000);
  const send=message=>ws.send(JSON.stringify(message));
  const view=slot.view={
    slot,frame,warn,touchMode,
    shortcut(e){if(visible()){deck.escape(e);if(active===view)shortcut(e)}},
    select(){if(visible()&&current!==k)openTab(find(k))},
    foreground:()=>active===view,covered:conversation.opened,inputSerial:0,pictures:pictureCache(k),output,engine,keyInstance,
    tools:()=>window.keyTools,
    previewImage:ref=>window.amberImages?.open(k,ref),
    copyText:(text,_hit,grid)=>{if(active===view&&visible())openTerminalCopy(text,grid)},
    openLink:(href,review)=>{if(view.active())openTerminalLink(href,review)},
    fileAt:(text,hit,near)=>window.amberReview?.match(fileContext(k).path,text,hit,near),
    selectedFile:text=>window.amberReview?.selection(fileContext(k).path,text),
    openFile:path=>view.active()&&window.amberReview?.open(fileContext(k).path,path),
    projectPath:()=>fileContext(k).path,
    screenshotPrefix:root=>hostPath.join(root,projectFiles.screenshots+'/'),
    contrast(){
      frame.contentWindow?.setCodexContrast?.(layout.codexContrast!==false && find(k)?.Agent==='codex');
    },
    connecting:()=>connecting,
    connected:()=>ready&&ws.readyState===WebSocket.OPEN,
    active:()=>surfaceReady&&current===k&&active===view&&visible()&&view.connected(),
    promote(){
      frame.contentWindow?.setPaneFocus?.(true);
      if(dimensions)set('dims',dimensions.cols+' × '+dimensions.rows);
      if(!pageActivity.hidden)batches.resume();
    },
    beforePaint(){batches.beforePaint();return !batches.deferPaint()},
    afterPaint(ms){
      batches.afterPaint(ms);
      if(received&&!painted){painted=true;releaseScreen()}
    },
    cellMetrics:(cw,ch,font)=>cellMetrics.set(font??fontSize(),cw,ch),
    gesture:batches.gesture,
    syncActivity(){
      const term=frame.contentWindow;
      if(pageActivity.hidden){
        batches.pause();
        term?.suspendTerminal?.();
      }else{
        if(interrupted&&offline)notice(slot,'等待网络恢复 · 输入已暂停',true);
        term?.resumeTerminal?.(true);
        batches.resume();
      }
    },
    pauseRecovery(){
      clearTimeout(reconnect);
      ws?.cancelProbe();
    },
    resumeRecovery(check){
      if(interrupted)retryNow();
      else if(check&&visible()&&ready)ws.probe();
    },
    pause(){
      releaseScreen();
      parkedAt=Date.now();
      view.pauseRecovery();
      const term=frame.contentWindow;
      (term.suspendTerminal??term.closeTerminalEditor)?.();
      slot.el.hidden=frame.hidden=true;
      batches.pause();
      expires=setTimeout(()=>{if(warm.get(k)===view)evict(k)},90000);
    },
    show(){
      clearTimeout(expires);
      slot.el.hidden=frame.hidden=false;
      frame.contentWindow.setTerminalFontSize?.(fontSize());
      view.contrast();
      if(!pageActivity.hidden){
        frame.contentWindow.resumeTerminal?.(true);
        view.resumeRecovery(touchMode||Date.now()-parkedAt>=5000);
        batches.resume();
      }
    },
    dispose(keepScreen=false){
      releaseScreen();
      view.pauseRecovery();
      ready=false;clearTimeout(expires);
      frame.contentWindow?.stopTerminalWorker?.();
      clearTimeout(pending);clearTimeout(creditTimer);batches.clear();
      output?.close();ws?.close();
      if(keepScreen&&painted&&frame.contentWindow?.terminalBytes?.()<=48*1024*1024){
        frame.contentWindow.suspendTerminal?.();
        frame.inert=true;frame.classList.add('lastScreen');
        return frame;
      }
      frame.remove();
    },
    message(m){
      if(m.op==='workerError'){
        if(warm.get(k)===view){evict(k);return}
        if(visible())failed('此终端的画面处理已停止，输入已暂停。其他终端仍可使用。');
        return;
      }
      if(interrupted||!view.connected()&&!visible())return;
      if(m.op==='credit'&&view.connected()){
        received=true;retries=0;
        credit+=m.count;
        if(credit>=64*1024)flushCredit();
        else if(!creditTimer)creditTimer=setTimeout(flushCredit,4);
        return;
      }
      if(!visible())return;
      if(m.op==='error'){failed('Ghostty 加载失败');return}
      if(m.op==='size'){
        dimensions={op:'size',cols:m.cols,rows:m.rows};
        const firstReady=!surfaceReady;
        surfaceReady=true;
        if(active===view)set('dims',m.cols+' × '+m.rows);
        if(!ws)connect();
        else if(view.connected()){
          if(!initial||dimensions.cols!==initial.cols||dimensions.rows!==initial.rows){
            initial=dimensions;
            send(dimensions);
          }
          if(firstReady){
            view.contrast();frame.contentWindow.enableInput();
            if(pageActivity.hidden)view.syncActivity();
            else{batches.resume();if(active===view)focus()}
          }
        }
        return;
      }
      if(!view.connected()||pageActivity.hidden)return;
      // A visible PTY may request a device reply without keyboard focus.
      if(m.op==='automatic'){send({op:'automatic',text:m.text});return}
      if(active!==view||current!==k)return;
      if(m.op==='draft'){view.tools()?.showDraft();return}
      if(m.op==='input'){
        releaseScreen();
        if(ws.bufferedAmount>1048576){ws.close();warn('输入积压，已停止发送，请检查终端');return}
        view.inputSerial++;
        const bytes=encode.encode(m.text);
        batches.expectEcho(bytes.length);
        ws.send(bytes);
        if(/[\r\n\x03\x04]/.test(m.text))queueRefresh();
      }

    }
  };
  // HC credit follows actual renderer consumption. Hidden tabs accumulate
  // only the bounded HC window, and never replay input on a fresh socket.
  function flushCredit(){
    clearTimeout(creditTimer);creditTimer=0;
    if(credit&&view.connected())send({op:'credit',count:credit});
    credit=0;
  }
  function invalidOutput(){
    ready=false;batches.clear();
    if(output){
      window.amberStream.disable();output.close();
      if(active===view){showCompression();warn('压缩数据异常，正在切回普通传输')}
    }
    ws.close(4003,'invalid terminal output');
  }
  function connect(){
    ws=socket('attach',()=>{lost();retryNow()});ws.binaryType='arraybuffer';
    ws.onopen=()=>{
      if(!visible()||interrupted)return;
      initial=dimensions;
      send({address:t.Address,created:t.Created,cols:initial.cols,rows:initial.rows,...output?.offer()});
    };
    ws.onmessage=e=>{
      if((!visible()&&warm.get(k)!==view)||ws.readyState!==WebSocket.OPEN)return;
      if(!ready&&typeof e.data==='string'){
        let reply;
        try{reply=JSON.parse(e.data)}catch{return invalidOutput()}
        if(reply==='ready')output?.close();
        else{
          framed=output?.accept(reply,msg=>{
            if(ws.readyState!==WebSocket.OPEN)return;
            send(msg);
            if(active===view)showCompression();
          });
          if(!framed)return invalidOutput();
        }
        clearTimeout(pending);connecting=false;ready=true;notice(slot,'');
        if(dimensions&&initial&&(dimensions.cols!==initial.cols||dimensions.rows!==initial.rows)){
          initial=dimensions;send(dimensions);
        }
        if(surfaceReady){
          view.contrast();frame.contentWindow.enableInput();
          if(active===view){showCompression();view.tools()?.sync(k)}
          if(pageActivity.hidden)view.syncActivity();else{batches.resume();if(active===view)focus()}
        }else if(active===view){showCompression();view.tools()?.sync(k)}
        return;
      }
      if(!ready||!(e.data instanceof ArrayBuffer))return;
      let part=new Uint8Array(e.data);
      if(framed){
        try{part=output.unpack(part)}catch{return invalidOutput()}
      }
      batches.push(part);
    };
    ws.onclose=e=>lost(e.code);
  }
  if(current===k){active=view;showCompression()}
  frame.onload=()=>{
    if(!visible())return;
    try{if(frame.contentWindow.amberTerminal)return}catch{}
    failed('终端界面加载失败');
  };
  frame.src=rendererURL+'#'+fontSize();slot.body.append(frame);
  if(surfacePreload&&!ws){
    const metrics=cellMetrics.get(fontSize());
    const w=slot.body.clientWidth,h=slot.body.clientHeight;
    if(metrics&&w>=40&&h>=24){
      const cols=Math.max(2,Math.floor((w-(touchMode?14:22)-15)/metrics.cw));
      const rows=Math.max(1,Math.floor((h-(touchMode?4:16))/metrics.ch));
      dimensions={op:'size',cols,rows};
      connect();
    }
  }
}

const dialog=get('dialog'),fields=get('fields');
function modal(name,submit,fn,danger=false){
  closeDrawer();
  fields.replaceChildren();set('heading',name);set('confirm',submit);
  get('confirm').hidden=!submit;
  get('confirm').classList.toggle('danger',danger);
  get('form').onsubmit=async e=>{
    e.preventDefault();
    if(!submit||get('confirm').disabled)return;
    get('confirm').disabled=get('cancel').disabled=fields.inert=true;
    try{await fn();if(dialog.open)dialog.close()}
    catch(err){warn(err.message);let p=fields.querySelector('.problem');if(!p){p=node('p','','problem danger');fields.append(p)}p.textContent=err.message}
    finally{get('confirm').disabled=get('cancel').disabled=fields.inert=false}
  };
  if(!dialog.open)dialog.showModal();
}
function field(name,value,options){
  const l=node('label',name);
  const input=node(options?'select':'input');
  if(options)for(const opt of options)input.add(new Option(opt,opt));
  input.value=value;
  input.maxLength=1024;l.append(input);fields.append(l);return input;
}
// Network HTTP origins may not expose navigator.clipboard. The fallback
// must execute in the original click, inside the active modal if any.
async function copyPath(path){
  if(navigator.clipboard?.writeText){
    try{return await navigator.clipboard.writeText(path)}catch{}
  }
  const el=node('textarea');
  el.readOnly=true;el.value=path;
  const target=document.activeElement;
  (document.querySelector('dialog[open]')||document.body).append(el);
  try{
    el.focus({preventScroll:true});el.select();
    if(!document.execCommand('copy'))throw Error('无法复制');
  }finally{el.remove();target?.focus({preventScroll:true})}
}
get('copyTerminal').onclick=()=>{
  if(!active?.copyVisible){warn('终端正在加载，请稍后再试');return}
  active.copyVisible();
};
function openTerminalLink(href,review=false){
  if(pageActivity.hidden||document.querySelector('dialog[open]'))return;
  // Terminal output is untrusted. Only Amber's own file endpoint can
  // start a download immediately, inside the original user gesture.
  let url;
  if(href.length<=8192&&/^(?:https?:\/\/[^/\\\s]|\/download\?)/i.test(href)&&
      !/[\s\\\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(href)){
    try{url=new URL(href,location.origin)}catch{}
  }
  if(!url||url.username||url.password){warn('仅支持不含登录凭据的 HTTP 和 HTTPS 链接');return}
  const download=url.origin===location.origin&&url.pathname==='/download';
  const names=url.searchParams.getAll('name'),name=names[0];
  if(download&&(names.length!==1||!name||name==='.'||name==='..'||
      /[/\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name))){
    warn('下载链接缺少有效的文件名');return;
  }
  const follow=()=>{
    const a=download?downloadAnchor(url.href,name):node('a');
    if(!download){a.href=url.href;a.target='_blank';a.rel='noopener noreferrer'}
    document.body.append(a);
    try{a.click()}finally{a.remove()}
  };
  if(download&&!review)return follow();
  modal(download?'请核对跨行链接的文件名':'打开链接？',download?'下载':'打开',follow);
  const copy=btn('复制链接',async()=>{
    try{await copyPath(url.href);copy.replaceChildren(icon('copy'),'已复制链接')}
    catch{copy.textContent='请长按网址复制'}
  },'copy');
  copy.setAttribute('aria-live','polite');
  copy.append('复制链接');
  fields.append(node('strong',download?name:url.host,'endTarget'),node('div',url.href,'linkAddress'),copy);
  get('cancel').focus();
}
// Rows are rebuilt on HC events. Bind the menu to the session identity,
// never to the selected tab, a row index, or a reusable HC address alone.
const tabMenu=get('tabMenu'),commands=get('tabCommands');
let menuKey,menuPressed=false;
// A touch release can synthesize a click on the newly opened sheet, even
// on a command in landscape. Accept only presses that began in the menu.
tabMenu.addEventListener('pointerdown',()=>{menuPressed=true},true);
tabMenu.addEventListener('click',e=>{
  if(e.detail&&!menuPressed){e.preventDefault();e.stopImmediatePropagation()}
  menuPressed=false;
},true);
function tabMenuButton(t,cls,symbol='more'){
  const b=btn(t.Address+' 标签操作',e=>showTabMenu(t,e.currentTarget),symbol);
  b.className=cls;
  b.setAttribute('aria-haspopup','dialog');
  b.setAttribute('aria-controls',tabMenu.id);
  return b;
}
// The menu belongs to the pressed terminal, even when it is not active.
// Use pointer events only in the tab strip. Leave the terminal and native
// horizontal scrolling alone, and never convert a completed hold into a tap.
function terminalTab(t){
  const k=id(t);
  let suppressTap=false;
  const b=btn([label(t),t.Address,state(t.State)].join(' · '),e=>{
    if(e.detail&&suppressTap)return;
    const live=find(k);
    if(live)openTab(live);
  });
  b.className='tabTarget';
  b.setAttribute('aria-controls','tabMenu');
  b.setAttribute('aria-description',touchMode?'长按打开标签操作':'右键或按 Shift+F10 打开标签操作');
  b.setAttribute('aria-keyshortcuts','Shift+F10');
  b.append(compactTabIcon(t),node('code',t.Address),dotFor(t));
  b.onkeydown=e=>{
    if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){
      e.preventDefault();
      if(!e.repeat)showTabMenu(t,b);
    }
  };
  b.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return;
    suppressTap=false;
    if(e.pointerType==='mouse')return;
    const tracking=new AbortController();
    const options={signal:tracking.signal,capture:true};
    const finish=()=>{clearTimeout(timer);tracking.abort()};
    const cancel=()=>{suppressTap=true;finish()};
    const timer=setTimeout(()=>{
      cancel();
      if(b.isConnected&&!document.hidden&&!document.querySelector('dialog[open]')&&find(k))showTabMenu(t,b);
    },460);
    window.addEventListener('pointermove',move=>{
      if(move.pointerId===e.pointerId&&Math.hypot(move.clientX-e.clientX,move.clientY-e.clientY)>9)cancel();
    },options);
    window.addEventListener('pointerup',up=>{
      if(up.pointerId===e.pointerId)finish();
    },options);
    for(const event of ['pointercancel','pointerdown','blur','scroll','dragstart'])window.addEventListener(event,cancel,options);
    document.addEventListener('visibilitychange',cancel,options);
  };
  return b;
}
function tabContext(el,t){
  el.oncontextmenu=e=>{
    e.preventDefault();
    // Touch browsers also synthesize contextmenu on a long press.
    if(el.classList.contains('tab')&&(e.pointerType==='touch'||e.sourceCapabilities?.firesTouchEvents||tabMenu.open))return;
    showTabMenu(t,el,e.clientX||e.clientY?{x:e.clientX,y:e.clientY}:null);
  };
}
function renameTab(t){
  const k=id(t);
  const target=panes.members(k).length>1?'窗格':'标签';
  modal('重命名'+target+' '+t.Address,'保存',()=>{
    if(!find(k))throw Error('原终端已经结束');
    layout.prefs[k]={...pref(t),name:alias.value.trim()};
    persist();render();
    if(k===current)revealCurrentTab();
  });
  const alias=field(target+'名称',pref(t).name||'');
  alias.placeholder=t.Title||t.Program||t.Address;
  alias.maxLength=90;
  fields.append(node('p','仅在此浏览器显示。留空可恢复原名。','fieldHint'));
  alias.focus();alias.select();
}
function endProgram(t){
  const k=id(t);
  modal('结束远端程序 '+t.Address+'？','确认结束',async()=>{
    if(!find(k))throw Error('原终端已经结束');
    await api({op:'kill',address:t.Address,created:t.Created});
    revision++;closeTab(k);await refresh();
  },true);
  fields.append(node('strong',label(t),'endTarget'),node('p','所有设备上的这个终端都会断开，未保存的内容可能丢失。只想收起标签时，请选择「关闭标签」。'));
  get('cancel').focus();
}
async function copyDirectory(path){
  try{await copyPath(path);warn('已复制目录路径')}
  catch{warn('浏览器未允许复制')}
}
function showTabMenu(target,anchor,point,section='main'){
  if(!target)return;
  const k=id(target),t=find(k);
  if(!t){warn('原终端已经结束');return}
  menuKey=k;
  menuPressed=false;
  // Capture the location once. A background status update can replace
  // the original trigger while the user is choosing a command.
  const box=(anchor.closest('.tab')||anchor).getBoundingClientRect();
  const sheet=touchMode||compact.matches;
  function position(){
    if(!sheet){
      const x=point?.x??box.left,y=point?.y??box.bottom+5;
      const w=tabMenu.offsetWidth,h=tabMenu.offsetHeight;
      const v=zoomWidth?window.visualViewport:null;
      const left=v?.offsetLeft||0,upper=v?.offsetTop||0;
      const bottom=upper+(v?.height||innerHeight),right=left+(v?.width||innerWidth);
      const top=y+h+8<=bottom?y:(point?.y??box.top)-h-5;
      tabMenu.style.setProperty('--menu-x',Math.max(left+8,Math.min(x,right-w-8))+'px');
      tabMenu.style.setProperty('--menu-y',Math.max(upper+8,Math.min(top,bottom-h-8))+'px');
    }
    commands.scrollTop=0;
    commands.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
  }
  function action(key,text,symbol,fn,hint=''){
    const b=btn(text,()=>{
      const live=find(k);
      if(!live){tabMenu.close();warn('原终端已经结束');return}
      if(!['move','split','members'].includes(key))tabMenu.close();
      fn(live);
    },symbol);
    b.dataset.action=key;
    const desc=node('span',text,'commandText');
    if(hint)desc.append(node('small',hint,'clip'));
    b.append(desc);commands.append(b);
    return b;
  }
  function submenu(name,detail){
    get('menuBack').hidden=false;
    set('tabName',name);set('tabId',detail);
    get('tabState').hidden=true;commands.replaceChildren();
  }
  function choice(other,select){
    const key=id(other);
    const b=action('pane',shortTitle(other,group(other)),other.Agent?'agent':'shell',()=>{
      if(!find(key)){warn('原终端已经结束');return}
      select(key);
    },[other.Program,state(other.State)].filter(Boolean).join(' · '));
    b.append(node('code',other.Address));
    b.className='paneChoice';b.dataset.address=other.Address;
    return b;
  }
  function members(){
    const groupKeys=panes.members(k);
    submenu('切换窗格',groupKeys.length+' 个终端');
    for(const key of groupKeys){
      const row=find(key);
      if(!row)continue;
      const b=choice(row,who=>{
        if(!panes.members(k).includes(who)){warn('分屏已经改变');return}
        openTab(find(who));
      });
      if(key===current){b.setAttribute('aria-current','true');b.append(icon('check'))}
    }
    position();
  }
  function splitPane(live){
    const used=panes.members(k);
    submenu('拆分终端',live.Address+' · '+shortTitle(live,group(live)));
    const directions=node('div','','paneDirections');
    let side;
    const controls=[];
    function choose(value){
      side=value;
      for(const b of controls)b.setAttribute('aria-pressed',String(b.dataset.side===side));
    }
    for(const [value,name,symbol] of [['right','向右','splitRight'],['bottom','向下','splitDown']]){
      const b=btn(name+'分屏',()=>choose(value),symbol);
      b.append(name);b.dataset.side=value;
      b.disabled=!terminalPanes.canSplit(panes.root(k),k,value,deck.fits);
      controls.push(b);directions.append(b);
    }
    commands.append(directions);
    choose(controls.find(b=>!b.disabled)?.dataset.side);
    if(side){
      action('newPane','新建终端…','plus',row=>newTab(group(row),{key:k,side}));
      const available=rows.filter(t=>group(t)===group(live)&&!used.includes(id(t)));
      if(available.length)commands.append(node('div','使用已有终端','paneCommand'));
      for(const row of available)choice(row,who=>joinPane(who,k,side));
    }else commands.append(node('div','扩大窗口后可继续分屏','paneCommand'));
    position();
  }
  function destinations(live){
    get('menuBack').hidden=false;
    set('tabName','移动到工作区');
    set('tabId',live.Address+' · '+title(live));
    get('tabState').hidden=true;
    commands.replaceChildren();
    // The last tab may have moved out of its original HC workspace.
    for(const name of new Set([...groups(),live.Group||'默认'])){
      const b=action('destination',name,'folder',item=>{
        if(group(item)===name)return;
        moveWorkspace(k,name);
      });
      if(name===group(live)){
        b.setAttribute('aria-current','true');
        b.append(icon('check'));
      }
    }
    action('newGroup','新建工作区并移入…','plus',()=>editGroup(null,k));
    position();
  }
  function list(){
    const item=find(k);
    if(!item){tabMenu.close();return}
    get('menuBack').hidden=true;
    const name=shortTitle(item,group(item));
    set('tabName',name);
    set('tabId',[item.Address,item.Program!==name&&item.Program].filter(Boolean).join(' · '));
    const badge=get('tabState');
    badge.hidden=false;badge.textContent=state(item.State);badge.className='badge '+item.State;
    commands.replaceChildren();
    const count=panes.members(k).length;
    if(conversation.supports(item))action('chat',current===k&&conversation.opened()?'回到终端':'查看对话','chat',row=>{
      if(current===k&&conversation.opened())conversation.close();
      else{openTab(row);conversation.open(row)}
    });
    action('rename',count>1?'重命名窗格':'重命名标签','rename',renameTab);
    const move=action('move',count>1?'移动此窗格到工作区':'移动到工作区','move',destinations);
    move.append(node('span',group(item),'clip destinationName'),icon('right'));
    action('newTab','新建终端…','plus',row=>newTab(group(row)));
    if(item.Folder){
      const copy=action('copy','复制目录路径','copy',row=>copyDirectory(row.Folder),item.Folder);
      copy.title=item.Folder;
    }
    if(layout.open.includes(k)&&deck.wide()&&count<terminalPanes.max)
      action('split','拆分终端','splitRight',splitPane).append(icon('right'));
    if(count>1){
      action('members','切换窗格','grid',members).append(icon('right'));
      if(deck.wide()){
        if(mounted.has(k))action('zoom',deck.zoomed()?'还原分屏':'最大化窗格',deck.zoomed()?'restorePane':'maximizePane',()=>deck.zoom(k));
        action('extract','移到独立标签','extractPane',()=>extractPane(k));
      }
    }
    if(layout.open.includes(k))action('hide',count>1?'关闭此窗格':'关闭标签','close',()=>closeTab(k),'程序继续运行，可从侧栏重新打开');
    else action('reopen','重新打开标签','shell',openTab);
    action('end','结束远端程序…','stop',endProgram).classList.add('danger');
    if(!tabMenu.open)tabMenu.showModal();
    position();
  }
  get('menuBack').onclick=list;
  tabMenu.onkeydown=e=>{
    if(e.key==='ArrowLeft'&&!get('menuBack').hidden){e.preventDefault();list();return}
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    const items=[...commands.querySelectorAll('button:not(:disabled)')],n=items.length,i=items.indexOf(document.activeElement);
    if(!n)return;
    const next={Home:0,End:n-1,ArrowUp:(i<1?n:i)-1,ArrowDown:(i+1)%n};
    items[next[e.key]].focus();
  };
  if(section==='main')list();
  else{
    if(!tabMenu.open)tabMenu.showModal();
    if(section==='members')members();else splitPane(t);
  }
}
get('menuDismiss').onclick=()=>tabMenu.close();
tabMenu.onclick=e=>{if(e.target===tabMenu)tabMenu.close()};
tabMenu.onclose=()=>{
  if(tabMenu.open)return;
  get('menuBack').onclick=tabMenu.onkeydown=null;
  commands.replaceChildren();menuKey=null;
  focus();
};
window.addEventListener('resize',()=>{if(tabMenu.open&&!touchMode)tabMenu.close()});
get('cancel').onclick=()=>dialog.close();
dialog.oncancel=e=>{if(get('confirm').disabled)e.preventDefault()};
dialog.onclose=focus;
const split=get('split');
function sizeAgents(height){
  layout.agentHeight=Math.min(70,Math.max(14,Math.round(height/Math.max(1,get('agents').parentElement.clientHeight)*100)))+'%';
  get('agents').style.height=layout.agentHeight;
}
split.onpointerdown=e=>{
  if(e.button!==0)return;
  split.setPointerCapture(e.pointerId);
  if(layout.foldAgents){layout.foldAgents=false;render()}
};
split.onpointermove=e=>{
  if(split.hasPointerCapture(e.pointerId))sizeAgents(get('agents').getBoundingClientRect().bottom-e.clientY);
};
split.onlostpointercapture=persist;
split.onkeydown=e=>{
  if(!['ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();
  sizeAgents(get('agents').offsetHeight+(e.key==='ArrowUp'?32:-32));persist();
};
get('sortAgents').onclick=()=>{layout.oldest=!layout.oldest;persist();render()};
get('importGroups').onclick=spaces.importGroups;
get('newSpace').onclick=()=>editGroup();
get('toggle').onclick=get('spacePicker').onclick=showNavigation;
get('homeBtn').onclick=get('overview').onclick=()=>{closeDrawer();home()};
get('collapse').onclick=()=>{
  if(drawer.open){closeDrawer();return}
  layout.hide=true;persist();placeNavigation();focus();
};
get('agentToggle').onclick=()=>{layout.foldAgents=!layout.foldAgents;persist();render()};
get('searchBtn').onclick=()=>search(get('searchBox').hidden);
get('clear').onclick=()=>search(false);
get('homeSearch').onclick=()=>search(true);
get('homeRefresh').onclick=get('refresh').onclick=async()=>{
  const button=get('homeRefresh');
  button.disabled=true;
  try{await refresh()}finally{button.disabled=false}
  focus();
};
function highlight(){
  const list=get('spaces').querySelectorAll('.row');
  if(!list.length)return;
  selection=(selection+list.length)%list.length;
  list.forEach((item,i)=>item.classList.toggle('picked',i===selection));
  list[selection].scrollIntoView({block:'nearest'});
}
get('filter').oninput=()=>{selection=0;render()};
get('filter').addEventListener('compositionstart',()=>{filterComposing=true});
get('filter').addEventListener('compositionend',()=>{filterComposing=false});
get('filter').onkeydown=e=>{
  if(filterComposing||composingKey(e)){
    if(['Enter','Escape','ArrowDown','ArrowUp'].includes(e.key))e.stopPropagation();
    return;
  }
  if(e.key==='Escape'){e.preventDefault();search(false)}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();selection+=e.key==='ArrowDown'?1:-1;highlight();
  }
  if(e.key==='Enter'){
    e.preventDefault();e.stopPropagation();
    get('spaces').querySelectorAll('.row button:first-child')[selection]?.click();
  }
};
get('path').onclick=async()=>{
  const path=find(current)?.Folder;
  if(!path)return;
  await copyDirectory(path);
  focus();
};
get('create').onclick=()=>newTab(workspace());
window.addEventListener('pagehide',()=>{
  conversation.close(false);
  leaving=true;revision++;pauseNetwork();
  releaseViews();events?.close();events=null;
});
window.addEventListener('pageshow',e=>{
  if(!e.persisted||!leaving)return;
  // History navigation really did release the sockets. Reuse the cached
  // workspace document, but revalidate the original HC generation first.
  leaving=false;pendingRefresh=false;eventDelay=600;
  if(document.body.classList.contains('fileStart'))return;
  if(current){restore=current;current=null}
  loaded=false;
  refresh();
});
// A mobile host can return to this document from its launcher. Reuse the
// active project and transport. These commands cannot address a terminal,
// start a transfer or inject input.
window.amberWorkspace=destination=>{
  if(destination==='back'){
    const top=document.activeElement?.closest('dialog[open]')||
      [...document.querySelectorAll('dialog[open]')].at(-1);
    if(top){
      if(top.id==='files'&&window.amberFiles?.atStandaloneRoot())return false;
      if(top.dispatchEvent(new Event('cancel',{cancelable:true})))top.close();
      return true;
    }
    if(conversation.opened()){conversation.close();return true}
    if(!get('compose').hidden){get('discard').click();return true}
    return false;
  }
  if(destination!=='terminal'&&destination!=='files')return false;
  closeDrawer();
  // Leave unsaved preferences and active pickers intact.
  if(document.querySelector('dialog[open]:not(#files)'))return true;
  return window.amberFiles?.navigate(destination==='files')??false;
};
// The parser can still be loading the keyboard and settings scripts when
// a cached list arrives. Reveal the resolved destination in one paint.
function finishStartup(){
  if(!document.body.hasAttribute('data-starting'))return;
  const show=()=>document.body.removeAttribute('data-starting');
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show,{once:true});
  else show();
}
// A bookmarked file view must not create an HC control or event stream.
const fileStart=new URLSearchParams(location.search).has('files');
render();
if(!fileStart){
  refresh();
  // A slow or offline HC must not block access to files and settings.
  if(!restore)setTimeout(finishStartup,500);
}else {
  restore='';
  document.title='Amber · 共享文件';
  document.body.classList.add('fileStart');
  finishStartup();
}
