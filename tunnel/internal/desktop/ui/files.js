'use strict';
// File traffic is independent of terminal attachments. A download is an
// ordinary link so the browser can stream it to disk, including Range retries.
window.amberFiles=(()=>{
  const panel=get('files'),list=get('fileList'),preview=get('filePreview'),search=get('fileSearch');
  const picker=get('filePicker'),uploadButton=get('uploadFiles'),crumbs=get('crumbs');
  const MiB=1024*1024,{limits}=fileTransfer,packages='Amber 安装包';
  const collate=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
  let client=fileTransfer,context,projectPath,locationSpec,choice;
  let folder='',directory,reading,viewing,objectURL,queue,reportTimer;
  const child=(at,name)=>at?at+'/'+name:name;
  function size(n){
    if(n<1024)return n+' B';
    if(n>=1024*MiB)return (n/MiB/1024).toFixed(2)+' GiB';
    return n<MiB?(n/1024).toFixed(1)+' KiB':(n/MiB).toFixed(1)+' MiB';
  }
  function report(message='',error=false){
    clearTimeout(reportTimer);
    const el=get('fileReport');
    el.hidden=!message;el.textContent=message;el.classList.toggle('error',error);
    if(message&&!error)reportTimer=setTimeout(()=>report(),3600);
  }
  async function copy(path,button){
    try{
      await copyPath(path);
      button.replaceChildren(icon('check'));
      setTimeout(()=>button.replaceChildren(icon('copy')),1300);
      report('已复制文件路径');
    }catch{
      report('请长按或手动复制路径',true);
      const text=node('input');text.readOnly=true;text.value=path;text.style.width='100%';
      get('fileReport').append(text);text.focus();text.select();
    }
  }
  const hidden=get('filesHidden'),places=get('filePlaces');
  const showHidden=()=>hidden.getAttribute('aria-pressed')==='true';
  const currentPlace=()=>({client,folder});
  function samePlace(place){
    return place.client===client&&place.folder===folder;
  }
  function sync(){
    const ready=!!directory&&!reading;
    const shots=!!locationSpec?.shots;
    const root=client.scope;
    const here=ready?directory.Path:'';
    get('parentFolder').disabled=!ready||!(shots||root?.parent||folder||!root);
    get('copyFolder').disabled=!ready;
    get('pickDirectory').disabled=!!reading;
    get('reloadFiles').disabled=!!reading;
    search.disabled=!ready;
    uploadButton.hidden=!!choice||!!directory?.ReadOnly;
    uploadButton.disabled=!ready||!!queue||!preview.hidden;
    places.hidden=!preview.hidden;
    get('filesProject').hidden=get('filesScreenshots').hidden=!context?.path;
    get('filesProject').title=projectPath||'';
    get('filesProject').setAttribute('aria-pressed',String(!!here&&here===projectPath&&!shots));
    get('filesScreenshots').setAttribute('aria-pressed',String(shots));
    get('filesHome').setAttribute('aria-pressed',String(!!here&&here===root?.home));
    const windows=hostPath.windows(directory?.Path);
    set('driveLabel',windows?'磁盘':'外接盘');
    get('filesVolumes').setAttribute('aria-pressed',String(!windows&&!!here&&here===root?.volumes));
    get('filesScreenshots').disabled=!!choice;
    hidden.disabled=shots||!!reading;
    hidden.title=showHidden()?'不显示隐藏文件':'显示隐藏文件';
    hidden.setAttribute('aria-label',hidden.title);
    get('uploadChoice').hidden=!choice;
    get('confirmUpload').disabled=!ready||!!directory?.ReadOnly;
    if(choice){
      set('choiceLabel',choice.files.length===1?choice.files[0].name:choice.files.length+' 个文件');
      set('choicePath',here||'请选择文件夹');
      get('choicePath').title=here;
      get('choicePath').scrollLeft=get('choicePath').scrollWidth;
    }
    get('fileFoot').hidden=!!choice;
    set('fileHint',shots?'终端粘贴的截图':directory?.ReadOnly?'安装包目录 · 只读':
      (touchMode?'':'粘贴或拖放上传 · ')+'单个上传 ≤ '+limits.upload/MiB+' MiB');
    for(const id of ['homeFiles','browseFiles'])get(id).classList.toggle('transferring',!!queue);
  }
  function breadcrumbs(){
    crumbs.replaceChildren();
    function add(label,at){
      if(crumbs.childElementCount)crumbs.append(icon('right'));
      const b=btn(label,()=>browse(at));
      b.append(node('span',label,'clip'));crumbs.append(b);
    }
    if(client.scope){
      for(const item of client.scope.crumbs)add(item.name,{path:item.path});
      if(locationSpec.shots)add('截图',locationSpec);
    }else{
      add('Amber',{share:''});
      let path='';
      for(const part of folder.split('/').filter(Boolean)){
        path=child(path,part);add(part,{share:path});
      }
    }
    crumbs.scrollLeft=crumbs.scrollWidth;
  }
  function empty(text){
    const el=node('div','','fileEmpty');el.append(icon('folder'),node('span',text));list.replaceChildren(el);
    return el;
  }
  // Retain only a position, never old directory handles or file actions.
  function listPosition(){
    if(!directory||list.hidden)return null;
    const box=list.getBoundingClientRect();
    const row=document.elementFromPoint(box.left+box.width/2,box.top+6)?.closest('.fileEntry');
    return {path:directory.Path,query:search.value,top:list.scrollTop,
      count:list.querySelectorAll('.fileEntry').length,
      name:row?.dataset.name,offset:row?row.getBoundingClientRect().top-box.top:0};
  }
  async function browse(at,position=listPosition()){
    reading?.abort();hidePreview();
    const req=reading=new AbortController();
    const timeout=setTimeout(()=>req.abort('timeout'),20000);
    if(!queue)report();
    const previous=position?.path??directory?.Path;
    locationSpec=at;directory=null;
    crumbs.replaceChildren();set('fileCount','');
    empty('正在读取目录…');sync();
    try{
      const result=at.path?await projectFiles.list(at.path,!!at.shots,showHidden(),req.signal):
        {client:fileTransfer,folder:at.share,data:await fileTransfer.list(at.share,req.signal)};
      if(reading!==req||!panel.open)return;
      client=result.client;folder=result.folder;directory=result.data;
      if(client.scope&&at.path===context?.path)projectPath=client.scope.path;
      if(client.scope)locationSpec={path:client.scope.path,shots:!!at.shots};
      if(directory.Path!==previous)search.value='';
      directory.Files.sort((a,b)=>{
        if((a.Size<0)!==(b.Size<0))return a.Size<0?-1:1;
        if(at.shots)return collate.compare(b.Name,a.Name);
        if(!client.scope&&!folder&&(a.Name===packages||b.Name===packages))return a.Name===packages?-1:1;
        return collate.compare(a.Name,b.Name)*(!client.scope&&folder===packages?-1:1);
      });
      breadcrumbs();renderFiles(position);
    }catch(e){
      if(reading!==req||!panel.open)return;
      const el=empty(req.signal.aborted?'读取超时，请检查网络':e.message||'读取失败');
      const retry=btn('重新读取',()=>browse(at,position),'refresh');retry.append('重试');el.append(retry);
      set('fileCount','读取失败');
    }finally{clearTimeout(timeout);if(reading===req){reading=null;sync()}}
  }
  function download(name){
    const a=downloadAnchor(client.download(folder,name),name);
    a.title='下载';a.setAttribute('aria-label','下载 '+name);a.append(icon('download'));return a;
  }
  function entry({Name:name,Size:bytes}){
    const row=node('div','','fileEntry'),actions=node('div','','fileActions');
    row.dataset.name=name;
    const isDir=bytes<0,ext=name.split('.').pop().toLowerCase();
    const type=isDir?'folder':ext==='apk'?'package':ext==='pdf'?'pdf':
      ['png','jpg','jpeg','gif','webp','avif'].includes(ext)?'image':'file';
    const text=/^(txt|md|mdx|log|json[c5l]?|csv|tsv|toml|ya?ml|[cm]?[jt]sx?|go|mod|sum|rs|pyi?|kts?|java|swift|dart|sh|zsh|bash|fish|html?|css|scss|xml|svg|sql|ini|conf|cfg|c|h|hpp|cpp|cc|rb|lua|php|vue|svelte|diff|patch|proto|gradle|properties|gitignore|gitattributes|dockerignore|editorconfig|zshrc|bashrc)$/i.test(ext)
      ||/^(makefile|dockerfile|readme|license|\.env)(\..+)?$/i.test(name);
    const canPreview=type==='image'&&bytes<=limits.image||text&&bytes<=limits.text;
    const path=projectFiles.join(directory.Path,name);
    const next=client.scope?{path}:{share:child(folder,name)};
    let label;
    if(isDir)label=btn(name,()=>browse(next));
    else if(client.scope&&['eda','model','html'].includes(window.amberReview?.kind(name))){
      const root=directory.Path;
      label=btn('预览 '+name,()=>window.amberReview.open(root,name,true));
    }else if(type==='pdf'){
      label=node('a');label.href=client.pdf(folder,name);label.target='_blank';label.rel='noopener noreferrer';label.title='在浏览器中打开 PDF';
    }else if(canPreview)label=btn('预览 '+name,()=>showPreview(name,type));
    else label=node('div');
    label.className='fileLabel '+type;
    const meta=node('span','','fileMeta'),title=node('span',name,'clip');title.title=name;
    const stamp=locationSpec.shots&&name.match(/^screenshot-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-([a-z0-9]{4})/i);
    if(stamp)title.textContent=stamp[2]+' 月 '+stamp[3]+' 日  '+stamp.slice(4,7).join(':')+'  ·  '+stamp[7];
    meta.append(title);
    if(!isDir)meta.append(node('small',size(bytes)));
    else if(!client.scope&&!folder&&name===packages)meta.append(node('small','只读'));
    label.append(icon(type==='pdf'?'file':type),meta);
    const copyButton=btn('复制路径',()=>copy(path,copyButton),'copy');
    copyButton.setAttribute('aria-label','复制路径 '+name);
    actions.append(copyButton);
    if(isDir){
      const nextButton=btn('进入 '+name,()=>browse(next),'right');nextButton.className='nextFolder';actions.append(nextButton);
    }else actions.append(download(name));
    row.append(label,actions);return row;
  }
  function renderFiles(position){
    if(!directory)return;
    if(!position||position.path!==directory.Path||position.query!==search.value)position=null;
    const query=search.value.trim().toLocaleLowerCase();
    const matches=directory.Files.filter(item=>(!choice||item.Size<0)&&item.Name.toLocaleLowerCase().includes(query));
    set('fileCount',(query?matches.length+' / ':'')+directory.Files.length+' 项');
    if(!matches.length){empty(query?'没有匹配的文件':choice?'没有子目录，可直接上传到这里':locationSpec.shots?'工作区还没有截图':'此目录为空');return}
    // Large folders and searches should not construct thousands of SVGs.
    list.replaceChildren();
    let offset=0;
    const more=btn('显示更多文件',()=>appendPage());
    more.className='moreFiles';
    function appendPage(count=100){
      const page=matches.slice(offset,offset+count);
      offset+=page.length;
      more.remove();list.append(...page.map(entry));
      if(offset<matches.length){more.textContent='显示更多 · 剩余 '+(matches.length-offset)+' 项';list.append(more)}
    }
    appendPage(Math.max(100,position?.count||0));
    list.scrollTop=position?.top||0;
    if(position?.name&&position.top){
      const row=Array.from(list.children).find(el=>el.dataset.name===position.name);
      if(row)list.scrollTop+=row.getBoundingClientRect().top-list.getBoundingClientRect().top-position.offset;
    }
  }
  function hidePreview(){
    viewing?.abort();viewing=null;
    if(objectURL)URL.revokeObjectURL(objectURL);
    objectURL=null;preview.replaceChildren();preview.hidden=true;list.hidden=false;
    get('fileNav').hidden=false;sync();
  }
  async function showPreview(name,type){
    hidePreview();
    const req=viewing=new AbortController(),head=node('div','','previewHead'),save=download(name);
    save.append('下载');head.append(btn('返回列表',hidePreview,'left'),node('span',name,'clip'),save);
    const state=node('p','正在载入…');preview.append(head,state);
    preview.hidden=false;preview.scrollTop=0;list.hidden=true;get('fileNav').hidden=true;sync();
    try{
      const data=await client.preview(folder,name,type,req.signal);
      if(viewing!==req)return;
      if(data===null){state.textContent='文件过大，请下载后查看';return}
      if(type==='image'){
        const img=node('img');img.alt=name;
        img.onerror=()=>img.replaceWith(node('p','图片无法预览，请下载后查看'));
        img.src=objectURL=URL.createObjectURL(data);state.replaceWith(img);
      }else state.replaceWith(node('pre',data));
    }catch(e){if(!req.signal.aborted)state.textContent=e.message}
  }
  // Picking a file and choosing where to put it are distinct actions.
  // Both the file panel and terminal attachment picker use this same view.
  function choose(files,external=false){
    if(choice||queue||!panel.open)return Promise.resolve(null);
    return new Promise(resolve=>{
      choice={files,external,resolve,position:listPosition()};
      search.value='';report();renderFiles();sync();
    });
  }
  function finishChoice(accepted){
    if(!choice)return;
    const {external,resolve,position}=choice;
    const place=accepted?currentPlace():null;
    choice=null;
    if(external&&panel.open){
      // Restore desktop input before the upload starts. The dialog's
      // asynchronous close event can otherwise lose the very next key.
      panel.close();focus();
    }
    else if(panel.open){
      if(position&&position.path===directory?.Path)search.value=position.query;
      sync();renderFiles(position);
    }
    resolve(place);
  }
  get('confirmUpload').onclick=()=>finishChoice(true);
  get('declineUpload').onclick=()=>finishChoice(false);
  async function enqueue(files,pasted=false){
    if(!files.length||uploadButton.disabled||uploadButton.hidden)return;
    const place=await choose(files);
    if(!place)return;
    const at=locationSpec,job=queue=new AbortController(),failed=[];
    let sent=0;
    report();get('uploadStatus').hidden=false;sync();
    for(const [i,file] of files.entries()){
      if(job.signal.aborted)break;
      set('uploadLabel',(i+1)+' / '+files.length+'　'+file.name);
      function progress(bytes){
        const percent=Math.min(100,Math.round(bytes*100/Math.max(1,file.size)));
        get('uploadProgress').value=percent;set('uploadPercent',percent+'%');
      }
      progress(0);
      try{
        await place.client.upload(file,place.folder,job.signal,progress,pasted?fileAttachments.clipboardName(file):file.name);
        sent++;
      }catch(e){if(!job.signal.aborted)failed.push(file.name+' · '+e.message)}
    }
    get('uploadStatus').hidden=true;
    if(panel.open&&samePlace(place)&&!reading&&preview.hidden)await browse(at);
    queue=null;sync();
    const message=(job.signal.aborted?'已取消队列，':'')+'已上传 '+sent+' / '+files.length+' 个文件'+(failed.length?'\n'+failed.join('\n'):'');
    if(panel.open&&sameLocation(at,locationSpec))report(message,!!failed.length||job.signal.aborted);
    else warn(message.slice(0,200));
  }
  function sameLocation(a,b){return a?.path===b?.path&&a?.share===b?.share&&a?.shots===b?.shots}
  uploadButton.onclick=()=>{picker.value='';picker.click()};
  picker.onchange=()=>enqueue([...picker.files]);
  get('cancelUpload').onclick=()=>queue?.abort();
  panel.ondragover=e=>{
    if(!e.dataTransfer.types.includes('Files'))return;
    e.preventDefault();
    const allowed=!uploadButton.disabled&&!uploadButton.hidden;
    e.dataTransfer.dropEffect=allowed?'copy':'none';panel.classList.toggle('dragging',allowed);
  };
  panel.ondragleave=e=>{if(!panel.contains(e.relatedTarget))panel.classList.remove('dragging')};
  function receive(e){
    const data=e.clipboardData||e.dataTransfer;
    if(e.type==='paste'&&!data?.types.includes('Files')&&!data?.files.length)return;
    e.preventDefault();panel.classList.remove('dragging');
    if(choice)return report('请先完成当前目录选择',true);
    if(uploadButton.hidden)return report('当前目录只读',true);
    if(uploadButton.disabled)return report('暂时无法上传，请返回目录或等待当前任务完成',true);
    try{enqueue(fileAttachments.transferred(data),e.type==='paste')}catch(err){report(err.message,true)}
  }
  panel.ondrop=panel.onpaste=receive;
  function open(ctx){
    closeDrawer();active?.frame.contentWindow.closeTerminalEditor?.();
    context=ctx;projectPath=ctx?.path;
    client=fileTransfer;directory=null;folder='';search.value='';
    hidden.setAttribute('aria-pressed','false');
    panel.showModal();
    browse(ctx?.path?{path:ctx.path}:{share:''});
  }
  get('homeFiles').onclick=get('browseFiles').onclick=()=>open(fileContext());
  get('closeFiles').onclick=()=>panel.close();
  panel.oncancel=e=>{
    if(!preview.hidden){e.preventDefault();hidePreview()}
    else if(choice){e.preventDefault();finishChoice(false)}
    else if(document.body.classList.contains('fileStart'))e.preventDefault();
  };
  panel.onclose=()=>{
    if(panel.open)return;
    reading?.abort();reading=null;finishChoice(false);hidePreview();focus();
    if(document.body.classList.contains('fileStart')){
      document.body.classList.remove('fileStart');
      history.replaceState(null,'','/');
      const close=get('closeFiles');
      close.title='关闭文件';close.setAttribute('aria-label',close.title);close.replaceChildren(icon('close'));
      render();refresh();
    }
  };
  get('parentFolder').onclick=()=>{
    if(client.scope)return browse({path:locationSpec.shots?client.scope.path:client.scope.parent});
    browse(folder?{share:folder.split('/').slice(0,-1).join('/')}:{path:'~'});
  };
  get('filesProject').onclick=()=>browse({path:context.path});
  get('filesScreenshots').onclick=()=>browse({path:context.path,shots:true});
  get('filesHome').onclick=()=>browse({path:'~'});
  get('filesVolumes').onclick=()=>{
    if(hostPath.windows(directory?.Path))folderPicker.open('~',path=>browse({path}));
    else browse({path:'@volumes'});
  };
  hidden.onclick=()=>{
    hidden.setAttribute('aria-pressed',String(!showHidden()));
    if(!client.scope&&directory&&!directory.ReadOnly)browse({path:directory.Path});
    else browse(locationSpec);
  };
  get('copyFolder').onclick=()=>copy(directory.Path,get('copyFolder'));
  get('pickDirectory').onclick=()=>folderPicker.open(client.scope?.path||directory?.Path||'~',path=>browse({path}));
  get('reloadFiles').onclick=()=>browse(locationSpec);
  search.oninput=()=>renderFiles();
  if(fileStart){
    const close=get('closeFiles');
    close.title='进入工作区';close.setAttribute('aria-label',close.title);close.replaceChildren(icon('monitor'));
    open(null);
  }
  return {
    openFolder:path=>open({path}),
    atStandaloneRoot:()=>document.body.classList.contains('fileStart')&&preview.hidden&&!choice,
    navigate(files){
      if(files&&!panel.open)open(fileContext());
      else if(!files&&panel.open&&!choice)panel.close();
      return true;
    },
    async chooseUpload(ctx,files,signal){
      if(signal.aborted||document.querySelector('dialog[open]')||queue||choice)throw Error('请关闭当前面板或等待上传完成');
      open(ctx);
      const stop=()=>finishChoice(false);
      signal.addEventListener('abort',stop,{once:true});
      try{return await choose(files,true)}
      finally{signal.removeEventListener('abort',stop)}
    }
  };
})();
