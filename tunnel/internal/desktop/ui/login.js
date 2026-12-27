'use strict';
(()=>{
  const get=id=>document.getElementById(id);
  get('host').textContent=location.host;
  const qr=get('qr'),again=get('again'),code=get('code'),time=get('time');
  let stop,controller,previous={};
  const labels={
    loading:['正在连接','正在获取二维码…'],
    ready:['等待扫码',''],
    scanned:['已扫码','请在手机上核对下方数字，确认登录。'],
    approved:['登录成功','正在打开工作区…'],
    offline:['正在重新连接','网络暂时中断，正在恢复本次请求。'],
    expired:['二维码已失效','请刷新二维码后重新扫码。','刷新二维码'],
    declined:['手机已拒绝','本次登录已取消。','重新登录'],
    unpaired:['尚未绑定手机','请先让服务器管理员生成首次配对码，用 Amber 扫码绑定。','已绑定，继续登录'],
    error:['暂时无法连接','请检查网络或代理设置后重试。','重试']
  };
  function show(phase){
    const [label,detail,retry]=labels[phase];
    document.body.dataset.phase=phase;
    get('message').textContent=label;get('detail').textContent=detail;
    get('notice').hidden=!detail;qr.hidden=phase!=='ready';
    get('replace').hidden=phase!=='ready'&&phase!=='scanned';
    again.hidden=!retry;again.textContent=retry||'';
    if(retry||phase==='loading'||phase==='approved'){
      qr.removeAttribute('src');code.textContent='––– –––';time.textContent='';
    }
    document.querySelectorAll('li').forEach((li,i)=>li.classList.toggle('active',i===(phase==='approved'?2:phase==='scanned'?1:0)));
  }
  function instructions(){
    get('help').textContent=matchMedia('(max-width:700px)').matches?
      '在 Amber Android 主页打开「扫码与设备 → 扫一扫」。':'用已绑定的 Amber Android 扫码，手机或电脑均可操作。';
  }
  async function start(){
    stop?.();controller?.abort();
    const request=controller=new AbortController();
    show('loading');
    const end=Date.now()+120000;
    try{
      const t=await amberAuth.post('start',previous,request.signal);
      if(request.signal.aborted)return;
      if(t.unpaired)return show('unpaired');
      previous={target:t.id,poll:t.poll};
      qr.src=t.image;code.textContent=t.code.slice(0,3)+' '+t.code.slice(3);
      show('ready');
      stop=amberAuth.watch({end,time:value=>time.textContent=value,
        poll:signal=>amberAuth.post('poll',{target:t.id,poll:t.poll},signal),
        state:phase=>{if(document.body.dataset.phase!==phase)show(phase)},
        done(phase,reply){
          if(phase==='approved'&&reply?.ok){show(phase);location.reload()}
          else show(phase==='declined'?'declined':'expired');
        }});
    }catch{if(!request.signal.aborted)show('error')}
  }
  again.onclick=get('replace').onclick=start;
  window.addEventListener('pagehide',()=>{stop?.();controller?.abort();show('loading')});
  window.addEventListener('pageshow',e=>{if(e.persisted)start()});
  matchMedia('(max-width:700px)').addEventListener('change',instructions);
  instructions();start();
})();
