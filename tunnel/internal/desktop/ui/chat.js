'use strict';
// One projection per selected terminal. Nothing here is persisted, including
// drafts, bindings, message snapshots and the DOM used for copying.
function createConversation(){
  const panel=get('chatPanel'),toggle=get('chatToggle'),scroll=get('chatScroll');
  const history=get('chatHistory'),latest=get('chatLatest'),note=get('chatNote');
  const form=get('chatCompose'),input=get('chatInput'),submit=get('chatSubmit'),back=get('chatReturn');
  const agents={codex:'Codex',claude:'Claude',kimi:'Kimi'};
  const agentOf=t=>t?.Agent;
  const supports=t=>Object.hasOwn(agents,agentOf(t));
  // Inactive tabs retain no message DOM or polling. Restore transient
  // input only after the server confirms the very same conversation.
  const paused=new Map();
  let session=null;
  function valid(s){return !!s&&s===session&&current===s.key&&!!find(s.key)}
  function isolate(){
    for(const pane of get('stage').querySelectorAll('.terminalPane')){
      pane.inert=!!session;
      if(session)pane.setAttribute('aria-hidden','true');else pane.removeAttribute('aria-hidden');
    }
  }
  function header(){
    const label=session?'终端':'对话';
    toggle.title=session?'回到终端':'查看对话';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-pressed',String(!!session));
    toggle.replaceChildren(icon(session?'shell':'chat'),node('span',label));
    panel.hidden=!session;
    isolate();
    document.body.classList.toggle('chatMode',!!session);
  }
  function sync(t){
    if(session&&session.key!==current){
      const s=session;
      paused.set(s.key,s.resume||{agent:s.agent,binding:s.binding,
        draft:s.sending?'':input.value,top:nearEnd()?null:scroll.scrollTop});
      close(false);
    }
    if(session&&(!t||agentOf(t)!==session.agent))close(false);
    if(loaded){
      for(const [key,s] of paused){
        if(!layout.open.includes(key)||agentOf(find(key))!==s.agent)paused.delete(key);
      }
    }
    if(t&&!session&&paused.has(current))open(t);
    isolate();
    toggle.hidden=!supports(t)&&!session;
  }
  function close(refocus=true){
    if(!session)return;
    clearTimeout(session.timer);
    session=null;
    history.replaceChildren();
    input.value='';input.style.height='';input.readOnly=false;
    latest.hidden=form.hidden=true;submit.disabled=true;
    note.textContent='';back.hidden=true;
    scroll.scrollTop=0;
    header();
    if(refocus)focus();
  }
  function open(t){
    if(!supports(t)||current!==id(t)||session?.key===current)return;
    close(false);
    const agent=agentOf(t);
    const s=session={key:id(t),agent,label:agents[agent],resume:paused.get(current),
      target:{address:t.Address,created:t.Created},binding:'',revision:'',ready:false,version:0,items:[],painted:false};
    paused.delete(current);
    toggle.hidden=false;
    header();
    note.textContent='正在确认会话…';
    input.placeholder='给 '+s.label+' 发消息';
    input.readOnly=false;
    scroll.focus({preventScroll:true});
    poll(s);
  }
  function copy(text,title){
    const b=btn(title,async()=>{
      try{
        await copyPath(text);
        b.replaceChildren(icon('check'));
        setTimeout(()=>b.replaceChildren(icon('copy')),1200);
      }catch{warn('请选中文字后复制')}
    },'copy');
    return b;
  }
  // Keep markdown local: no HTML, remote resources or navigation. Bound
  // formatting work even for pathological strings of markup characters.
  function prose(text,own){
    const el=node('div','','chatText');
    if(own){el.textContent=text;return el}
    let start=0;
    for(const match of text.matchAll(/^#{1,4} ([^\n]+)|\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60/gm)){
      if(el.childElementCount>=256)break;
      el.append(text.slice(start,match.index),node(match[3]?'code':'strong',match[1]||match[2]||match[3],match[1]?'chatHeading':''));
      start=match.index+match[0].length;
    }
    el.append(text.slice(start));
    return el;
  }
  function message(m,s){
    const own=m.role==='user',row=node('article','',own?'question':'answer');
    const by=node('div','','chatBy');
    if(!own)by.append(compactTabIcon({Agent:s.agent}));
    by.append(node('strong',own?'你':s.label),copy(m.text,'复制这条消息'));
    row.append(by);
    // Text nodes only, even for model-generated markup, links and images.
    let blocks=m.text.split(/^\x60{3}([^\n]*)\n?/gm);
    if(blocks.length>129)blocks=[m.text];
    for(let i=0;i<blocks.length;i+=2){
      const text=blocks[i];
      if(!text.trim())continue;
      if(i%4===0)row.append(prose(text.trimEnd(),own));
      else{
        const code=node('div','','chatCode'),bar=node('div');
        bar.append(node('span',blocks[i-1].trim().slice(0,32)||'代码'),copy(text,'复制代码'));
        code.append(bar,node('pre',text.trimEnd()));row.append(code);
      }
    }
    return row;
  }
  function bottom(){scroll.scrollTop=scroll.scrollHeight;latest.hidden=true}
  function nearEnd(){return scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<52}
  function paint(s,data){
    const follow=!s.painted||nearEnd(),oldTop=scroll.scrollTop;
    const items=(Array.isArray(data.messages)?data.messages:[]).filter(m=>
      (m?.role==='user'||m?.role==='assistant')&&typeof m.text==='string');
    const available=!!data.available,limited=!!data.truncated;
    const emptyReady=!!(available&&data.canSend&&data.binding);
    const old=s.items,append=s.painted&&s.available===available&&s.limited===limited&&
      old.length>0&&old.length<items.length&&old.every((m,i)=>items[i].role===m.role&&items[i].text===m.text);
    const unchanged=s.painted&&s.available===available&&s.limited===limited&&old.length===items.length&&
      old.every((m,i)=>items[i].role===m.role&&items[i].text===m.text)&&
      (!!items.length||s.emptyReason===(data.reason||'')&&s.emptyReady===emptyReady);
    if(unchanged)return;
    s.items=items;s.limited=limited;s.available=available;s.emptyReason=data.reason||'';s.emptyReady=emptyReady;s.painted=true;
    if(append){
      for(const m of items.slice(old.length))history.append(message(m,s));
      if(follow)bottom();else latest.hidden=nearEnd();
      return;
    }
    const nodes=[];
    if(limited)nodes.push(node('div','仅显示最近的消息，更早的内容请在终端查看','chatLimit'));
    if(!items.length){
      const empty=node('div','','chatEmpty');
      empty.append(compactTabIcon({Agent:s.agent}),node('strong',s.label),
        node('span',emptyReady?'发送第一条消息，开始对话。':data.reason||(available?'还没有可显示的对话。':'请在终端确认当前会话。')));
      if(!available){
        const go=btn('去终端',()=>close(),'shell');go.append('去终端');empty.append(go);
      }
      nodes.push(empty);
    }
    for(const m of items)nodes.push(message(m,s));
    history.replaceChildren(...nodes);
    if(follow)bottom();
    else{scroll.scrollTop=oldTop;latest.hidden=nearEnd()}
  }
  function update(s){
    submit.disabled=!s.ready||s.sending||!input.value.trim();
    input.readOnly=!!s.sending;
    note.textContent=s.sending?'正在发送…':s.warning||s.reason||'';
    back.textContent=s.warning||s.reason?'去终端':'回到终端';
    back.hidden=!s.reason&&!s.warning;
    form.hidden=!s.available&&!input.value;
  }
  function schedule(s){
    clearTimeout(s.timer);
    if(valid(s)&&!pageActivity.hidden&&!s.sending)s.timer=setTimeout(()=>poll(s),1500);
  }
  async function poll(s){
    if(!valid(s)||pageActivity.hidden||s.sending)return;
    clearTimeout(s.timer);
    const stamp=++s.version;
    try{
      const data=await api({op:'chat',...s.target,revision:s.revision});
      if(!valid(s)||stamp!==s.version)return;
      const binding=typeof data.binding==='string'?data.binding:'';
      if(s.binding&&s.binding!==binding){
        input.value='';input.style.height='';s.warning='';s.items=[];s.painted=false;
        latest.hidden=true;scroll.scrollTop=0;
      }
      const revision=typeof data.revision==='string'?data.revision:'';
      const unchanged=data.available&&binding===s.binding&&revision&&revision===s.revision;
      s.binding=binding;s.revision=revision;
      s.ready=Boolean(data.available&&data.canSend&&binding&&revision);
      s.reason=typeof data.reason==='string'&&data.reason?data.reason:
        !data.available?'当前无法显示对话，请到终端查看。':
        !s.ready?'正在回复或等待处理，请到终端继续。':'';
      const resume=s.resume;
      s.resume=null;
      const same=!!(binding&&data.available&&resume?.binding===binding);
      if(same&&resume.draft){
        input.value=resume.draft;
        form.hidden=false;
        input.style.height=Math.min(input.scrollHeight,144)+'px';
      }
      update(s);
      if(!unchanged||!s.items.length)paint(s,data);
      if(same&&resume.top!==null){
        scroll.scrollTop=resume.top;
        latest.hidden=nearEnd();
      }
    }catch(e){
      if(!valid(s)||stamp!==s.version)return;
      if(e.status===409){close();warn('终端已变化，请重新打开对话');return}
      s.ready=false;s.reason='连接中断，将在前台自动重试…';update(s);
    }finally{if(valid(s)&&stamp===s.version)schedule(s)}
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    const s=session,text=input.value;
    if(!valid(s)||!s.ready||s.sending||!text.trim())return;
    s.version++;s.sending=true;s.warning='';clearTimeout(s.timer);update(s);
    try{
      const accepted=await api({op:'chat-send',...s.target,binding:s.binding,revision:s.revision,text});
      if(accepted!==true)throw Error('未确认送达，请先核对终端');
      if(!valid(s))return;
      input.value='';input.style.height='';bottom();
    }catch(e){
      if(valid(s))s.warning=e.message||'未确认送达，请先核对终端';
    }finally{
      if(valid(s)){
        s.sending=false;s.ready=false;update(s);
        poll(s);
      }
    }
  };
  input.oninput=()=>{
    if(!session)return;
    input.style.height='auto';
    input.style.height=Math.min(input.scrollHeight,144)+'px';
    session.warning='';update(session);
  };
  input.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!composingKey(e)&&(!touchMode||e.metaKey||e.ctrlKey)){
      e.preventDefault();form.requestSubmit();
    }
  };
  submit.append(icon('up'));
  latest.onclick=bottom;
  scroll.onscroll=()=>{if(session)latest.hidden=nearEnd()};
  back.onclick=()=>close();
  toggle.onclick=()=>session?close():open(find(current));
  pageActivity.addEventListener('change',()=>{
    if(!session)return;
    if(pageActivity.hidden){clearTimeout(session.timer);session.version++;session.ready=false;update(session)}
    else poll(session);
  });
  window.addEventListener('pagehide',()=>paused.clear());
  header();
  return {sync,open,close,supports,opened:()=>!!session};
}
