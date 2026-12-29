'use strict';
function workspaceCatalog(saved){
  // The old browser layout remains available for an explicit import or
  // rollback. Never infer a write from a redraw, a reload or a local save.
  let shared=null,problem='',writing=false;
  const dirs=new Map(Object.entries(saved.folders||{}).filter(([,p])=>typeof p==='string'&&p));
  // Associate local paths with shared identities. An offline browser can
  // miss multiple renames, including reuse of the old name.
  function store(){
    saved.folders=Object.fromEntries(dirs);
    if(shared?.ids)saved.folderIds=Object.fromEntries(
      [...dirs.keys()].filter(name=>Object.hasOwn(shared.ids,name)).map(name=>[name,shared.ids[name]]));
  }
  function reconcileFolders(value){
    const names=new Map(Object.entries(value.ids).map(([name,key])=>[key,name]));
    const old=new Map(Object.entries(saved.folderIds||{}));
    const next=new Map();
    for(const [name,path] of dirs){
      if(!old.has(name))next.set(name,path);
    }
    for(const [name,key] of old){
      const renamed=names.get(key);
      if(renamed&&dirs.has(name))next.set(renamed,dirs.get(name));
    }
    dirs.clear();
    for(const [name,path] of next)dirs.set(name,path);
    const before=JSON.stringify(saved.folderIds||{});
    store();
    if(before!==JSON.stringify(saved.folderIds))persist();
  }
  function receive(value,error=''){
    if(error){if(!problem)warn(error);problem=error;return true}
    if(!value)return false;
    const changed=!!problem||!shared||shared.version!==value.version;
    problem='';shared=value;
    if(changed&&value.ids&&dirs.size)reconcileFolders(value);
    return changed;
  }
  async function edit(change,version=shared?.version){
    if(problem)throw Error(problem);
    if(!shared)return;
    if(writing)throw Error('正在同步，请稍后再试');
    writing=true;
    try{
      const value=await api({op:'workspaces',edit:{...change,version}});
      revision++;
      if(value.version>=shared.version)receive(value);
    }finally{
      writing=false;
      queueRefresh(40);
    }
  }
  function legacy(){
    const names=new Set(saved.groups.filter(n=>n&&n!=='默认'));
    const existing=new Set(rows.map(t=>t.Group));
    const members={};
    for(const t of rows){
      const k=id(t),name=saved.prefs[k]?.group;
      if(!name||shared.members[k]||name===(t.Group||'默认'))continue;
      members[k]=name;
      if(name!=='默认'&&!existing.has(name))names.add(name);
    }
    return {names:[...names].filter(n=>!shared.names.includes(n)),members};
  }
  function importable(){
    if(!shared||saved.importedGroups||(!saved.groups.length&&!Object.keys(saved.prefs).length))return false;
    const old=legacy();
    return old.names.length>0||Object.keys(old.members).length>0;
  }
  function importGroups(){
    const old=legacy(),version=shared.version;
    modal('导入本机分组','导入',async()=>{
      await edit({kind:'import',...old},version);
      saved.importedGroups=true;persist();panes.reconcile(paneSpace);render();
    });
    fields.append(node('p','将新增 '+old.names.length+' 个工作区，补充 '+Object.keys(old.members).length+' 个终端的分组。已分组的终端保持不变。'),
      node('p','所有连接此服务器的设备都能看到分组。目录和终端别名留在此浏览器。','fieldHint'));
    if(old.names.length)fields.append(node('p',old.names.join('、'),'fieldHint'));
    const skip=btn('保留服务器分组',()=>{saved.importedGroups=true;persist();dialog.close();render()});
    skip.append('保留服务器分组，不再提示');fields.append(skip);
  }
  return {
    receive,edit,importable,importGroups,
    clear(){shared=null;problem=''},
    get shared(){return shared},
    get problem(){return problem},
    group:t=>(shared?shared.members[id(t)]:saved.prefs[id(t)]?.group)||t.Group||'默认',
    names:()=>shared?shared.names:[...new Set([...saved.groups,...dirs.keys()])],
    local:name=>(shared?.names||saved.groups).includes(name),
    directory:name=>dirs.get(name)||'',
    save(old,name,path){
      if(!old){if(!shared)saved.groups.push(name)}
      else if(old!==name){
        if(!shared)saved.groups=saved.groups.map(n=>n===old?name:n);
        if(saved.expanded)saved.expanded=saved.expanded.map(n=>n===old?name:n);
        if(!shared)for(const p of Object.values(saved.prefs))if(p.group===old)p.group=name;
        if(saved.space===old)saved.space=name;
        dirs.delete(old);
      }
      if(path)dirs.set(name,path);else dirs.delete(name);
      store();
    },
    remove(name){
      if(!shared)saved.groups=saved.groups.filter(n=>n!==name);
      if(saved.expanded)saved.expanded=saved.expanded.filter(n=>n!==name);
      if(!shared)for(const p of Object.values(saved.prefs))if(p.group===name)p.group='默认';
      if(saved.space===name)saved.space='默认';
      dirs.delete(name);store();
    }
  };
}
function pathField(title,value,placeholder,onPick){
  const label=node('label',title);
  label.htmlFor='workspacePath';
  const row=node('div','','pathField'),input=node('input');
  input.id=label.htmlFor;input.value=value;input.placeholder=placeholder;
  input.spellcheck=false;input.autocomplete='off';input.autocapitalize='none';
  const browse=btn('浏览文件夹',()=>folderPicker.open(input.value.trim(),(path,compact)=>{
    input.value=compact;input.title=path;input.scrollLeft=input.scrollWidth;onPick?.(path);
  }),'folder');
  input.oninput=()=>input.removeAttribute('title');
  browse.id='browseDirectory';browse.setAttribute('aria-haspopup','dialog');browse.append('浏览');
  row.append(input,browse);fields.append(label,row);
  return input;
}
// Use the launch directory for both file operations and new terminals.
// A foreground shell can change cwd without moving the workspace.
function startDirectory(name,who=current){
  const bound=spaces.directory(name);
  if(bound)return bound;
  const start=t=>t.StartFolder||t.Folder||'';
  const selected=find(who);
  if(selected&&group(selected)===name)return start(selected);
  if(name==='默认'&&workspace()!==name)return '';
  const dirs=new Set(rows.filter(t=>group(t)===name).map(start).filter(Boolean));
  return dirs.size===1?[...dirs][0]:'';
}
function newTab(space='默认',split=null){
  if(!loaded)return;
  modal(!split?'新建终端':split.side==='right'?'向右新建终端':'向下新建终端','启动',async()=>{
    const chosen=workspace.value;
    if(!groups().includes(chosen))throw Error('工作区已变更，请重新选择');
    let path=folder.value.trim();
    if(path&&(path===spaces.directory(chosen)||path.startsWith('~')))path=(await directoryClient.check(path)).path;
    if(split&&(paneSpace(split.key)!==chosen||!layout.open.includes(split.key)||
       panes.members(split.key).length>=terminalPanes.max))throw Error('原分屏已改变，请重新选择窗格');
    const chat=!mode.disabled&&mode.value==='对话';
    const t=await api({op:'new',program:program.value+(chat?'-chat':''),folder:path});
    revision++;
    // A successful HC launch must never be repeated on a metadata conflict.
    if(!spaces.shared)layout.prefs[id(t)]={group:chosen};
    if(!find(id(t)))rows.push(t);
    if(spaces.shared&&chosen!==group(t)){
      try{await spaces.edit({kind:'move',key:id(t),name:chosen})}
      catch{warn('终端已启动，分组未确认，请刷新后检查')}
    }
    if(!split||!joinPane(id(t),split.key,split.side))openTab(t);
    if(chat&&current===id(t))conversation.open(t);
    queueRefresh();
  });
  const program=field('程序','shell',['shell','codex','claude','kimi','agy']);
  const workspace=field('工作区',space,groups());
  const mode=field('打开方式','终端',['终端','对话']);
  program.onchange=()=>{
    mode.disabled=!!split||!['codex','claude','kimi'].includes(program.value);
    mode.parentElement.hidden=mode.disabled;
    mode.value=mode.disabled?'终端':'对话';
  };
  program.onchange();
  if(split)workspace.disabled=true;
  const folder=pathField('起始目录',startDirectory(space,split?.key),'留空使用默认目录');
  workspace.onchange=()=>{folder.value=startDirectory(workspace.value);folder.removeAttribute('title')};
}
function editGroup(old,moveKey){
  const fixed=old&&!spaces.local(old),version=spaces.shared?.version;
  modal(old?'工作区设置':'新建工作区',moveKey?'创建并移入':old?'保存':'创建',async()=>{
    const requested=folder.value.trim();
    const path=requested?(await directoryClient.check(requested)).path:'';
    const name=fixed?old:input.value.trim()||leaf(path);
    if(!name||name.length>60)throw Error('请输入 1 至 60 个字符的工作区名称');
    if(name!==old&&groups().includes(name))throw Error('工作区名称已存在，请换个名字');
    if(moveKey&&!find(moveKey))throw Error('原终端已经结束');
    if(!old)await spaces.edit({kind:'create',name,key:moveKey},version);
    else if(name!==old)await spaces.edit({kind:'rename',old,name},version);
    else if(spaces.shared&&version!==spaces.shared.version)throw Error('工作区已更新，请重新打开设置');
    spaces.save(old,name,path);
    if(moveKey)assignWorkspace(moveKey,name);
    else if(!old)layout.space=name;
    persist();
    if(!old&&!moveKey)home();
    else {render();revealCurrentTab()}
  });
  const input=field('工作区名称',old||'');
  input.id='workspaceName';input.maxLength=60;input.readOnly=!!fixed;
  input.placeholder='选择文件夹后可自动填入';
  const leaf=path=>path==='/'?'根目录':hostPath.leaf(path).slice(0,60);
  let suggested='';
  const folder=pathField('工作目录（可选）',spaces.directory(old),'输入路径或浏览文件夹',path=>{
    if(!old&&(!input.value.trim()||input.value===suggested))input.value=suggested=leaf(path);
  });
  fields.append(node('p','用于启动新终端、浏览文件和保存截图。已有终端的目录保持不变。','fieldHint'));
  if(spaces.shared)fields.append(node('p','工作区名称和分组由服务器共享，起始目录仅在此浏览器保存。','fieldHint'));
  if(old&&!fixed){
    const remove=btn('移除工作区',()=>removeWorkspace(old,version));
    remove.id='removeWorkspace';remove.append('移除工作区…');fields.append(remove);
  }
  if(!touchMode&&!fixed)input.focus();
}
function removeWorkspace(name,version){
  modal('移除「'+name+'」？','移除工作区',async()=>{
    await spaces.edit({kind:'remove',old:name},version);
    spaces.remove(name);persist();render();revealCurrentTab();
  },true);
  fields.append(node('p',(spaces.shared?'所有设备将同步移除此分组。':'')+'终端会移回默认工作区并继续运行。电脑上的文件夹和文件都会保留。'));
  get('cancel').focus();
}

// An explicit workspace binding wins. A child process changing its cwd
// must not redirect the next screenshot. Ambiguous home views never pick
// an arbitrary terminal from a different project.
function fileContext(who=current){
  const t=find(who),name=t?group(t):workspace();
  return {name,path:startDirectory(name,who)};
}
function sameFileContext(who,context){
  if(!find(who))return false;
  const live=fileContext(who);
  return live.name===context.name&&live.path===context.path;
}
