'use strict';
// Workspace metadata lives in this browser. Keep HC's own labels, process
// directories independent of it. File navigation never rebinds a workspace.
function workspaceCatalog(saved){
  const dirs=new Map(Object.entries(saved.folders||{}).filter(([,p])=>typeof p==='string'&&p));
  const store=()=>{saved.folders=Object.fromEntries(dirs)};
  return {
    names:()=>[...new Set([...saved.groups,...dirs.keys()])],
    local:name=>saved.groups.includes(name),
    directory:name=>dirs.get(name)||'',
    save(old,name,path){
      if(!old)saved.groups.push(name);
      else if(old!==name){
        saved.groups=saved.groups.map(n=>n===old?name:n);
        if(saved.expanded)saved.expanded=saved.expanded.map(n=>n===old?name:n);
        for(const p of Object.values(saved.prefs))if(p.group===old)p.group=name;
        if(saved.space===old)saved.space=name;
        dirs.delete(old);
      }
      if(path)dirs.set(name,path);else dirs.delete(name);
      store();
    },
    remove(name){
      saved.groups=saved.groups.filter(n=>n!==name);
      if(saved.expanded)saved.expanded=saved.expanded.filter(n=>n!==name);
      for(const p of Object.values(saved.prefs))if(p.group===name)p.group='默认';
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
function startDirectory(name){
  // Old workspaces with no explicit path keep their previous default.
  return spaces.directory(name)||(name==='默认'?'':rows.find(t=>group(t)===name)?.Folder||'');
}
function newTab(space='默认',split=null){
  if(!loaded)return;
  modal(!split?'新建终端':split.side==='right'?'向右新建终端':'向下新建终端','启动',async()=>{
    const chosen=workspace.value;
    let path=folder.value.trim();
    if(path&&(path===spaces.directory(chosen)||path.startsWith('~')))path=(await directoryClient.check(path)).path;
    if(split&&(paneSpace(split.key)!==chosen||!layout.open.includes(split.key)||
       panes.members(split.key).length>=terminalPanes.max))throw Error('原分屏已改变，请重新选择窗格');
    const t=await api({op:'new',program:program.value,folder:path});
    revision++;layout.prefs[id(t)]={group:chosen};
    if(!find(id(t)))rows.push(t);
    if(!split||!joinPane(id(t),split.key,split.side))openTab(t);
    queueRefresh();
  });
  const program=field('程序','shell',['shell','codex','claude']);
  const workspace=field('工作区',space,groups());
  if(split)workspace.disabled=true;
  const folder=pathField('起始目录',split&&find(split.key)?.Folder||startDirectory(space),'留空使用默认目录');
  workspace.onchange=()=>{folder.value=startDirectory(workspace.value);folder.removeAttribute('title')};
}
function editGroup(old,moveKey){
  const fixed=old&&!spaces.local(old);
  modal(old?'工作区设置':'新建工作区',moveKey?'创建并移入':old?'保存':'创建',async()=>{
    const requested=folder.value.trim();
    const path=requested?(await directoryClient.check(requested)).path:'';
    const name=fixed?old:input.value.trim()||leaf(path);
    if(!name||name.length>60)throw Error('请输入 1 至 60 个字符的工作区名称');
    if(name!==old&&groups().includes(name))throw Error('工作区名称已存在，请换个名字');
    if(moveKey&&!find(moveKey))throw Error('原终端已经结束');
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
  if(old&&!fixed){
    const remove=btn('移除工作区',()=>removeWorkspace(old));
    remove.id='removeWorkspace';remove.append('移除工作区…');fields.append(remove);
  }
  if(!touchMode&&!fixed)input.focus();
}
function removeWorkspace(name){
  modal('移除「'+name+'」？','移除工作区',()=>{
    spaces.remove(name);persist();render();revealCurrentTab();
  },true);
  fields.append(node('p','终端会移回默认工作区并继续运行。电脑上的文件夹和文件都会保留。'));
  get('cancel').focus();
}

// An explicit workspace binding wins. A child process changing its cwd
// must not redirect the next screenshot. Ambiguous home views never pick
// an arbitrary terminal from a different project.
function fileContext(who=current){
  const t=find(who),name=t?group(t):workspace();
  let path=spaces.directory(name);
  const start=record=>record.StartFolder||record.Folder||'';
  if(!path&&t)path=start(t);
  if(!path&&!t){
    const dirs=new Set(rows.filter(row=>group(row)===name).map(start).filter(Boolean));
    if(dirs.size===1)path=[...dirs][0];
  }
  return {name,path};
}
function sameFileContext(who,context){
  if(!find(who))return false;
  const live=fileContext(who);
  return live.name===context.name&&live.path===context.path;
}
