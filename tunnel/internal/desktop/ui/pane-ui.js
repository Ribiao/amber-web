'use strict';
// Stable, flat hosts keep the browsing contexts alive when a tree is
// rearranged. Moving an iframe between DOM parents would reload Ghostty.
function createPaneDeck(stage){
  const split=get('paneSplit'),restore=get('paneRestore');
  const hint=node('div','','paneDropHint'),guide=node('div','','paneGuide');
  let maximized=null,resizing=null,projection,previousWidth,previousHeight;
  const separators=[];
  function position(el,box){
    const {x,y,width,height}=box;
    Object.assign(el.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'});
  }
  function wide(){
    // Test the physical short side on touch devices too. A phone rotated
    // into landscape stays a single pane, even with a hardware keyboard.
    return !(touchMode&&Math.min(screen.width,screen.height)<600)&&
      !compact.matches&&stage.clientWidth>=680&&stage.clientHeight>=166;
  }
  function fits(tree){
    return wide()&&terminalPanes.fits(tree,stage.clientWidth,stage.clientHeight);
  }
  function zoom(k){
    if(!wide()||panes.members(k).length<2)return;
    maximized=maximized?null:k;
    openTab(find(k));
  }
  function create(key){
    const el=node('div','','terminalPane'),body=node('div','','paneBody');
    const notice=node('div','','paneNotice');
    notice.setAttribute('role','status');notice.hidden=true;
    body.append(notice);el.append(body);
    el.dataset.address=find(key).Address;
    stage.append(el);
    return {key,el,body,notice};
  }
  function header(slot){
    const {key,el}=slot,t=find(key);
    const bar=node('div','','paneTop');
    const label=btn('选择窗格 '+t.Address,()=>openTab(t));
    label.className='paneLabel';
    label.ondblclick=()=>zoom(key);
    draggable(label,key,'pane');
    const expand=btn('最大化窗格 '+t.Address,()=>zoom(key),'maximizePane');
    expand.className='paneMax';
    const menu=tabMenuButton(t,'paneOptions');
    tabContext(bar,t);
    bar.append(label,expand,menu);el.prepend(bar);
    slot.bar=bar;slot.label=label;
  }
  function decorate(slot,box,multi){
    const {key,el}=slot,t=find(key);
    const here=key===current;
    el.classList.toggle('focused',here);
    slot.notice.id=here?'notice':'';
    if(multi){
      if(!slot.bar)header(slot);
      position(el,box);
      const label=slot.label;
      const text=shortTitle(t,group(t));
      const hint=[t.Address,text,text!==t.Program&&t.Program,state(t.State)].filter(Boolean).join(' · ');
      if(slot.hint!==hint){
        slot.hint=hint;
        label.title=hint+'\n拖动调整布局，双击最大化';
        label.replaceChildren(programIcon(t),node('span',text,'clip'),node('code',t.Address),dotFor(t));
        label.setAttribute('aria-label','选择窗格 '+hint);
      }
      label.setAttribute('aria-pressed',String(here));
    }else if(el.style.length)el.removeAttribute('style');
    if(slot.bar)slot.bar.hidden=!multi;
  }
  function cancel(){
    if(!resizing)return;
    const {bar,id}=resizing;
    resizing=null;
    stage.classList.remove('paneResizing');
    guide.remove();
    if(bar.hasPointerCapture(id))bar.releasePointerCapture(id);
  }
  function preview(e){
    if(!resizing||e.pointerId!==resizing.id)return;
    const {data:d,start}=resizing,axis=d.across?'x':'y';
    const offset=(d.across?e.clientX:e.clientY)-start;
    resizing.size=Math.max(d.min,Math.min(d.max,d.size+offset));
    position(guide,{...d.box,[axis]:d.box[axis]+resizing.size-d.size});
  }
  function resize(d,size){
    if(!projection?.bars.includes(d))return;
    d.tree.ratio=Math.max(d.min,Math.min(d.max,size))/d.span;
    persist();update();
  }
  function separator(){
    const bar=node('div','','paneSeparator');
    bar.tabIndex=0;bar.setAttribute('role','separator');
    bar.title='拖动调整比例，双击均分';
    bar.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0||resizing)return;
      e.preventDefault();bar.setPointerCapture(e.pointerId);
      const d=bar.data;
      resizing={bar,data:d,id:e.pointerId,start:d.across?e.clientX:e.clientY};
      stage.classList.add('paneResizing');stage.append(guide);preview(e);
    };
    bar.onpointermove=preview;
    bar.onlostpointercapture=bar.onpointercancel=cancel;
    bar.onpointerup=e=>{
      if(!resizing||e.pointerId!==resizing.id)return;
      preview(e);
      const {data,size}=resizing;
      cancel();
      if(size!==data.size)resize(data,size);
      focus();
    };
    bar.ondblclick=()=>{resize(bar.data,bar.data.span/2);focus()};
    bar.onkeydown=e=>{
      const d=bar.data;
      const sign=d.across?{ArrowRight:1,ArrowLeft:-1}:{ArrowUp:-1,ArrowDown:1};
      let size;
      if(sign[e.key])size=d.size+sign[e.key]*(e.shiftKey?1:Math.round(d.span/20));
      else if(e.key==='Home')size=d.min;
      else if(e.key==='End')size=d.max;
      else if(e.key==='Enter')size=d.span/2;
      else return;
      e.preventDefault();resize(d,size);
    };
    stage.append(bar);
    return bar;
  }
  function dividers(bars){
    while(separators.length>bars.length)separators.pop().remove();
    bars.forEach((d,i)=>{
      if(!separators[i])separators.push(separator());
      const bar=separators[i];
      bar.data=d;
      position(bar,d.box);
      bar.setAttribute('aria-label',d.across?'调整窗格宽度':'调整窗格高度');
      bar.setAttribute('aria-orientation',d.across?'vertical':'horizontal');
      for(const [name,value] of [['min',d.min],['max',d.max],['now',d.size]])
        bar.setAttribute('aria-value'+name,String(Math.round(100*value/d.span)));
    });
  }
  function update(){
    const w=stage.clientWidth,h=stage.clientHeight;
    if(current&&(!w||!h))return;
    const tree=current&&panes.root(current);
    const grouped=tree&&typeof tree!=='string';
    if(!grouped||panes.root(maximized)!==tree)maximized=null;
    const multi=grouped&&fits(tree)&&!maximized;
    // Metadata refreshes during a pointer gesture must not replace the
    // separator's tree. The layout snapshot is invalidated on real edits.
    const same=projection&&projection.tree===(multi?tree:current)&&previousWidth===w&&previousHeight===h;
    if(!same||!resizing){
      cancel();
      previousWidth=w;previousHeight=h;
      const shown=multi?tree:current;
      projection=shown?terminalPanes.project(shown,w,h):{leaves:new Map(),bars:[]};
      projection.tree=shown;
    }
    stage.classList.toggle('multiPane',!!multi);
    restore.hidden=!(maximized&&fits(tree));
    split.hidden=!current||!wide()||!!maximized||panes.members(current).length>=terminalPanes.max;
    syncVisible(projection.leaves,(slot,box)=>decorate(slot,box,multi));
    window.keyTools?.placeDraft();
    dividers(projection.bars);
  }
  function dragStart(){
    if(current&&wide())stage.classList.add('paneDragging');
    if(dragKind==='pane')stage.parentElement.classList.add('draggingPaneLabel');
  }
  function dragStop(){
    dragKey=null;dragKind='';
    hint.remove();stage.classList.remove('paneDragging');
    stage.parentElement.classList.remove('draggingPaneLabel');
    for(const el of document.querySelectorAll('.over'))el.classList.remove('over');
    if(redrawPending)queueMicrotask(redrawList);
  }
  function dropAt(e){
    if(!dragKey||!current||!projection||!stage.classList.contains('paneDragging'))return;
    const rect=stage.getBoundingClientRect();
    for(const [k,box] of projection.leaves){
      const x=(e.clientX-rect.left-box.x)/box.width;
      const y=(e.clientY-rect.top-box.y)/box.height;
      if(x<0||x>1||y<0||y>1)continue;
      const same=panes.root(k)===panes.root(dragKey);
      if(k===dragKey||same&&dragKind==='tab')return;
      const nearest=Math.min(x,y,1-x,1-y);
      const side=nearest>.28?(same?'swap':'right'):nearest===x?'left':nearest===y?'top':nearest===1-x?'right':'bottom';
      const area={...box};
      if(side==='left'||side==='right')area.width/=2;
      if(side==='bottom'||side==='top')area.height/=2;
      if(side==='right')area.x+=area.width;
      if(side==='bottom')area.y+=area.height;
      return {k,side,area};
    }
  }
  stage.addEventListener('dragover',e=>{
    const zone=dropAt(e);
    if(!zone){hint.remove();return}
    e.preventDefault();e.dataTransfer.dropEffect='move';
    position(hint,zone.area);
    const text={left:'放在左侧',right:'放在右侧',top:'放在上方',bottom:'放在下方',swap:'交换位置'}[zone.side];
    if(hint.textContent!==text)hint.replaceChildren(node('span',text));
    if(!hint.isConnected)stage.append(hint);
  });
  stage.addEventListener('dragleave',e=>{if(!stage.contains(e.relatedTarget))hint.remove()});
  stage.addEventListener('drop',e=>{
    const zone=dropAt(e),k=dragKey,whole=dragKind==='tab';
    if(!k)return;
    e.preventDefault();
    dragStop();
    if(zone&&e.dataTransfer.getData('application/x-amber-tab')===k)joinPane(k,zone.k,zone.side,whole);
  });
  const strip=get('tabs').parentElement;
  strip.addEventListener('dragover',e=>{
    if(dragKey&&dragKind==='pane')e.preventDefault();
  });
  strip.addEventListener('drop',e=>{
    if(!dragKey||dragKind!=='pane')return;
    e.preventDefault();
    const key=dragKey;dragStop();
    if(e.dataTransfer.getData('application/x-amber-tab')===key)extractPane(key);
  });
  document.addEventListener('pointerdown',()=>{if(dragKey)dragStop()},true);
  window.addEventListener('dragend',dragStop);
  window.addEventListener('drop',dragStop);
  window.addEventListener('blur',cancel);
  const escape=e=>{
    if(e.key==='Escape'&&resizing){e.preventDefault();e.stopImmediatePropagation();cancel()}
  };
  document.addEventListener('keydown',escape,true);
  restore.onclick=()=>zoom(current);
  split.onclick=()=>showTabMenu(find(current),split,null,'split');
  new ResizeObserver(()=>{
    if(current&&!leaving&&!pageActivity.hidden&&
        (stage.clientWidth!==previousWidth||stage.clientHeight!==previousHeight))update();
  }).observe(stage);
  return {create,update,wide,fits,dragStart,dragStop,escape,zoom,unzoom:()=>{maximized=null},zoomed:()=>!!maximized};
}
