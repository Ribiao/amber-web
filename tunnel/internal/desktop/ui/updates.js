'use strict';
// The installation belongs to the server. Nothing in this component is
// written to the browser's layout draft, storage or terminal stream.
function createUpdatePanel({reread,canRefresh}){
  const card=get('updateRow'),action=get('updateAction'),automatic=get('autoUpdate');
  const progress=get('updateProgress'),note=get('updateNote'),confirm=get('confirmUpdate');
  const working=new Set(['checking','downloading','verifying','restarting']);
  const size=n=>(n/1048576).toFixed(1)+' MiB';
  const version=/^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
  let visible=false,controller,timer,state,failures=0,confirmID='',accepted='',refresh=false;
  let task='check';
  function message(text){
    note.hidden=!text;note.textContent=text||'';
  }
  function show(s,extra){
    card.dataset.phase=s.phase;
    const {phase,latest,scheduled}=s;
    const pending=working.has(phase);
    let title='服务端更新',detail='GitHub 正式版',label='检查更新';
    task='check';
    if(phase==='checking'){
      title='正在检查更新…';label='检查中';
    }else if(phase==='downloading'){
      title='正在下载 '+latest;
      detail=size(s.received||0)+' / '+size(s.size);
      label='取消下载';task='cancel';
    }else if(phase==='verifying'){
      title='正在验证安装包…';detail='版本 '+latest;label='验证中';
    }else if(phase==='restarting'){
      title='服务正在重启…';detail='正在等待服务器就绪';label='重启中';
    }else if(refresh){
      title='服务端已更新至 '+s.current;detail='刷新网页以使用新版界面';
      label='刷新网页';task='refresh';
    }else if(s.id){
      title='发现新版本 '+latest;
      detail=size(s.size)+(scheduled?' · 空闲后自动安装':' · GitHub 正式版');
      label=phase==='error'?'重试升级':'立即升级';task='confirm';
    }else if(phase==='current'){
      title=s.current===latest?'已是最新版本':'当前版本高于正式版';
      if(s.checked)detail='上次检查 '+new Date(s.checked).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    }else if(phase==='error'){
      title='未能完成更新';label='重新检查';
    }else if(phase==='rollback'){
      title='已回退到 '+s.current;
    }else if(phase==='available'&&latest){
      title='发现新版本 '+latest;
    }
    set('updateTitle',title);set('updateDetail',detail);
    action.hidden=false;action.textContent=label;
    action.classList.toggle('primary',task==='confirm'||task==='refresh');
    action.disabled=pending&&task!=='cancel';
    automatic.checked=!!s.auto;
    automatic.disabled=!!s.disabled||phase==='restarting';
    progress.hidden=phase!=='downloading';
    if(!progress.hidden){progress.max=s.size;progress.value=s.received||0}
    message(extra||s.message||s.disabled);
  }
  function dismiss(){
    confirmID='';confirm.hidden=true;
    if(state)show(state);
  }
  function later(delay){
    clearTimeout(timer);
    if(visible&&!pageActivity.hidden)timer=setTimeout(()=>request('status'),delay);
  }
  async function request(op,body={}){
    if(!visible||controller)return;
    clearTimeout(timer);
    action.disabled=automatic.disabled=true;
    const c=controller=new AbortController();
    const deadline=setTimeout(()=>c.abort(),7000);
    try{
      const res=await fetch('/updates',{method:'POST',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({op,...body}),signal:c.signal});
      if(!res.ok&&res.status!==409)throw Error();
      const s=await res.json();
      if(controller!==c)return;
      if(!version.test(s.current)||typeof s.auto!=='boolean'||typeof s.phase!=='string'||
        (s.latest&&!version.test(s.latest))||(s.id&&(!s.latest||!s.id.startsWith(s.latest+'-')||
        !/^[0-9a-f]{64}$/.test(s.id.slice(s.latest.length+1))||!(s.size>0))))throw Error();
      if(op==='install'&&res.ok)accepted=state?.latest||'';
      if(s.phase==='rollback'){
        refresh=false;
        if(state?.current!==s.current)reread();
      }else if(s.phase!=='restarting'&&((state&&state.current!==s.current)||accepted===s.current)){
        refresh=true;accepted='';reread();
      }
      if(!working.has(s.phase))accepted='';
      state=s;failures=0;
      show(s,op==='auto'&&res.ok?(s.auto?'已为这台服务器开启自动升级':'已关闭自动升级'):null);
      if(working.has(s.phase))later(s.phase==='downloading'?1000:650);
    }catch{
      if(controller!==c)return;
      ++failures;
      const reconnect=!!accepted||working.has(state?.phase)||op==='install';
      automatic.checked=!!state?.auto;
      automatic.disabled=true;
      progress.hidden=true;
      action.classList.remove('primary');
      card.dataset.phase='offline';
      set('updateTitle',reconnect?'等待服务重新连接…':'暂时无法读取更新状态');
      set('updateDetail',reconnect?'连接恢复后会重新获取版本':'检查这台服务器的连接');
      message('');
      task='status';action.textContent='重试';action.disabled=false;
      if(reconnect&&failures<16)later(Math.min(5000,failures*800));
    }finally{
      clearTimeout(deadline);
      if(controller===c)controller=null;
    }
  }
  action.onclick=()=>{
    if(task==='refresh'){
      if(canRefresh())location.reload();
      else message('请先保存其他设置，再刷新网页。');
    }else if(task==='confirm'){
      confirmID=state.id;
      set('updateTarget','从 '+state.current+' 升级至 '+state.latest+'？');
      get('releaseNotes').href='https://github.com/Weakcat/amber-web/releases/tag/v'+state.latest;
      confirm.hidden=false;
      action.hidden=action.disabled=automatic.disabled=true;
      get('cancelUpdate').focus({preventScroll:true});
      confirm.scrollIntoView({block:'nearest'});
    }else request(task);
  };
  get('cancelUpdate').onclick=()=>{dismiss();action.focus({preventScroll:true})};
  get('applyUpdate').onclick=()=>{
    const id=confirmID;
    dismiss();
    if(id)request('install',{id});
  };
  automatic.onchange=()=>request('auto',{enabled:automatic.checked});
  function stop(){
    clearTimeout(timer);
    controller?.abort();controller=null;
    dismiss();
  }
  pageActivity.addEventListener('change',()=>{
    if(!visible)return;
    if(pageActivity.hidden)stop();
    else request('status');
  });
  // Re-read server state when the workspace reconnects (e.g. an upgrade
  // initiated by a phone). Idle About panels need no background polling.
  function connected(){
    if(visible&&get('preferences').open&&!pageActivity.hidden&&!controller){
      dismiss();
      request('status');
    }
  }
  return {
    connected,
    versionChanged(changed){
      refresh=refresh||changed;
      if(visible&&state&&!confirmID&&!controller)show(state);
    },
    cancelConfirm(){
      if(confirm.hidden)return false;
      get('cancelUpdate').click();return true;
    },
    open(){
      if(visible)return;
      visible=true;
      if(!pageActivity.hidden)request('status');
    },
    close(){
      if(!visible)return;
      visible=false;
      stop();
    }
  };
}
