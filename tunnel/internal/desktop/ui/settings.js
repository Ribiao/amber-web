'use strict';
window.amberSettings=(()=>{
  const dialog=get('preferences'),content=get('prefContent'),search=get('prefSearch');
  let prefComposing=false;
  const tabs=[...get('prefNav').children];
  const panels=tabs.map(tab=>get(tab.getAttribute('aria-controls')));
  const names=tabs.map(tab=>tab.id.replace(/Prefs$/,''));
  const catalog=keyTools.preferences;
  const {system,colors,palette}=amberAppearance;
  const narrow=matchMedia('(max-width:760px), (max-height:470px)');
  const themes=['system','dark','light'];
  const defaultLook={theme:'system',tone:'amber',size:defaultFont,contrast:true};
  let editor;
  const positions=new Map();
  let draft,initial,page,machineVersion,requesting=false;
  function syncPalette(){
    palette(document.documentElement,layout);
    if(dialog.open)palette(dialog,draft.look);
  }
  system.addEventListener('change',syncPalette);
  syncPalette();
  for(const [tone,label] of Object.entries(colors)){
    const swatch=btn(label,()=>{draft.look.tone=tone;showLook();mark('appearance')});
    swatch.dataset.choice=tone;
    const miniature=node('span','','miniature');
    miniature.setAttribute('aria-hidden','true');
    miniature.append(node('span'),node('span'),icon('check'));
    swatch.append(miniature,node('span',label));
    get('swatches').append(swatch);
  }
  const modeButtons=dialog.querySelectorAll('button[data-theme]');
  for(const b of modeButtons)b.onclick=()=>{draft.look.theme=b.dataset.theme;showLook();mark('appearance')};
  function showLook(){
    const {size,theme,tone,contrast}=draft.look;
    palette(dialog,draft.look);
    for(const b of modeButtons)b.setAttribute('aria-pressed',String(b.dataset.theme===theme));
    for(const b of get('swatches').children)b.setAttribute('aria-pressed',String(b.dataset.choice===tone));
    get('contrast').checked=contrast;
    set('font',size);get('sample').style.fontSize=size+'px';
    get('smaller').disabled=size<=10;get('larger').disabled=size>=18;
  }
  function stepFont(amount){
    draft.look.size=Math.max(10,Math.min(18,draft.look.size+amount));
    showLook();mark('appearance');
  }
  get('smaller').onclick=()=>stepFont(-1);
  get('larger').onclick=()=>stepFont(1);
  get('contrast').onchange=e=>{draft.look.contrast=e.target.checked};

  // Only show gestures available to the current input model.
  const inputOptions={attach:'prefAttach',noTap:'prefTap',double:'prefDouble',haptic:'prefHaptic',tuiImmediate:'prefImmediate'};
  get('touchScrollCard').hidden=!(touchMode||navigator.maxTouchPoints>0);
  function speedControl(id,title,symbol){
    const key=id+'Speed',line=node('div','','prefLine'),control=node('div','','wheelControl');
    const label=node('label',title,'prefLabel'),value=node('output','','speedValue'),slider=node('input');
    label.htmlFor=key;label.prepend(icon(symbol));
    value.id=id+'Value';value.setAttribute('for',key);
    Object.assign(slider,{id:key,type:'range',min:'0.25',max:'4',step:'0.25'});
    slider.setAttribute('aria-describedby',id+'Hint');
    const slower=btn('降低'+title,()=>{slider.stepDown();update();mark('input')},'minus');
    const faster=btn('提高'+title,()=>{slider.stepUp();update();mark('input')},'plus');
    slower.id=id+'Slower';faster.id=id+'Faster';
    line.append(label,value);control.append(slower,slider,faster);
    get(id+'Row').prepend(line,control);
    function update(){
      const speed=slider.valueAsNumber;
      draft.tools[key]=speed;value.value=speed+'×';
      slider.setAttribute('aria-valuetext',speed+' 倍');
      slower.disabled=speed<=Number(slider.min);faster.disabled=speed>=Number(slider.max);
    }
    slider.oninput=slider.onchange=update;
    return ()=>{slider.value=draft.tools[key];update()};
  }
  const speeds=[speedControl('wheel','滚轮速度','mouse'),speedControl('tui','全屏滑动速度','shell'),
    speedControl('history','历史滑动速度','sort')];
  get('tapRow').hidden=get('doubleRow').hidden=!touchMode;
  get('hapticRow').hidden=!touchMode||!navigator.vibrate;
  function showInput(){
    for(const show of speeds)show();
    for(const [key,id] of Object.entries(inputOptions)){
      const input=get(id);
      input.checked=key==='noTap'?!draft.tools.noTap:!!draft.tools[key];
      input.onchange=()=>draft.tools[key]=key==='noTap'?!input.checked:input.checked;
    }
  }
  function addReply(value){
    const row=node('div','','replyField'),field=node('textarea');
    field.rows=1;field.value=value;field.maxLength=1024;
    field.placeholder='输入快捷回复';field.setAttribute('aria-label','快捷回复内容');
    row.append(field,btn('删除回复',()=>{row.remove();mark('input')},'trash'));
    get('replyFields').append(row);
    return field;
  }
  const replies=()=>[...get('replyFields').querySelectorAll('textarea')].map(f=>f.value).filter(v=>v.trim());
  get('addReply').onclick=()=>addReply('').focus();

  const notify=get('notify');
  for(const [key,label] of Object.entries(notificationLabels)){
    const row=node('label',label,'prefRow'),box=node('input');
    box.type='checkbox';box.setAttribute('role','switch');box.dataset.kind=key;
    box.onchange=()=>draft.alerts.types[key]=box.checked;
    row.append(box);get('alertTypes').append(row);
  }
  function showAlerts(message){
    const supported=window.isSecureContext&&window.Notification;
    const permission=supported&&Notification.permission;
    notify.disabled=!supported||permission==='denied';
    notify.checked=!notify.disabled&&draft.alerts.enabled;
    set('notifyHint',message||(!window.isSecureContext?'此地址不支持系统通知。请通过 HTTPS 或本机回环地址访问。':
      !supported?'当前浏览器不支持网页通知。':permission==='denied'?'通知权限已被阻止，可在浏览器的网站权限中更改。':
      permission==='granted'?'浏览器已允许通知。':'开启并保存时，浏览器会请求通知权限。'));
    for(const box of get('alertTypes').querySelectorAll('input')){
      box.checked=draft.alerts.types[box.dataset.kind];
      box.disabled=!notify.checked;
    }
  }
  notify.onchange=()=>{draft.alerts.enabled=notify.checked;showAlerts()};

  // Read local version metadata only while visiting About.
  // Send only allowlisted build identifiers to the clipboard.
  let versionRequest,versionText='',copyText='',copyReset;
  const copyBuild=get('copyVersion'),retryBuild=get('retryVersion');
  const loadedAssets=new URL(rendererURL,location.href).searchParams.get('v');
  const updates=createUpdatePanel({
    reread:readVersion,
    canRefresh:()=>!tabs.some(tab=>tab.classList.contains('dirty'))
  });
  function clearVersion(){
    versionRequest?.abort();versionRequest=null;
    clearTimeout(copyReset);versionText=copyText='';
    get('buildRow').hidden=retryBuild.hidden=true;
    copyBuild.disabled=true;copyBuild.hidden=false;
    set('aboutVersion','正在读取版本…');
  }
  async function readVersion(){
    clearVersion();
    const request=versionRequest=new AbortController();
    const timeout=setTimeout(()=>request.abort(),5000);
    try{
      const response=await fetch('/version.json',{signal:request.signal,cache:'no-store',redirect:'error'});
      if(!response.ok)throw Error();
      const {version,build,commit='',os,arch,assets}=await response.json();
      if(request!==versionRequest)return;
      if(![version,build,commit,os,arch,assets].every(value=>typeof value==='string')||
        !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)||!/^\d{1,9}$/.test(build)||
        !/^(?:[0-9a-f]{7,12})?$/i.test(commit)||!/^[a-z0-9]{2,16}$/.test(os)||
        !/^[a-z0-9_]{2,16}$/.test(arch)||!/^[0-9a-f]{32}$/.test(assets))throw Error();
      const platform=({darwin:'macOS',linux:'Linux',windows:'Windows'})[os]||os;
      const cpu=({arm64:'ARM64',amd64:'x86_64'})[arch]||arch;
      versionText='版本 '+version;
      set('aboutVersion',versionText);
      set('aboutPlatform',platform+' · '+cpu);
      set('aboutBuild',build);
      get('commitRow').hidden=!commit;set('aboutCommit',commit);
      const changed=!!loadedAssets&&loadedAssets!==assets;
      updates.versionChanged(changed);
      get('buildRow').hidden=false;
      copyText='Amber Web '+version+' (build '+build+') · '+platform+' '+cpu+(commit?' · '+commit:'');
      copyBuild.disabled=false;
    }catch{
      if(request!==versionRequest)return;
      set('aboutVersion','暂时无法读取版本');
      copyBuild.hidden=true;retryBuild.hidden=false;
    }finally{clearTimeout(timeout)}
  }
  retryBuild.onclick=readVersion;
  copyBuild.onclick=async()=>{
    const request=versionRequest;
    let message='已复制版本信息';
    try{await copyPath(copyText)}catch{message='复制失败，请手动选择'}
    if(request!==versionRequest)return;
    set('aboutVersion',message);
    clearTimeout(copyReset);
    copyReset=setTimeout(()=>set('aboutVersion',versionText),1800);
  };
  for(const item of get('licenseRow').querySelectorAll('details')){
    item.querySelector('summary').append(icon('right'));
    item.ontoggle=async()=>{
      if(!item.open||item.querySelector('pre:not(.failed)'))return;
      item.querySelector('pre.failed')?.remove();
      const text=node('pre','正在载入…');item.append(text);
      try{
        const res=await fetch('/LICENSE-'+item.dataset.license,{signal:AbortSignal.timeout(5000),redirect:'error'});
        if(!res.ok)throw Error();
        text.textContent=await res.text();
      }catch{
        text.textContent='暂时无法载入许可，请收起后重试。';
        text.classList.add('failed');
      }
    };
  }

  // Search entries point to real rows, including sections in the key
  // editor. Hidden device-specific gestures are never indexed.
  const index=[
    ['machineRow','服务器名称','网页标题 机器名 服务器 共享 设备 外观 machine server title'],
    ['modeRow','界面主题','浅色 深色 跟随系统 外观 theme'],
    ['colorRow','强调色','配色 琥珀 海蓝 紫藤 松石 外观 color'],
    ['fontRow','终端字号','字体 大小 缩放 字号预览 外观 font'],
    ['contrastRow','Codex 深色适配','文字 对比度 终端 外观'],
    ['wheelRow','滚轮速度','鼠标 触控板 历史 滚动速度 灵敏度 wheel mouse trackpad scroll'],
    ['tuiRow','全屏滑动速度','触屏 触摸 手势 对话 滚动 灵敏度 Kimi Codex Claude TUI scroll'],
    ['immediateRow','优先响应','触屏 触摸 全屏 滑动 跟手 延迟 Kimi Codex Claude TUI'],
    ['historyRow','历史滑动速度','触屏 触摸 普通终端 滚动 灵敏度 惯性 滑行 scroll'],
    ['attachRow','输入框显示附件按钮','文件 上传 附加'],
    ['tapRow','轻点终端唤起键盘','触摸 输入 软键盘'],
    ['doubleRow','双击终端粘贴到输入框','剪贴板 手势'],
    ['hapticRow','按键振动','震动 反馈 输入'],
    ['repliesRow','快捷回复','回复 模板 输入'],
    ['pinsRow','常用按键排序','键盘 快捷键 固定'],
    ['basicRow','基本键','方向键 '+Object.values(catalog.basic).join(' ')],
    ['actionsRow','快捷操作',Object.values(catalog.actions).join(' ')],
    ['functionRow','导航与功能键',Object.values(catalog.fn).join(' ')],
    ['customRow','自定义按键','快捷键 组合键 文字模板 我的按键 新建按键'],
    ['notifyRow','任务通知','提醒 权限 消息'],
    ['alertTypes','通知类型',Object.values(notificationLabels).join(' ')],
    ['versionRow','Amber Web 版本','关于 复制 版本号 version about'],
    ['versionRow','服务端平台与构建编号','部署 提交 build commit'],
    ['updateRow','检查更新与自动升级','服务端 手动升级 版本 GitHub update upgrade'],
    ['privacyRow','数据存储','隐私 工作区 分屏 窗格 快捷回复 截图'],
    ['licenseRow','终端组件许可','开源 协议 Ghostty Zstandard MIT BSD license']
  ];
  const results=get('prefResults');
  function showSearch(open){
    dialog.classList.toggle('searching',open);
    get('findPref').setAttribute('aria-expanded',String(open));
    if(open)search.focus();
    else{search.value='';get('clearPrefSearch').hidden=true}
  }
  function filter(){
    const query=search.value.trim().toLowerCase();
    get('clearPrefSearch').hidden=!search.value;
    if(!query)return activate(page);
    updates.close();
    if(results.hidden)positions.set(page,content.scrollTop);
    for(const panel of panels)panel.hidden=true;
    results.hidden=false;
    set('prefSection','搜索结果');
    get('defaultSize').hidden=true;
    const list=node('div','','prefCard');
    for(const [id,label,tags] of index){
      const target=get(id);
      if(target.hidden||target.closest('.prefCard[hidden]'))continue;
      const i=panels.indexOf(target.closest('[role=tabpanel]'));
      const text=[tabs[i].textContent,label,tags].join(' ').toLowerCase();
      if(!query.split(/\s+/).every(part=>text.includes(part)))continue;
      const b=btn(label,()=>activate(names[i],id));
      b.className='prefRow';
      const name=node('span',label,'prefLabel');
      name.prepend(icon(tabs[i].dataset.icon));
      b.append(name,node('span','','spacer'),node('small',tabs[i].textContent),icon('right'));
      list.append(b);
    }
    results.replaceChildren(list.childElementCount?list:node('p','未找到相关设置，试试「字号」或「按键」。','prefHint'));
    content.scrollTop=0;
  }
  function activate(next,target){
    if(page&&results.hidden)positions.set(page,content.scrollTop);
    if(target||next!==page||!search.matches(':focus'))showSearch(false);
    results.hidden=true;
    const enteringAbout=next==='about'&&page!=='about';
    page=next;
    const index=names.indexOf(page);
    tabs.forEach((tab,i)=>{
      tab.setAttribute('aria-selected',String(i===index));tab.tabIndex=i===index?0:-1;
      panels[i].hidden=i!==index;
    });
    set('prefSection',tabs[index].textContent);
    set('prefStorage',page==='about'?'升级设置由服务器保存':'偏好保存在此浏览器');
    const reset=get('defaultSize');
    reset.hidden=page==='about';
    if(!reset.hidden){
      reset.lastChild.textContent=({appearance:'恢复默认外观',input:'恢复输入习惯',key:'恢复默认排列',alerts:'恢复默认通知'})[page];
      reset.title=({appearance:'恢复默认主题、强调色、字号与对比度',input:'恢复滚动速度和输入开关，保留自定义回复',
        key:'恢复常用按键与顺序，保留自定义按键',alerts:'关闭任务通知并恢复默认类型'})[page];
      reset.setAttribute('aria-label',reset.lastChild.textContent);
    }
    set('applyPrefs',readOnly()?'完成':'保存');
    if(enteringAbout)readVersion();
    if(page==='about')updates.open();else updates.close();
    content.scrollTop=positions.get(page)||0;
    if(target){
      const row=get(target);
      tabs[index].focus({preventScroll:true});
      row.scrollIntoView({block:'nearest'});
      if(!matchMedia('(prefers-reduced-motion:reduce)').matches)
        row.animate([{backgroundColor:'var(--hover)'},{backgroundColor:'transparent'}],{duration:900});
    }
  }
  tabs.forEach((b,i)=>b.onclick=()=>{showSearch(false);activate(names[i])});
  function orientation(){get('prefNav').setAttribute('aria-orientation',narrow.matches?'horizontal':'vertical')}
  narrow.addEventListener('change',orientation);orientation();
  get('prefNav').onkeydown=e=>{
    const i=names.indexOf(page);
    const n=names.length,prev=(i+n-1)%n,following=(i+1)%n;
    const next=({ArrowUp:prev,ArrowLeft:prev,ArrowRight:following,ArrowDown:following,Home:0,End:n-1})[e.key];
    if(next===undefined)return;
    e.preventDefault();tabs[next].click();tabs[next].focus();
  };
  search.addEventListener('compositionstart',()=>{prefComposing=true});
  search.addEventListener('compositionend',()=>{prefComposing=false});
  search.oninput=filter;
  search.onkeydown=e=>{
    if(composingKey(e)||prefComposing){
      if(['Enter','Escape','ArrowDown','ArrowUp'].includes(e.key))e.stopPropagation();
      return;
    }
    const first=results.hidden?null:results.querySelector('button');
    if(e.key==='Enter'&&first){e.preventDefault();e.stopPropagation();first.click()}
    if(e.key==='ArrowDown'&&first){e.preventDefault();first.focus()}
  };
  get('findPref').onclick=()=>showSearch(true);
  get('clearPrefSearch').onclick=()=>{search.value='';showSearch(false);activate(page);tabs[names.indexOf(page)].focus()};
  dialog.onkeydown=e=>{
    if(composingKey(e)||prefComposing)return;
    if(e.key==='Escape'&&(dialog.classList.contains('searching')||search.value)){
      e.preventDefault();get('clearPrefSearch').click();
    }else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){
      e.preventDefault();showSearch(true);search.select();
    }
  };
  function snapshot(section){
    const {keys,custom,...input}=draft.tools;
    switch(section){
      case 'appearance':return JSON.stringify(draft.look);
      case 'machine':return get('machineName').value.trim();
      case 'key':return JSON.stringify([keys,custom]);
      case 'input':return JSON.stringify(input);
      case 'replies':return JSON.stringify(replies());
      case 'alerts':return JSON.stringify(draft.alerts);
    }
  }
  const changed=section=>snapshot(section)!==initial[section];
  const machineChanged=()=>machineVersion!==null&&changed('machine');
  function mark(section){
    if(!initial)return;
    get(section+'Prefs').classList.toggle('dirty',changed(section)||(section==='appearance'&&machineChanged())||(section==='input'&&changed('replies')));
    set('prefState',tabs.some(b=>b.classList.contains('dirty'))?'未保存':'');
  }
  function readOnly(){return page==='about'&&!tabs.some(b=>b.classList.contains('dirty'))}
  content.oninput=content.onchange=()=>mark(page);
  get('defaultSize').onclick=()=>{
    switch(page){
      case 'appearance':
        draft.look={...defaultLook};showLook();break;
      case 'input':
        Object.assign(draft.tools,catalog.inputDefaults);showInput();break;
      case 'key':
        editor.reset();break;
      case 'alerts':
        draft.alerts=alertsFrom({});showAlerts();break;
    }
    mark(page);
  };
  function alertsFrom(source){
    return {enabled:!!source.notify,types:Object.fromEntries(Object.keys(notificationLabels).map(k=>[k,source.alertTypes?.[k]!==false]))};
  }
  dialog.oncancel=e=>{
    if(prefComposing){e.preventDefault();return}
    if(updates.cancelConfirm()){e.preventDefault();return}
    if(dialog.classList.contains('searching')||search.value){
      e.preventDefault();get('clearPrefSearch').click();
    }
  };
  function open(start='appearance',target){
    if(dialog.open)return;
    closeDrawer();if(get('sheet').open)get('sheet').close();
    busy(false);
    draft={
      look:{theme:themes.includes(layout.theme)?layout.theme:'system',tone:Object.hasOwn(colors,layout.tone)?layout.tone:'amber',
        size:fontSize(),contrast:layout.codexContrast!==false},
      alerts:alertsFrom(layout),tools:catalog.snapshot()
    };
    initial=null;page=null;positions.clear();showSearch(false);
    machineVersion=spaces.shared?spaces.shared.version:null;
    get('machineCard').hidden=!spaces.shared;get('machineRow').hidden=!spaces.shared;
    get('machineName').value=spaces.shared?.machine||'';
    editor??=createKeyEditor(catalog,()=>mark('key'));
    showLook();showInput();showAlerts();editor.load(draft.tools);
    get('replyFields').replaceChildren();
    for(const line of read('replies',catalog.defaultReplies))addReply(line);
    initial=Object.fromEntries([...names,'replies','machine'].map(k=>[k,snapshot(k)]));
    for(const tab of tabs)tab.classList.remove('dirty');
    set('prefState','');
    activate(start);
    const tab=tabs[names.indexOf(start)];
    // Never autofocus a text field when opening on a touch screen.
    tab.setAttribute('autofocus','');dialog.showModal();tab.removeAttribute('autofocus');
    content.scrollTop=0;
    if(target)activate(start,target);
  }
  async function saveMachine(){
    if(!machineChanged())return true;
    const owner=draft,name=get('machineName').value.trim();
    if([...name].length>60){activate('appearance');set('prefState','服务器名称最多 60 个字符');return false}
    busy(true);
    try{
      if(!spaces.shared)throw Error('共享工作区不可用，请重新打开设置');
      await spaces.edit({kind:'machine',name},machineVersion);
    }catch(error){
      if(dialog.open&&owner===draft){
        busy(false);activate('appearance');set('prefState',error.message||'服务器名称保存失败');
      }
      return false;
    }
    render();
    if(!dialog.open||owner!==draft)return false;
    machineVersion=spaces.shared?.version??machineVersion;
    initial.machine=snapshot('machine');mark('appearance');
    busy(false);return true;
  }
  function saveChanges(){
    const {size,theme,tone,contrast}=draft.look;
    const appearanceChanged=changed('appearance'),alertsChanged=changed('alerts');
    const data={...layout};
    if(appearanceChanged)Object.assign(data,{[fontKey]:size,theme,tone,codexContrast:contrast});
    if(alertsChanged){
      data.notify=draft.alerts.enabled;data.alertTypes=draft.alerts.types;
    }
    const tools={...draft.tools,custom:draft.tools.custom.map(c=>({...c,label:c.label.trim(),text:c.code?'':c.text}))};
    const entries=[];
    if(appearanceChanged||alertsChanged)entries.push(['layout',data]);
    const toolsChanged=changed('key')||changed('input');
    if(toolsChanged)entries.push(['tools',tools]);
    if(changed('replies'))entries.push(['replies',replies()]);
    // Keep old storage names for existing installations. A quota failure
    // must not partly update the next visit or the active terminal.
    const previous=[];
    try{
      for(const [name,value] of entries){
        const key='amber.'+name,old=localStorage.getItem(key);
        localStorage.setItem(key,JSON.stringify(value));previous.push([key,old]);
      }
    }catch{
      for(const [key,old] of previous.reverse()){
        try{if(old===null)localStorage.removeItem(key);else localStorage.setItem(key,old)}catch{}
      }
      set('prefState','浏览器存储不可用，未保存');return;
    }
    const resized=appearanceChanged&&fontSize()!==size,contrastChanged=appearanceChanged&&(layout.codexContrast!==false)!==contrast;
    if(appearanceChanged||alertsChanged)Object.assign(layout,data);
    if(appearanceChanged)syncPalette();
    if(toolsChanged)catalog.apply(tools);
    if(resized)eachView(v=>v.frame.contentWindow.setTerminalFontSize?.(size));
    if(contrastChanged)eachView(v=>v.contrast());
    dialog.close();
  }
  function busy(value){
    requesting=value;get('applyPrefs').disabled=value;content.inert=value;
    get('defaultSize').disabled=value;
  }
  get('applyPrefs').onclick=async()=>{
    if(requesting)return;
    if(readOnly()){dialog.close();return}
    if(draft.tools.custom.some(c=>!c.label.trim()||(!c.code&&!c.text))){
      activate('key');editor.validate();return;
    }
    if(changed('alerts')&&!notify.disabled&&draft.alerts.enabled&&Notification.permission!=='granted'){
      const owner=draft;
      busy(true);
      let allowed=false;
      try{allowed=await Notification.requestPermission()==='granted'}catch{}
      if(!dialog.open||owner!==draft)return;
      busy(false);
      if(!allowed){
        draft.alerts.enabled=false;mark('alerts');activate('alerts');
        showAlerts('未获得通知权限。你仍可保存其他设置。');return;
      }
    }
    if(!await saveMachine())return;
    saveChanges();
  };
  get('preferencesBtn').onclick=()=>open();
  get('cancelPrefs').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if(dialog.open)return;
    updates.close();
    clearVersion();
    for(const item of get('licenseRow').querySelectorAll('details[open]'))item.open=false;
    busy(false);initial=null;draft=null;machineVersion=null;focus();
  };
  return {open,connected:updates.connected};
})();
