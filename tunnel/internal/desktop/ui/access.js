'use strict';
(()=>{
  const get=id=>document.getElementById(id);
  const dialog=get('authDialog'),list=get('authList'),qr=get('pairQR'),hint=get('authHint');
  const publicPage=location.protocol==='https:';
  let stop,request,reset=false,checkingReset=false,epoch=0,busy=false;
  function clear(){
    epoch++;stop?.();request?.abort();busy=false;checkingReset=false;
    qr.removeAttribute('src');qr.hidden=true;
    get('authTime').textContent=hint.textContent=get('authCode').textContent=get('authNote').textContent='';
    get('authCode').hidden=get('authConfirm').hidden=true;
    get('authConfirm').onclick=null;
  }
  function task(title,description,back='返回'){
    get('authOverview').hidden=true;get('authStep').hidden=false;
    get('authTask').textContent=title;hint.textContent=description;
    get('authBack').textContent=back;get('authConfirm').hidden=true;
    dialog.scrollTop=0;get('authBack').focus({preventScroll:true});
  }
  function confirmAction(title,description,label,action,danger=true){
    clear();task(title,description,'取消');
    const button=get('authConfirm');
    button.hidden=false;button.textContent=label;
    button.classList.toggle('destructive',danger);
    button.onclick=action;
  }
  async function call(op,target='',signal){
    return amberAuth.post('manage',{op,target},signal);
  }
  function row(title,detail,label,handler,tag){
    const item=document.createElement('div'),name=document.createElement('span');
    item.className='prefRow';name.textContent=title;
    if(tag){const badge=document.createElement('b');badge.textContent=tag;badge.classList.toggle('offline',tag.endsWith('离线'));name.append(badge)}
    const desc=document.createElement('small');desc.textContent=detail;
    name.append(desc);item.append(name);
    if(handler){
      const b=document.createElement('button');b.textContent=label;b.onclick=handler;
      item.append(b);
    }
    list.append(item);
  }
  function heading(text){
    const h=document.createElement('h3');h.textContent=text;list.append(h);
  }
  function render(data){
    get('authOpen').hidden=get('authShortcut').hidden=false;
    get('authOrigin').textContent=data.origin;
    get('authLogout').hidden=data.admin;
    const {devices,sessions,current}=data;
    list.replaceChildren();
    heading('已绑定手机 · '+devices.length);
    if(!devices.length)row('还没有绑定手机','点「添加手机」生成一次性配对码。');
    devices.sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
    for(const d of devices){
      const label=d.name+' · '+d.id.slice(0,6);
      row(d.name,'设备编号 '+d.id.slice(0,6),'移除',()=>confirmAction('移除这台手机？',
        label+' 授权的浏览器将全部退出。'+(devices.length===1?'这是最后一台手机，移除后需在服务器上重新配对。':''),
        '移除手机',()=>change('remove',d.id,'移除手机 '+label)));
    }
    heading('已登录浏览器 · '+sessions.length);
    if(!sessions.length)row('暂无浏览器登录','已关闭网页的登录会保留到过期或主动退出。');
    sessions.sort((a,b)=>Number(b.id===current)-Number(a.id===current)||b.since-a.since);
    const time=t=>new Date(t*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    for(const s of sessions){
      const device=devices.find(d=>d.id===s.device);
      const mine=s.id===current;
      row(s.client,[device?.name,time(s.expires)+' 到期'].filter(Boolean).join(' · '),
        '退出',mine?null:()=>confirmAction('退出此浏览器？',s.client+' · '+time(s.since)+' 登录。退出后需要重新验证。','退出',()=>change('kick',s.id)),
        (mine?'当前 · ':'')+(s.online?'在线':'离线'));
    }
    if(sessions.length>1||data.admin&&sessions.length)row('所有浏览器','保留手机绑定和终端进程。','全部退出',
      ()=>confirmAction('退出所有浏览器？','所有网页会话将立即失效，已绑定的手机仍能登录。','全部退出',()=>change('all')));
    get('authOverview').hidden=false;get('authStep').hidden=true;
  }
  function showPair(image,afterReset){
    clear();reset=afterReset&&publicPage;
    task('用新手机扫码绑定','请在新手机上打开「扫码与设备」。配对码仅限一次，5 分钟内有效，关闭页面后仍可使用。绑定后可长期访问终端和文件。',reset?'返回登录':'完成');
    qr.alt='一次性配对码';qr.src=image;qr.hidden=false;
    stop=amberAuth.countdown(Date.now()+300000,v=>get('authTime').textContent='剩余 '+v,()=>{
      clear();task('配对码已过期',reset?'若还没有绑定手机，请在服务器上重新生成配对码。':'如需继续，请重新添加手机。');
    });
  }
  function finish(op,result){
    if(result.image)return showPair(result.image,op==='reset');
    if(op==='logout'||publicPage&&op==='all'){location.reload();return}
    refresh('操作已完成');
  }
  function approval(op,title,t){
    const current=epoch;
    task(title,'请用已绑定手机扫码，核对六位数字后确认。','取消');
    qr.alt='手机审批二维码';qr.src=t.image;qr.hidden=false;
    get('authCode').hidden=false;get('authCode').textContent=t.code.slice(0,3)+' '+t.code.slice(3);
    stop=amberAuth.watch({end:Date.now()+120000,time:v=>get('authTime').textContent='剩余 '+v,
      poll:signal=>{checkingReset=op==='reset';return call('check',t.id,signal)},
      state:phase=>{
        checkingReset=false;
        qr.hidden=phase==='scanned';
        hint.textContent=phase==='scanned'?'已扫码，请在手机上确认。':phase==='offline'?'连接中断，正在重连。':'请用已绑定手机扫码，核对六位数字后确认。';
      },
      done(phase,result){
        if(current!==epoch||!dialog.open)return;
        clear();
        if(phase==='approved')finish(op,result);
        else if(phase==='unauthorized')location.reload();
        else task(phase==='declined'?'手机已拒绝':'请求已失效','请返回设备列表查看最新状态。');
      }
    });
  }
  async function change(op,target='',title='添加手机',note=''){
    if(busy)return;
    clear();busy=true;
    const current=epoch;
    request=new AbortController();
    const needsApproval=publicPage&&['invite','remove','reset'].includes(op);
    task(op==='list'?'正在读取设备':'正在处理','请稍候…','关闭');
    get('authBack').onclick=()=>dialog.close();
    try{
      const result=await call(needsApproval?'request':op,needsApproval?op+(target?'.'+target:''):target,request.signal);
      if(current!==epoch||!dialog.open)return;
      if(op==='list'){render(result);get('authNote').textContent=note}
      else if(needsApproval)approval(op,title,result);
      else finish(op,result);
    }catch(e){
      if(current!==epoch)return;
      if(e.status===401){location.reload();return}
      task('暂时无法完成','请检查网络，返回列表核对操作结果后再试。','刷新列表');
    }finally{
      if(current===epoch)busy=false;
      if(!busy)get('authBack').onclick=()=>reset?location.reload():refresh();
    }
  }
  function refresh(note=''){busy=false;return change('list','','',note)}
  get('authOpen').onclick=get('authShortcut').onclick=()=>{dialog.showModal();refresh()};
  get('authRefresh').onclick=()=>refresh();
  get('authInvite').onclick=()=>publicPage?change('invite','','验证添加手机'):
    confirmAction('添加手机','新手机绑定后可长期访问终端和文件。请只向可信的人展示配对码。','生成配对码',()=>change('invite'),false);
  get('authReset').onclick=()=>confirmAction('重置所有绑定？','所有手机将解绑，全部浏览器会退出。请准备好新手机，完成后立即扫码重新配对。','继续重置',()=>change('reset','','验证重置所有绑定'));
  get('authLogout').onclick=()=>confirmAction('退出当前浏览器？','你的终端仍会继续运行。下次登录需要手机确认。','退出登录',()=>change('logout'));
  get('authClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{clear();list.replaceChildren();if(reset)location.reload()};
  window.checkAccess=async()=>{
    try{
      const data=await call('list');
      if(!data.disabled)get('authOpen').hidden=get('authShortcut').hidden=false;
    }catch(e){if(publicPage&&e.status===401&&!reset&&!checkingReset)location.reload()}
  };
  if(publicPage){
    get('authOpen').hidden=get('authShortcut').hidden=false;
    window.addEventListener('pageshow',e=>{if(e.persisted)window.checkAccess()});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)window.checkAccess()});
  }
  window.checkAccess();
})();
