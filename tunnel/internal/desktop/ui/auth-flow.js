'use strict';
// Both login and one-operation approvals use an expiring ticket. A preview
// never completes it. Poll using the ticket secret or the requesting browser session.
const amberAuth=(()=>{
  async function post(path,data={},signal){
    const controller=new AbortController();
    const abort=()=>controller.abort();
    if(signal?.aborted)abort();
    signal?.addEventListener('abort',abort);
    const timeout=setTimeout(abort,10000);
    try{
      const r=await fetch('/auth/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(data),signal:controller.signal,redirect:'error',cache:'no-store'});
      if(!r.ok)throw Object.assign(Error(),{status:r.status});
      return await r.json();
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort)}
  }
  function countdown(end,update,expired){
    function tick(){
      const s=Math.max(0,Math.ceil((end-Date.now())/1000));
      update(Math.floor(s/60)+':'+String(s%60).padStart(2,'0'));
      if(!s){clearInterval(timer);expired()}
    }
    const timer=setInterval(tick,500);
    tick();
    return ()=>clearInterval(timer);
  }
  function watch({end,time,poll,state,done}){
    const controller=new AbortController();
    let timer,stopped=false,scanned=false,inFlight=false,stopClock;
    function stop(){
      stopped=true;controller.abort();clearTimeout(timer);stopClock?.();
      document.removeEventListener('visibilitychange',check);
      window.removeEventListener('online',check);
    }
    function finish(status,data){
      if(stopped)return;
      stop();done(status,data);
    }
    async function check(){
      if(stopped||inFlight||document.hidden)return;
      if(Date.now()>=end)return finish('expired');
      clearTimeout(timer);
      inFlight=true;
      try{
        const reply=await poll(controller.signal);
        if(stopped)return;
        if(reply.declined)return finish('declined');
        if(!reply.waiting)return finish('approved',reply);
        scanned=!!reply.scanned;
        state(scanned?'scanned':'ready');
      }catch(error){
        if(stopped)return;
        if(error.status===401)return finish('unauthorized');
        if(error.status===403)return finish('expired');
        // Recover only by polling this same single-use ticket. Never
        // create a replacement request on a network retry.
        state('offline');
      }finally{inFlight=false}
      timer=setTimeout(check,scanned?900:1500);
    }
    stopClock=countdown(end,time,()=>finish('expired'));
    if(!stopped){
      document.addEventListener('visibilitychange',check);
      window.addEventListener('online',check);
      timer=setTimeout(check,1200);
    }
    return stop;
  }
  return {post,countdown,watch};
})();
