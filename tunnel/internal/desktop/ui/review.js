'use strict';
// Terminal text is untrusted. Resolve only a deliberate hit, in the originating
// workspace. Never search the home directory or fetch anything on hover.
window.amberReview=(()=>{
  const version=new URL(document.currentScript.src).search;
  const panel=get('review'),modal=get('reviewDialog'),body=get('reviewBody');
  const save=get('reviewSave'),title=get('reviewTitle'),status=get('reviewStatus');
  let selected,request;
  function kind(name){
    const ext=name.split('.').pop().toLowerCase();
    if(!name.includes('.'))return;
    if(/^(epro2|eprj3|epcb2|esch2|epan2)$/.test(ext))return 'eda';
    if(/^(glb|step|stp|fcstd)$/.test(ext))return 'model';
    if(/^html?$/.test(ext))return 'html';
    if(/^(png|jpe?g|webp|gif|avif)$/.test(ext))return 'image';
    if(/^(txt|md|csv|tsv|log|json|yaml|yml|toml|js|ts|py|rs|go|c|h|cpp|hpp|css|sh|svg)$/.test(ext))return 'text';
    if(ext==='pdf'||ext==='zip')return ext;
  }
  function relative(root,value){
    if(!root||!value||/[\x00-\x1f\x7f<>|?*]/.test(value))return;
    let path=value.replaceAll('\\','/');
    const base=hostPath.slash(root).replace(/\/$/,'')+'/';
    if(/^(?:\/|[a-z]:)/i.test(path)){
      if(hostPath.windows(root)?!path.toLowerCase().startsWith(base.toLowerCase()):!path.startsWith(base))return;
      path=path.slice(base.length);
    }
    path=path.replace(/^\.\//,'');
    if(/[:~]/.test(path)||path.split('/').some(x=>!x||x.startsWith('.')))return;
    if(kind(path))return path;
  }
  // Codex renders links as "name (path)" and can insert its own hard
  // breaks, including inside a filename. Only trust a matching basename.
  function pair(root,line,hit){
    if(!line.includes('(')||!line.includes(')')||line.length>4096)return;
    const fields=/([^\s()\[\]\/\\│|]+)\s*\(([^()]+)\)/gu;
    for(const m of line.matchAll(fields)){
      if(hit<m.index||hit>=m.index+m[0].length)continue;
      const path=m[2].trim(),leaf=path.split(/[\/\\]/).pop();
      if(m[1]===leaf&&kind(leaf))return {path:relative(root,path)};
    }
  }
  // Selection is explicit. Reject complete adjacent files, traversal and
  // prose instead of blindly stripping all whitespace from a paragraph.
  function selection(root,text){
    if(!text||text.length>4096)return;
    const parts=text.trim().split(/\r?\n/).map(s=>s.trim());
    if(parts.length<2||parts.length>12||parts.some(s=>!s||/[\s│|]/.test(s)))return;
    if(parts.slice(0,-1).some(kind))return;
    const path=parts.join('').replace(/^\((.*)\)$/,'$1');
    if(/[\/\\]/.test(path))return relative(root,path);
  }
  function match(root,line,hit,near){
    if(!root||hit<0||hit>=line.length||/\s/.test(line[hit]))return;
    const direct=pair(root,line,hit);
    if(direct)return direct.path;
    if(near&&line.length<2048&&(/[.()\/\\_-]/.test(line)||!(/\s/.test(line.trim())))){
      // Read only on hover or click. Start with the shortest span containing
      // this cell. No lookups, directory searches or joins across blank rows.
      const rows=new Map([[0,line]]);
      const row=i=>{
        if(!rows.has(i))rows.set(i,near(i)?.trimEnd()||'');
        return rows.get(i);
      };
      for(let size=2;size<=5;size++){
        for(let start=1-size;start<=0;start++){
          let joined='',pos=0,first=0;
          for(let i=start;i<start+size;i++){
            const raw=row(i);
            // A Markdown table may already have the size column on row one.
            const part=raw.trim().replace(/^[│|]\s*/,'').replace(/\s*[│|]$/,'')
              .replace(/(?:\s{2,}|\s*[│|]\s*)\d+(?:\.\d+)?\s*[KMGT]?i?B$/i,'');
            if(!part||/^[─━┄═]/.test(part)||joined.length+part.length>2048){joined='';break}
            if(!i){
              const offset=hit-raw.indexOf(part);
              if(offset<0||offset>=part.length){joined='';break}
              pos=joined.length+offset;
            }
            if(i===start)first=part.length;
            joined+=part;
          }
          if(!joined)continue;
          const found=pair(root,joined,pos);
          if(found)return found.path;
          // Standalone paths broken after a directory separator or at
          // the grid edge. Never append another row to a complete file.
          if(pos<0||pos>=joined.length||!/[\/\\]/.test(joined.slice(0,first)))continue;
          const parts=Array.from({length:size},(_,n)=>row(start+n));
          if(parts.slice(0,-1).every(s=>/[\/\\]$/.test(s)||s.length>=near.cols-1)){
            const path=selection(root,parts.join('\n'));
            if(path)return path;
          }
        }
      }
    }
    const tokens=/"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|[^\s<>"'`，。！？；、“”‘’（）【】《》]+/gu;
    for(const m of line.matchAll(tokens)){
      if(hit<m.index||hit>=m.index+m[0].length)continue;
      const raw=m[0],markdown=raw.match(/^\[.*?\]\((.+)\)$/);
      if(markdown)return relative(root,markdown[1]);
      const name=raw.replace(/^[("'\[`]+/,'').replace(/[)"',;!\]\x60.]+$/,'').replace(/:\d+(?::\d+)?$/,'');
      if(hit>=m.index+raw.indexOf(name)+name.length)return;
      return relative(root,name);
    }
  }
  const main=document.querySelector('main'),grip=get('reviewResize');
  const pin=get('reviewPin'),expand=get('reviewExpand');
  const narrow=matchMedia('(max-width: 950px)');
  let preferred,drag,pinned=false;
  // Only pinning reserves space in the flex row. Fullscreen changes the
  // viewer, never the reserved width, so the terminal stays put.
  function limits(){
    const room=innerWidth-main.getBoundingClientRect().left;
    const max=Math.floor(Math.max(320,room-(pinned?320:224)));
    return {min:320,max};
  }
  function size(){
    const desktop=selected&&!modal.open&&!narrow.matches;
    document.body.classList.toggle('reviewPinned',!!desktop&&pinned);
    if(!desktop){
      document.body.style.removeProperty('--review-width');
      return;
    }
    const {min,max}=limits();
    const width=Math.max(min,Math.min(max,preferred??Math.round(innerWidth*.55)));
    document.body.style.setProperty('--review-width',width+'px');
    grip.setAttribute('aria-valuemin',min);
    grip.setAttribute('aria-valuemax',max);
    grip.setAttribute('aria-valuenow',width);
    grip.setAttribute('aria-valuetext',width+' 像素');
  }
  function setPin(value){
    pinned=value;
    pin.setAttribute('aria-pressed',value);
    pin.title=value?'取消固定，悬浮预览':'固定并排，调整终端宽度';
    pin.setAttribute('aria-label',pin.title);
    size();
  }
  function fullscreen(value){
    panel.classList.toggle('expanded',value);
    expand.setAttribute('aria-pressed',value);
    expand.title=value?'退出全屏':'全屏预览';
    expand.setAttribute('aria-label',expand.title);
    expand.replaceChildren(icon(value?'restorePane':'maximizePane'));
  }
  function endDrag(commit=false){
    if(!drag)return;
    const {id,next}=drag;
    drag=null;
    if(grip.hasPointerCapture(id))grip.releasePointerCapture(id);
    document.body.classList.remove('reviewDragging');
    grip.style.removeProperty('transform');
    if(commit&&next!=null)preferred=next;
    size();
  }
  function move(e){
    if(drag?.id!==e.pointerId)return;
    const {min,max,start,x}=drag;
    const next=Math.min(max,Math.max(min,Math.round(start+x-e.clientX)));
    if(drag.next===next)return;
    drag.next=next;
    if(pinned)grip.style.transform='translateX('+(start-next)+'px)';
    else document.body.style.setProperty('--review-width',next+'px');
  }
  grip.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||drag)return;
    e.preventDefault();
    grip.focus({preventScroll:true});
    grip.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,start:panel.offsetWidth,...limits()};
    document.body.classList.add('reviewDragging');
  };
  grip.onpointermove=move;
  grip.onpointerup=e=>{
    if(drag?.id!==e.pointerId)return;
    move(e);endDrag(true);focus();
  };
  grip.onpointercancel=grip.onlostpointercapture=e=>{if(drag?.id===e.pointerId)endDrag()};
  grip.ondblclick=()=>{preferred=null;size();focus()};
  grip.onkeydown=e=>{
    if(drag&&e.key==='Escape'){e.preventDefault();endDrag();focus();return}
    if(drag||e.ctrlKey||e.altKey||e.metaKey)return;
    const {min,max}=limits(),step=e.shiftKey?32:8;
    const next={ArrowLeft:panel.offsetWidth+step,ArrowRight:panel.offsetWidth-step,Home:max,End:min}[e.key];
    if(next==null)return;
    e.preventDefault();preferred=Math.max(min,Math.min(max,next));size();
  };
  pin.onclick=()=>{setPin(!pinned);focus()};
  expand.onclick=()=>fullscreen(!panel.classList.contains('expanded'));
  window.addEventListener('blur',()=>endDrag());
  window.addEventListener('resize',()=>{endDrag();if(selected)size()});
  new ResizeObserver(()=>{if(selected&&!drag)size()}).observe(get('navigation'));
  function reset(){
    request?.abort();request=null;
    body.replaceChildren();
    save.hidden=true;save.removeAttribute('href');
  }
  function close(){
    if(!selected)return;
    selected=null;reset();panel.hidden=true;
    endDrag();fullscreen(false);setPin(false);
    if(modal.open)modal.close();
    if(panel.parentElement===modal)main.after(panel);
    focus();
  }
  function embed(type,name,bytes,signal){
    const frame=node('iframe');
    frame.title=name;frame.setAttribute('sandbox','allow-scripts');
    const channel=new MessageChannel();
    channel.port1.onmessage=({data})=>{
      if(signal.aborted)return;
      clearTimeout(timer);
      if(data.error)failure(data.error);
      else status.textContent=type==='model'?'拖动旋转 · 双指缩放':type==='eda'?'图纸预览':'交互预览';
    };
    function failure(message){
      frame.remove();channel.port1.close();status.textContent='未能预览';
      body.append(node('p',message));
    }
    const timer=setTimeout(()=>failure('预览超时，请刷新或下载文件'),45000);
    signal.addEventListener('abort',()=>{clearTimeout(timer);channel.port1.close()},{once:true});
    frame.onload=()=>{
      frame.onload=null;
      if(!signal.aborted)frame.contentWindow.postMessage({name,bytes,dark:document.documentElement.dataset.mode==='dark'},'*',[channel.port2,bytes]);
    };
    frame.src='/preview-'+type+'.html'+version;
    body.append(frame);
  }
  // A slow connection is still usable. Offer a manual retry after a stall,
  // without racing a second download or cancelling a progressing transfer.
  function watchLoad(signal){
    const delay=12000;
    let last=performance.now(),shown=last,waiting=false;
    let timer=setTimeout(check,delay);
    function check(){
      const remaining=delay-(performance.now()-last);
      if(remaining>0){timer=setTimeout(check,remaining);return}
      waiting=true;
      status.textContent='等待响应 · 可刷新重试';
    }
    function stop(){clearTimeout(timer)}
    signal.addEventListener('abort',stop,{once:true});
    function progress(bytes=0,length=0){
      if(signal.aborted)return;
      last=performance.now();
      if(!waiting&&last-shown<1000)return;
      if(waiting){waiting=false;timer=setTimeout(check,delay)}
      shown=last;
      status.textContent=!bytes?'正在载入…':length?'已接收 '+Math.floor(100*bytes/length)+'%':
        '已接收 '+(bytes/1048576).toFixed(1)+' MiB';
    }
    return {progress,stop};
  }
  async function read(res,limit,progress){
    if(!res.ok)throw Error(res.status===422?'工程缺少图纸或超出预览限制':'找不到文件，请核对工作区和路径');
    const tooLarge=()=>Error('文件过大，请下载后查看');
    const size=Number(res.headers.get('Content-Length'));
    if(size>limit){res.body?.cancel();throw tooLarge()}
    // Only trust an exact, unencoded length. Streamed EDA bundles and
    // compressed responses still need the decoded byte limit on every read.
    const length=Number.isSafeInteger(size)&&size>0&&!res.headers.has('Content-Encoding')?size:0;
    const reader=res.body.getReader(),parts=[];
    const buffer=length?new Uint8Array(length):null;
    progress();
    let total=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>limit){reader.cancel();throw tooLarge()}
      if(buffer){
        if(total>length){reader.cancel();throw Error('文件长度变化，请刷新重试')}
        buffer.set(value,total-value.length);
      }else parts.push(value);
      progress(total,length);
    }
    if(!buffer)return new Blob(parts).arrayBuffer();
    if(total!==length)throw Error('文件接收不完整，请刷新重试');
    return buffer.buffer;
  }
  async function load(){
    reset();
    const {root,path}=selected,parts=path.split('/'),name=parts.pop(),folder=parts.join('/');
    const type=kind(name),index=/\.eprj3$/i.test(name);
    const req=request=new AbortController(),signal=req.signal;
    const watch=watchLoad(signal);
    status.textContent='正在载入…';
    title.textContent=name;title.title=path;
    get('reviewPath').textContent=path;
    try{
      const {client}=await projectFiles.bind(root,signal);
      if(signal.aborted)return;
      watch.progress();
      const link=n=>client.download(folder,n)+'&review=file';
      const url=index?client.download(folder,name)+'&review=eda':link(name);
      const fileName=index?name+'.zip':name;
      save.href=url;save.download=fileName;save.hidden=false;
      save.title=index?'下载图纸包（索引与图纸）':'下载源文件';
      save.setAttribute('aria-label',save.title);
      if(type==='pdf'||type==='zip'){
        const a=downloadAnchor(url,fileName);
        a.textContent=type==='pdf'?'在新标签页打开 PDF':'下载压缩包';
        if(type==='pdf'){a.removeAttribute('download');a.href=client.pdf(folder,name)+'&review=file';a.target='_blank';a.rel='noopener noreferrer'}
        status.textContent=type.toUpperCase();body.append(a);return;
      }
      const sidecar=type==='model'&&!/\.glb$/i.test(name);
      const asset=sidecar?name.replace(/\.[^.]+$/,'.glb'):fileName;
      let source;
      if(sidecar){
        source=await fetch(url,{method:'HEAD',signal,cache:'no-store'});
        watch.progress();
        if(!source.ok)throw Error('源文件不可用，请核对工作区和路径');
      }
      const res=await fetch(sidecar?link(asset):url,{signal,cache:'no-store'});
      if(sidecar&&!res.ok)throw Error('缺少同目录的 '+asset+'。请让 Agent 导出同名 GLB，或下载原模型。');
      if(sidecar&&Date.parse(source.headers.get('Last-Modified'))>Date.parse(res.headers.get('Last-Modified'))){
        res.body?.cancel();
        throw Error('源文件比 '+asset+' 更新，请重新导出 GLB 后刷新。');
      }
      const bytes=await read(res,({text:1,image:20,html:16,model:48,eda:64})[type]*1024*1024,watch.progress);
      if(signal.aborted)return;
      if(type==='text'){
        body.append(node('pre',new TextDecoder().decode(bytes)));status.textContent='文本';
      }else if(type==='image'){
        const img=node('img'),src=URL.createObjectURL(new Blob([bytes]));
        signal.addEventListener('abort',()=>URL.revokeObjectURL(src),{once:true});
        img.alt=name;img.src=src;body.append(img);status.textContent='图片';
      }else{
        status.textContent='正在渲染…';
        embed(type,asset,bytes,signal);
      }
    }catch(err){
      if(signal.aborted)return;
      status.textContent='未能预览';body.append(node('p',err.message));
    }finally{watch.stop()}
  }
  function open(root,path,fromList=false){
    if(!relative(root,path))return false;
    selected={root,path,fromList};
    if(fromList||narrow.matches){
      modal.append(panel);
      if(!modal.open)modal.showModal();
    }
    panel.hidden=false;
    size();load();
    return true;
  }
  modal.oncancel=e=>{e.preventDefault();close()};
  get('reviewClose').onclick=close;
  get('reviewReload').onclick=load;
  get('reviewFolder').onclick=()=>{
    const {root,path,fromList}=selected;
    close();
    if(!fromList)window.amberFiles.openFolder(path.includes('/')?hostPath.join(root,path.slice(0,path.lastIndexOf('/'))):root);
  };
  get('reviewCopy').onclick=async()=>{
    try{await copyPath(hostPath.join(selected.root,selected.path));status.textContent='已复制路径'}
    catch{status.textContent='请手动复制下方路径'}
  };
  return {match,selection,open,kind,close};
})();
