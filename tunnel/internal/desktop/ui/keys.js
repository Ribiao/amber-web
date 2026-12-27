'use strict';
window.keyTools=(()=>{
  const sheet=get('sheet'),body=get('keyBody');
  const compose=get('compose'),draft=get('draftText'),file=get('pickFile');
  const defaults=['ctrl','esc','edit','pad','tab','reply','send'];
  const basic={esc:'Esc',tab:'Tab',reverse:'⇧Tab',ctrl:'Ctrl',alt:'Alt',shift:'Shift',enter:'Enter',back:'⌫',up:'↑',down:'↓',left:'←',right:'→',cancel:'^C',eof:'^D',stop:'^Z',pipe:'|',tilde:'~',Slash:'/'};
  const actions={pad:'方向键面板',reply:'快捷回复',history:'历史',edit:'输入框',paste:'粘贴',clip:'附加文件',send:'发送'};
  const fn={del:'Del',Ins:'Ins',Home:'Home',End:'End',PgUp:'PgUp',PgDn:'PgDn'};
  for(let n=1;n<=12;n++)fn['F'+n]='F'+n;
  const label={...basic,...actions,...fn};
  const inputDefaults={noTap:true,attach:true,double:false,haptic:false,wheelSpeed:1,historySpeed:1,tuiSpeed:1,tuiImmediate:false};
  const config={keys:defaults,custom:[],...inputDefaults,...read('tools',{})};
  for(const key of ['wheelSpeed','historySpeed','tuiSpeed']){
    const value=config[key];
    if(typeof value!=='number'||!Number.isInteger(value*4)||value<.25||value>4)config[key]=inputDefaults[key];
  }
  config.tuiImmediate=config.tuiImmediate===true;
  const defaultReplies=['继续','好的','请先说明原因'];
  const history=new Map(),drafts=new Map();
  let target=null,mods=[false,false,false],lastTap=null,selectFileFor=null;
  const modifiers=['ctrl','alt','shift'];
  const reset=()=>{mods=[false,false,false];lastTap=null};
  const name=k=>label[k]||config.custom.find(c=>c.id===k)?.label||k;
  const online=()=>!!active?.active()&&target===current;
  function keyButton(k,run,compact=false){
    const glyph=compact&&['edit','pad','reply','clip','send'].includes(k)?k:null;
    const b=btn(name(k),run,glyph);
    if(!glyph)b.textContent=name(k);
    b.dataset.code=k;
    b.onmousedown=e=>e.preventDefault();
    return b;
  }
  function mark(){
    for(const b of document.querySelectorAll('#keyBody .live button')){
      const i=modifiers.indexOf(b.dataset.code);
      if(i!==-1)b.setAttribute('aria-pressed',String(mods[i]));
    }
  }
  function sync(k){
    if(k!==target){
      visit++;
      for(const key of history.keys())if(!find(key))history.delete(key);
      if(target&&find(target))drafts.set(target,draft.value);
      for(const key of drafts.keys())if(!find(key))drafts.delete(key);
      target=k;draft.value=drafts.get(k)||'';
      compose.hidden=true;
      if(sheet.open)sheet.close();
      reset();mark();
    }
    get('attach').hidden=!config.attach;
    get('tools').hidden=!target||compose.hidden;
    placeDraft();
    if(active?.active())active.frame.contentWindow.setDraftState?.(!compose.hidden,!!draft.value);
  }
  function placeDraft(){
    if(compose.hidden||!online())return;
    const tools=get('tools'),parent=tools.parentElement,w=parent.clientWidth;
    const body=mounted.size>1&&active.slot.body;
    // The editor remains in the parent document so the IME never has to
    // migrate. Re-anchor only for a different pane or layout, not an IME
    // animation changing the height of a phone's single terminal.
    const area=body&&body.getBoundingClientRect();
    const stamp=area?[w,area.x,area.y,area.width,area.height].join(','):String(w);
    if(!w||tools.dataset.width===stamp)return;
    tools.dataset.width=stamp;
    const rect=parent.getBoundingClientRect();
    const limit=area?Math.max(220,area.width-12):w;
    const center=area?area.left-rect.left+area.width/2:w/2;
    const inset=Math.min(w/2,limit/2+6);
    tools.style.left=Math.max(inset,Math.min(w-inset,center))+'px';
    tools.style.maxWidth=area?limit+'px':'';
    const top=area?area.top-rect.top+area.height*.42:rect.height*.42;
    tools.style.setProperty('--draft-y',Math.round(top)+'px');
  }
  function showDraft(value){
    if(!target)return;
    if(sheet.open)sheet.close();
    compose.hidden=false;
    if(value!==undefined)draft.value=value;
    sync(target);
    draft.focus({preventScroll:true});
    draft.setSelectionRange(draft.value.length,draft.value.length);
  }
  function vibrate(){if(config.haptic)navigator.vibrate?.(12)}
  function sendCode(code,flags=mods){
    if(!online())return warn('终端尚未连接');
    let text='';
    try{text=active.encode(code,flags)}catch{}
    reset();mark();
    if(!text)return warn('此按键暂不支持');
    active.typeText(text);
  }
  function sendDraft(){
    if(!online())return warn('终端尚未连接');
    const text=draft.value;
    if(!text)return sendCode('enter');
    if(/[\x00\x1b]/.test(text)||text.length>65536)return warn('内容过长或含控制字符');
    if(/[\r\n]/.test(text)&&!confirm('包含多行内容，发送可能执行多条命令。继续？'))return;
    const payload=active.bracketed()?'\x1b[200~'+text+'\x1b[201~':text;
    active.typeText(payload+'\r');
    if(text.length<=4096)history.set(target,[text,...(history.get(target)||[]).filter(x=>x!==text)].slice(0,25));
    draft.value='';drafts.delete(target);compose.hidden=true;reset();mark();sync(target);focus();
  }
  async function paste(){
    const who=target,context=fileContext(target);
    if(sheet.open)sheet.close();
    if(navigator.clipboard?.read){
      try{
        const items=await navigator.clipboard.read();
        const images=[];
        for(const item of items){
          const type=item.types.find(t=>/^image\/(png|jpeg|webp|gif)$/.test(t));
          if(type)images.push(new File([await item.getType(type)],'image.png',{type}));
        }
        if(images.length){attach(images,who,null,'clipboard',context);return}
        const text=items.find(item=>item.types.includes('text/plain'));
        if(text){
          const value=await (await text.getType('text/plain')).text();
          if(who===target)showDraft(draft.value+value);
          return;
        }
      }catch{}
    }else if(navigator.clipboard?.readText){
      try{
        const text=await navigator.clipboard.readText();
        if(who===target)showDraft(draft.value+text);
        return;
      }catch{}
    }
    if(who===target){showDraft();warn('长按输入框或使用系统粘贴快捷键')}
  }
  function press(k){
    if(!online())return warn('正在连接终端');
    vibrate();
    const mod=modifiers.indexOf(k);
    if(mod!==-1){mods[mod]=!mods[mod];mark();return}
    if(k==='pad')return pad();
    if(k==='edit')return showDraft();
    if(k==='clip'){selectFileFor={who:target,context:fileContext(target)};file.value='';file.click();return}
    if(k==='paste')return paste();
    if(k==='history'||k==='reply')return snippets(k);
    if(sheet.open&&get('keyTitle').textContent!=='方向键面板')sheet.close();
    if(k==='send')return compose.hidden?sendCode('enter'):sendDraft();
    if(k==='stop')return sendCode('KeyZ',[true,false,false]);
    if(k==='pipe'||k==='tilde')return sendCode(k==='pipe'?'Backslash':'Backquote',[mods[0],mods[1],true]);
    const custom=config.custom.find(c=>c.id===k);
    if(custom){
      if(custom.code)return sendCode(custom.code,custom.mods);
      reset();mark();return showDraft(draft.value+custom.text);
    }
    sendCode(k);
  }
  function page(title,back){
    set('keyTitle',title);
    body.replaceChildren();body.scrollTop=0;
    get('backKeys').hidden=!back;get('backKeys').onclick=back||null;
    if(!sheet.open)sheet.showModal();
  }
  function section(title,cls='keyGrid'){
    body.append(node('h3',title));
    const area=node('div','',cls);body.append(area);return area;
  }
  function option(text,run){const b=btn(text,run);b.textContent=text;b.className='option';return b}
  function menu(){
    page('快捷操作');
    if(config.keys.length){
      const pinned=section('常用按键','keyGrid live');
      for(const k of config.keys)pinned.append(keyButton(k,()=>press(k)));
    }
    for(const [name,items] of [['基本键',basic],['功能键',{...actions,...fn}],['我的按键',Object.fromEntries(config.custom.map(k=>[k.id,k.label]))]]){
      if(!Object.keys(items).length)continue;
      const area=section(name,'keyGrid live');
      for(const k of Object.keys(items))area.append(keyButton(k,()=>press(k)));
    }
    mark();
  }
  function pad(){
    page('方向键面板',menu);
    const area=section('连续点按可移动光标','keyGrid live grid3');
    for(const k of ['Home','up','End','left','enter','right','PgUp','down','PgDn'])area.append(keyButton(k,()=>press(k)));
    for(const k of modifiers)area.append(keyButton(k,()=>press(k)));
    mark();
  }
  function snippets(k){
    page(name(k),menu);
    const past=k==='history';
    const texts=past?(history.get(target)||[]):read('replies',defaultReplies);
    body.append(node('p',past?'仅保留当前页面内用输入框发送的最近 25 条短消息。':'选择后放入输入框，确认后发送。'));
    for(const text of texts){
      const line=node('div','','snippet');line.append(option(text,()=>showDraft(text)));
      body.append(line);
    }
    if(past){
      body.append(option(texts.length?'清空历史':'暂无历史',()=>{history.delete(target);snippets(k)}));return;
    }
    if(!texts.length)body.append(node('p','暂无快捷回复，可在「设置 → 输入」中添加。'));
  }
  // All attachment sources use the same upload path. A transfer belongs
  // to one HC identity, not a tab index or whatever has focus on completion.
  const job=get('attachmentJob'),progress=get('attachmentProgress');
  let uploading,visit=0;
  function receiveFiles(data,owner=null,source='clipboard'){
    let files;
    try{files=fileAttachments.transferred(data)}
    catch(e){warn(e.message);return true}
    if(!files.length)return false;
    if(owner&&(!owner.active()||active!==owner))return true;
    attach(files,target,owner,source);
    return true;
  }
  function attach(files,who,owner,source,context=fileContext(who)){
    if(!who||!files.length)return;
    if(!uploading){
      uploading={controller:new AbortController(),batch:[]};
      job.hidden=false;
    }
    const request={files,who,owner,context,source,serial:owner?.inputSerial,visit};
    if(!owner&&who===target&&!compose.hidden){
      request.draft=draft.value;
      request.start=draft.selectionStart;
      request.end=draft.selectionEnd;
    }
    if(uploading.batch.push(request)===1)runAttachments(uploading);
  }
  async function runAttachments({controller,batch}){
    const {signal}=controller;
    try{
      while(batch.length&&!signal.aborted){
        const request=batch[0],{files,who,owner,source,context}=request;
        if(!sameFileContext(who,context)){batch.shift();warn('原工作区已改变，已取消上传');continue}
        const paths=[],failures=[];
        const shot=f=>source==='clipboard'&&fileAttachments.isScreenshot(f);
        const regular=files.filter(f=>!shot(f));
        let selected,images;
        try{
          if(regular.length){
            job.hidden=true;
            selected=await amberFiles.chooseUpload(context,regular,signal);
            job.hidden=false;
            if(!selected){batch.shift();warn('已取消上传');continue}
          }
          if(context.path&&regular.length<files.length){
            set('attachmentLabel','正在打开工作区截图目录…');
            const {client}=await projectFiles.bind(context.path,signal);
            images={client,folder:projectFiles.screenshots};
          }
        }catch(err){
          job.hidden=false;batch.shift();warn(err.message);continue;
        }
        for(const [i,f] of files.entries()){
          if(signal.aborted||!sameFileContext(who,context))break;
          const place=shot(f)?images:selected;
          progress.value=0;
          set('attachmentLabel',(i+1)+' / '+files.length+' · '+f.name);
          try{
            const path=await fileAttachments.attachment(f,signal,bytes=>{
              progress.value=100*bytes/Math.max(1,f.size);
            },place);
            if(place?.client.scope){
              const root=place.client.scope.path;
              const dir=place.folder?projectFiles.join(root,place.folder):root;
              if(!hostPath.inside(dir,path))throw Error('附件目录与上传目标不一致');
            }
            paths.push(hostPath.quote(path));
            if(sameFileContext(who,context))window.amberImages?.remember(who,path,f,context,place);
          }catch(e){if(!signal.aborted)failures.push(f.name+' · '+e.message)}
        }
        batch.shift();
        if(signal.aborted)break;
        if(!sameFileContext(who,context)){
          warn(paths.length?'原终端或工作区已改变，文件保留在原目录，未填入路径':'原工作区已改变，已取消上传');continue;
        }
        const error=failures.length?'上传失败 '+failures[0]:'';
        if(!paths.length){warn(error);continue}
        const text=paths.join(' ')+' ';
        const same=target===who&&visit===request.visit;
        // Do not splice a late path into a different command, a fresh
        // connection, another tab or a modal. Never synthesize Enter.
        if(owner&&same&&active===owner&&owner.active()&&request.serial===owner.inputSerial&&
           compose.hidden&&!pageActivity.hidden&&!document.querySelector('dialog[open]')&&text.length<=65536){
          owner.typeText(owner.bracketed()?'\x1b[200~'+text+'\x1b[201~':text);
          for(const next of batch)if(next.owner===owner&&next.serial===request.serial)next.serial=owner.inputSerial;
          warn(error||(images&&!regular.length?'已存入 '+context.name+' 的截图目录':'已粘贴 '+paths.length+' 个附件路径'));
        }else{
          if(who!==target)drafts.set(who,(drafts.get(who)||'')+text);
          else if(same&&!compose.hidden&&request.draft===draft.value&&request.start===draft.selectionStart&&
            request.end===draft.selectionEnd)draft.setRangeText(text,request.start,request.end,'end');
          else draft.value+=text;
          if(!owner&&same&&!document.querySelector('dialog[open]')&&compose.hidden)showDraft();
          sync(target);
          warn(error||'附件路径已放入 '+find(who).Address+' 的输入框');
        }
      }
    }catch(err){warn(err.message||'附件处理失败，请检查目标目录')}
    finally{
      if(signal.aborted)warn('已取消上传，已完成的文件保留在原目录');
      job.hidden=true;uploading=null;
    }
  }
  get('cancelAttachment').onclick=()=>uploading?.controller.abort();
  file.onchange=()=>{
    if(sheet.open)sheet.close();
    if(selectFileFor)attach([...file.files],selectFileFor.who,null,'picker',selectFileFor.context);
    selectFileFor=null;
    file.value='';
  };
  draft.onpaste=e=>{if(receiveFiles(e.clipboardData))e.preventDefault()};
  draft.ondragover=e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()};
  draft.ondrop=e=>{if(receiveFiles(e.dataTransfer,null,'drop'))e.preventDefault()};
  // Anchor to the top. Clamp only the displayed position during IME resize.
  {
    const handle=get('draftGrip'),tools=get('tools');
    handle.hidden=false;
    let grab=null;
    handle.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      e.preventDefault();handle.setPointerCapture(e.pointerId);
      grab={id:e.pointerId,offset:e.clientY-tools.getBoundingClientRect().top};
    };
    handle.onpointermove=e=>{
      if(grab?.id!==e.pointerId)return;
      const max=tools.parentElement.clientHeight-tools.offsetHeight-6;
      tools.style.setProperty('--draft-y',Math.round(Math.max(48,Math.min(max,e.clientY-grab.offset)))+'px');
    };
    handle.onlostpointercapture=handle.onpointercancel=handle.onpointerup=()=>{grab=null};
    for(const button of [get('attach'),get('discard'),get('sendText')])button.onmousedown=e=>e.preventDefault();
  }
  get('attach').onclick=()=>press('clip');
  get('sendText').onclick=sendDraft;
  get('discard').onclick=()=>{compose.hidden=true;sync(target);focus()};
  get('closeKeys').onclick=()=>sheet.close();
  sheet.onclose=()=>{reset();mark();if(compose.hidden)focus()};
  draft.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();sendDraft()}};
  window.addEventListener('blur',()=>{reset();mark()});
  sync(current);
  return {sync,showDraft,placeDraft,receiveFiles,
    wheelSpeed:()=>config.wheelSpeed,
    touchScroll:()=>({historySpeed:config.historySpeed,tuiSpeed:config.tuiSpeed,tuiImmediate:config.tuiImmediate}),
    // Live actions only see committed preferences. No executable button
    // handlers are exported to the settings editor.
    preferences:{
      basic,actions,fn,modifiers,defaults,defaultReplies,inputDefaults,
      snapshot:()=>JSON.parse(JSON.stringify(config)),
      apply(next){Object.assign(config,next);sync(target)}
    },
    desktopButtons(owner){
      return ['clip','reply'].map(k=>keyButton(k,()=>{
        if(owner===active)press(k);
      },true));
    },
    settings(owner){
      if(owner!==active)return;
      if(!online())return warn('正在连接终端');
      menu();
    },
    chord(code,owner){
      if(owner!==active||!mods.some(Boolean)||!code||code==='Unidentified'||/^(Control|Alt|Shift|Meta)/.test(code))return false;
      sendCode(code);return true;
    },
    tap(point,owner){
      if(owner!==active)return;
      if(config.double&&lastTap&&point.time-lastTap.time<340&&Math.hypot(point.x-lastTap.x,point.y-lastTap.y)<24){
        lastTap=null;paste();return;
      }
      lastTap=point;
      if(!config.noTap)owner.showKeyboard();
    }
  };
})();
