'use strict';
// The picker owns navigation and temporary input only. Choosing a directory
// returns a server path to the caller. Creating a folder is an explicit write.
const folderPicker=(()=>{
  const panel=get('folderPicker'),list=get('folderList'),path=get('folderPath');
  const filter=get('folderFilter'),showHidden=get('showHiddenFolders'),choose=get('chooseFolder');
  const create=get('makeFolder'),name=get('folderName'),message=get('folderMessage');
  const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
  let current,pending,saving=false,pick;
  const hidden=()=>showHidden.getAttribute('aria-pressed')==='true';
  const join=hostPath.join,drives=get('folderDrives');
  const display=dir=>dir.path===dir.home?'~':hostPath.slash(dir.path).startsWith(hostPath.slash(dir.home)+'/')?'~'+dir.path.slice(dir.home.length):dir.path;
  const dirty=()=>!current||path.value!==display(current);
  function report(text='',failed=false){
    message.hidden=!text;message.textContent=text;message.classList.toggle('danger',failed);
  }
  function sync(){
    const busy=!!pending||saving;
    const editing=!create.hidden;
    get('folderParent').disabled=busy||editing||!current?.parent;
    get('folderHome').disabled=saving||editing;
    get('newFolder').disabled=busy||dirty();
    get('closeFolder').disabled=get('createFolder').disabled=get('cancelFolder').disabled=saving;
    get('goFolder').disabled=editing||saving;
    path.disabled=editing||saving;name.disabled=saving;
    list.inert=editing||busy||dirty();
    drives.inert=editing||saving;
    showHidden.disabled=filter.disabled=busy||dirty();
    choose.disabled=busy||editing||(!current&&!path.value);
    choose.textContent=dirty()?'前往目录':'选择此目录';
    const selected=get('selectedPath');
    selected.title=current?.path||'';
    selected.textContent=current?hostPath.leaf(current.path):'';
  }
  function render(){
    const q=filter.value.trim().toLocaleLowerCase();
    const dirs=current.directories.filter(n=>!q||n.toLocaleLowerCase().includes(q));
    const count=current.truncated?'已载入 '+current.directories.length+' 项，可直接输入路径':dirs.length+' 个子文件夹';
    set('folderCount',count);
    const entry=n=>{
      const row=btn(n,()=>browse(join(current.path,n)),'folder');
      row.append(node('span',n,'clip'),icon('right'));return row;
    };
    list.replaceChildren();
    let offset=0;
    const more=btn('显示更多文件夹',append);
    function append(){
      more.remove();
      list.append(...dirs.slice(offset,offset+80).map(entry));
      offset+=80;
      if(offset<dirs.length){
        more.textContent='显示更多 · 还有 '+(dirs.length-offset)+' 个文件夹';
        list.append(more);
      }
    }
    append();
    if(!dirs.length)list.append(node('p',q?'没有匹配的文件夹':'没有可见的子文件夹'));
    list.scrollTop=0;
  }
  function show(data){
    current=data;
    drives.replaceChildren();
    drives.hidden=!data.drives?.length;
    for(const root of data.drives||[]){
      const b=btn('打开 '+root,()=>browse(root),'drive');
      b.append(root.slice(0,2));b.setAttribute('aria-pressed',String(data.path.startsWith(root)));
      drives.append(b);
    }
    current.directories.sort(collator.compare);
    filter.value='';path.value=display(data);path.scrollLeft=path.scrollWidth;
    path.title=data.path;render();sync();
  }
  async function browse(target){
    if(saving)return;
    pending?.abort();
    const req=pending=new AbortController();
    const timeout=setTimeout(()=>req.abort(),15000);
    report();sync();
    set('folderCount','读取中…');
    try{
      const data=await directoryClient.list(target,hidden(),req.signal);
      if(pending===req&&panel.open)show(data);
    }catch(e){
      if(pending!==req||!panel.open)return;
      report(req.signal.aborted?'读取超时，请重试':e.message,true);
      if(current)render();
      else set('folderCount','请检查路径或返回主目录');
    }finally{
      clearTimeout(timeout);if(pending===req){pending=null;sync()}
    }
  }
  function naming(on){
    create.hidden=!on;get('folderTools').hidden=on;name.value='';
    report(on?'文件夹会立即创建在电脑上，取消工作区也会保留。':'');
    sync();if(on)name.focus();
  }
  get('folderPathBar').onsubmit=e=>{e.preventDefault();path.blur();browse(path.value.trim())};
  path.onfocus=()=>path.select();
  path.oninput=()=>{
    pending?.abort();pending=null;report();
    if(current)set('folderCount',current.directories.length+' 个子文件夹');
    sync();
  };
  get('folderParent').onclick=()=>browse(current.parent);
  get('folderHome').onclick=()=>browse('~');
  get('newFolder').onclick=()=>naming(true);
  get('cancelFolder').onclick=()=>naming(false);
  filter.oninput=render;
  showHidden.onclick=()=>{
    showHidden.setAttribute('aria-pressed',String(!hidden()));
    browse(current.path);
  };
  create.onsubmit=async event=>{
    event.preventDefault();
    if(saving||!current)return;
    const folder=name.value.trim();
    if(!folder){report('请填写文件夹名称',true);name.focus();return}
    saving=true;sync();report('正在创建…');
    try{
      const data=await directoryClient.create(current.path,folder);
      naming(false);show(data);report('已创建文件夹');
    }catch(e){
      report(e.name==='TimeoutError'||e.name==='TypeError'?'未收到创建结果，请刷新目录核对。':e.message,true);
    }finally{
      saving=false;sync();
      if(!create.hidden){name.focus();name.select()}
    }
  };
  choose.onclick=()=>{
    if(dirty()){browse(path.value.trim());return}
    const onPick=pick;
    const selected=current.path;
    const label=display(current);
    panel.close();onPick(selected,label);
  };
  get('closeFolder').onclick=()=>panel.close();
  panel.oncancel=e=>{
    if(saving)e.preventDefault();
    else if(!create.hidden){e.preventDefault();naming(false)}
  };
  panel.onclick=e=>{if(e.target===panel&&!saving)panel.close()};
  panel.onclose=()=>{
    if(panel.open)return;
    pending?.abort();pending=pick=current=null;list.replaceChildren();
  };
  function open(start,onPick){
    pick=onPick;current=null;drives.hidden=true;drives.replaceChildren();
    list.replaceChildren();path.value=start||'~';path.title='';filter.value='';
    showHidden.setAttribute('aria-pressed','false');
    naming(false);panel.showModal();browse(start);
  }
  return {open};
})();
