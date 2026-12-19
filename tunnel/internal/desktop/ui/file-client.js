'use strict';

// Keep downloads in the top-level browsing context. Both the file browser
// and terminal use the native download handler, without buffering the file.
function downloadAnchor(url,name){
  const a=document.createElement('a');
  a.href=url;a.download=name;
  return a;
}

// The service and the device showing the Web UI can use different path
// separators. Only remote absolute paths use the remote convention.
// Protocol fields such as ".amber/screenshots" always use forward slashes.
const hostPath=(()=>{
  const windows=p=>typeof p==='string'&&/^[A-Za-z]:[\\/]/.test(p);
  const slash=p=>windows(p)?p.replaceAll('\\','/'):p;
  const native=p=>windows(p)?p.replaceAll('/','\\'):p;
  const leaf=p=>slash(p).split('/').pop()||(windows(p)?p.slice(0,2):'/');
  function join(root,name){
    const base=slash(root).replace(/\/$/,'');
    return native(base+'/'+name);
  }
  function inside(root,path){
    const prefix=slash(root).replace(/\/$/,'')+'/';
    const full=slash(path);
    if(!full.startsWith(prefix))return false;
    const name=full.slice(prefix.length);
    return name&&name!=='.'&&name!=='..'&&!/[\\/]/.test(name);
  }
  function quote(path){
    if(typeof path!=='string'||/[\x00-\x1f\x7f]/.test(path))throw Error('附件路径无效');
    if(windows(path)){
      // PowerShell treats a pair of single quotes as one literal apostrophe.
      const value=native(path);
      return /^[a-zA-Z]:[\\a-zA-Z0-9_.-]+$/.test(value)?value:"'"+value.replace(/['‘’‚‛]/gu,c=>c+c)+"'";
    }
    if(!path.startsWith('/'))throw Error('附件路径无效');
    return /^[a-zA-Z0-9_./-]+$/.test(path)?path:"'"+path.replaceAll("'","'\\''")+"'";
  }
  return {windows,slash,native,leaf,join,inside,quote};
})();

// One immutable client per opened directory. A queued operation keeps
// the same directory handle even while the user navigates elsewhere.
function transferClient(scope=null){
  const MiB=1024*1024,limits={upload:512*MiB,image:20*MiB,text:MiB};
  const url=(op,folder,name)=>{
    const params=new URLSearchParams({folder});
    if(scope)params.set('project',scope.token);
    if(name!==undefined)params.set('name',name);
    return '/'+op+'?'+params;
  };
  const download=(folder,name)=>url('download',folder,name);
  const pdf=(folder,name)=>url('pdf',folder,name);
  let root;
  async function list(folder,signal){
    const res=await fetch(url('files',folder),{method:'POST',signal});
    if(!res.ok)throw Error((await res.text()).trim()||'读取共享目录失败');
    const data=await res.json();
    if(!folder)root=data.Path;
    return data;
  }
  // Only explicit previews buffer a body. A null result means the file is
  // available for download but too large to decode safely in a preview.
  async function preview(folder,name,type,signal){
    const res=await fetch(download(folder,name),{signal});
    if(!res.ok)throw Error((await res.text()).trim()||'无法读取文件');
    const bytes=Number(res.headers.get('Content-Length'));
    if(!res.headers.has('Content-Length')||!Number.isSafeInteger(bytes)||bytes<0||bytes>(type==='image'?limits.image:limits.text)){
      await res.body?.cancel();return null;
    }
    return type==='image'?res.blob():res.text();
  }
  async function sharedImage(path,signal){
    path=hostPath.slash(path);
    const alias='~/Amber/';
    if(!path.startsWith(alias)&&!root)await list('',signal);
    const prefix=path.startsWith(alias)?alias:hostPath.slash(root)+'/';
    if(!path.startsWith(prefix))throw Error('只支持 Amber 共享目录内的图片');
    const parts=path.slice(prefix.length).split('/'),name=parts.pop(),folder=parts.join('/');
    return {name,url:download(folder,name),blob:await preview(folder,name,'image',signal)};
  }
  function upload(file,at='',signal,onProgress,name=file.name,mode='selected'){
    return new Promise((resolve,reject)=>{
      if(file.size>limits.upload)return reject(Error('单个文件不能超过 '+limits.upload/MiB+' MiB'));
      const xhr=new XMLHttpRequest();
      xhr.open('POST',url('upload',at,name));
      xhr.setRequestHeader('Content-Type','application/octet-stream');
      if(scope)xhr.setRequestHeader('X-Amber-Upload',mode);
      const abort=()=>xhr.abort();
      if(signal?.aborted)return reject(Error('已取消上传'));
      signal?.addEventListener('abort',abort,{once:true});
      xhr.onloadend=()=>signal?.removeEventListener('abort',abort);
      xhr.upload.onprogress=e=>onProgress?.(e.loaded);
      xhr.onload=()=>{
        if(xhr.status!==200)return reject(Object.assign(Error(xhr.responseText.trim()||'上传失败'),{status:xhr.status}));
        try{resolve(JSON.parse(xhr.responseText).path)}catch{reject(Error('未收到文件路径'))}
      };
      xhr.onerror=()=>reject(Error('网络中断，请检查目录后重试'));
      xhr.onabort=()=>reject(Error('已取消上传'));
      xhr.send(file);
    });
  }
  return {scope,limits,list,download,pdf,upload,preview,sharedImage};
}
// Keep direct /?files bookmarks and older shared-image links working.
const fileTransfer=transferClient();
const projectFiles=(()=>{
  const screenshots='.amber/screenshots';
  const join=hostPath.join;
  async function request(path,options,signal){
    const res=await fetch('/workspace/files',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({path,...options}),signal});
    if(!res.ok)throw Error((await res.text()).trim()||'无法打开目录');
    const {token,path:root,home,parent,crumbs,volumes,files}=await res.json();
    if(!token||!root)throw Error('请刷新页面后重新打开文件');
    const client=transferClient({token,path:root,home,parent,crumbs,volumes});
    const folder=options.screenshots?screenshots:'';
    return {client,folder,data:{Path:folder?join(root,folder):root,ReadOnly:!!folder,Files:files}};
  }
  return {
    screenshots,join,
    bind:(path,signal)=>request(path,{},signal),
    list:(path,shots,hidden,signal)=>request(path,{list:true,screenshots:shots,hidden},signal)
  };
})();

// Clipboard, drop and attachment picker share one naming and conflict policy.
// Never resolve terminal attachment destinations from the file panel's state.
const fileAttachments=(()=>{
  const isScreenshot=file=>/^image\/(png|jpeg|webp|gif)$/i.test(file.type);
  // Copy File handles synchronously. Clipboard and drag data stores are
  // protected once the original event returns. Never interpret a filename
  // from text/plain or text/uri-list as a local file.
  function transferred(data){
    if(!data)return [];
    const items=Array.from(data.items||[]).filter(item=>item.kind==='file');
    if(items.some(item=>item.webkitGetAsEntry?.()?.isDirectory))throw Error('不支持目录，请选择文件');
    const files=Array.from(data.files||[]);
    if(!files.length)for(const item of items){
      const file=item.getAsFile();
      if(file)files.push(file);
    }
    if(!files.length&&(items.length||data.types?.includes('Files')))throw Error('浏览器未提供文件，请拖放或选择附件');
    return files;
  }
  function uniqueName(name){
    const suffix=Array.from(crypto.getRandomValues(new Uint8Array(5)),n=>n.toString(16).padStart(2,'0')).join('');
    const dot=name.lastIndexOf('.');
    return dot>0?name.slice(0,dot)+'-'+suffix+name.slice(dot):name+'-'+suffix;
  }
  function clipboardName(file){
    if(file.type.startsWith('image/')&&(!file.name||/^(image|blob|pasted image)(\.(png|jpe?g|webp|gif))?$/i.test(file.name))){
      const ext=({'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'})[file.type];
      if(ext)return uniqueName('screenshot-'+new Date().toISOString().slice(0,10)+'.'+ext);
    }
    return file.name;
  }
  async function attachment(file,signal,progress,place){
    if(place?.client.scope){
      if(place.folder===projectFiles.screenshots){
        return place.client.upload(file,place.folder,signal,progress,'','screenshot');
      }
      return place.client.upload(file,place.folder,signal,progress,file.name);
    }
    const destination=place?.folder||'';
    const name=clipboardName(file);
    try{return await fileTransfer.upload(file,destination,signal,progress,name)}
    catch(e){
      // A 409 is an explicit refusal before publication. Never retry an
      // ambiguous network error or point the terminal at an older file.
      if(e.status!==409||signal?.aborted)throw e;
      return fileTransfer.upload(file,destination,signal,progress,uniqueName(name));
    }
  }
  return {transferred,clipboardName,isScreenshot,attachment};
})();

const directoryClient=(()=>{
  async function request(data,signal){
    const response=await fetch('/workspace/directories',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
      signal:signal||AbortSignal.timeout(15000)
    });
    if(!response.ok)throw Error((await response.text()).trim()||'目录不可用');
    return response.json();
  }
  return {
    list:(path,hidden,signal)=>request({op:'list',path,hidden},signal),
    check:(path,signal)=>request({op:'check',path},signal),
    create:(path,name,signal)=>request({op:'create',path,name},signal)
  };
})();
