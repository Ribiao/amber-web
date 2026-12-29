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
  const menu=get('chatCommands'),shortcuts=get('chatShortcuts');
  const actions=[
    ['/resume','恢复历史会话'],['/fork','从当前会话分支','codex'],
    ['/model','选择模型'],['/status','查看状态','codex','claude'],
    ['/compact','压缩上下文'],['/new','新建会话','codex']
  ];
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
  // Keep the pending acknowledgement with the draft, never with the visible
  // textarea. No DOM or transcript is retained when switching views.
  function snapshot(s){
    if(s.resume)return s.resume;
    s.edit.draft=input.value;
    return {agent:s.agent,binding:s.binding,edit:s.edit,top:nearEnd()?null:scroll.scrollTop};
  }
  function sync(t){
    if(session&&session.key!==current){
      const s=session;
      if(loaded)paused.set(s.key,{...snapshot(s),auto:true});
      close(false);
    }
    if(session&&(!t||agentOf(t)!==session.agent))close(false);
    if(!loaded)paused.clear();
    else{
      for(const [key,s] of paused){
        if(!layout.open.includes(key)||agentOf(find(key))!==s.agent)paused.delete(key);
      }
    }
    if(t&&!session&&paused.get(current)?.auto)open(t);
    isolate();
    toggle.hidden=!supports(t)&&!session;
  }
  function close(refocus=true){
    if(!session)return;
    if(refocus){
      const saved=snapshot(session);
      if(saved.binding)paused.set(session.key,{...saved,auto:false});
    }
    clearTimeout(session.timer);
    syncChatWatch(null);
    session=null;menu.hidden=true;menu.replaceChildren();
    shortcuts.setAttribute('aria-expanded','false');
    history.replaceChildren();
    input.value='';input.style.height='';input.readOnly=false;
    latest.hidden=form.hidden=true;submit.disabled=true;
    note.textContent='';back.hidden=true;
    scroll.scrollTop=0;
    header();
    eachView(v=>v.frame.contentWindow?.revealTerminal?.());
    if(refocus)focus();
  }
  function open(t){
    if(!supports(t)||current!==id(t)||session?.key===current)return;
    close(false);
    const agent=agentOf(t);
    const s=session={opened:Date.now(),key:id(t),agent,label:agents[agent],resume:paused.get(current),edit:{},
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
    if(own)row.setAttribute('aria-label','你');
    else by.append(compactTabIcon({Agent:s.agent}),node('strong',s.label));
    by.append(copy(m.text,'复制这条消息'));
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
  const limitNote=()=>node('div','仅显示最近的消息，更早的内容请在终端查看','chatLimit');
  const sameMessage=(a,b)=>a.role===b.role&&a.text===b.text;
  // The server sends a bounded tail. Reuse a suffix only if its start
  // is unambiguous and every surviving message still matches, in order.
  function droppedPrefix(old,items){
    if(!items.length)return 0;
    const start=old.findIndex(m=>sameMessage(m,items[0]));
    if(start<=0||old.length-start>=items.length)return 0;
    for(let i=start;i<old.length;i++){
      if(i>start&&sameMessage(old[i],items[0]))return 0;
      if(!sameMessage(old[i],items[i-start]))return 0;
    }
    return start;
  }
  function paint(s,data){
    const follow=!s.painted||nearEnd(),oldTop=scroll.scrollTop;
    const items=(Array.isArray(data.messages)?data.messages:[]).filter(m=>
      (m?.role==='user'||m?.role==='assistant')&&typeof m.text==='string');
    const available=!!data.available,limited=!!data.truncated;
    const emptyReady=!!(available&&data.canSend&&data.binding);
    const old=s.items,compatible=s.painted&&s.available===available;
    const prefix=compatible&&old.length<=items.length&&old.every((m,i)=>sameMessage(m,items[i]));
    const unchanged=prefix&&s.limited===limited&&old.length===items.length&&
      (!!items.length||s.emptyReason===(data.reason||'')&&s.emptyReady===emptyReady);
    if(unchanged)return;
    const drop=compatible&&available&&limited&&!prefix?droppedPrefix(old,items):0;
    const append=prefix&&s.limited===limited&&old.length>0;
    const addLimit=limited&&!s.limited;
    s.items=items;s.limited=limited;s.available=available;s.emptyReason=data.reason||'';s.emptyReady=emptyReady;s.painted=true;
    if(append||drop){
      const anchor=drop&&!follow?history.children[drop+(addLimit?0:1)]:null;
      const before=anchor?.offsetTop;
      if(drop){
        if(addLimit)history.prepend(limitNote());
        for(let i=0;i<drop;i++)history.children[1].remove();
      }
      // Share the same strings as the retained rows' copy handlers.
      const kept=old.length-drop;
      for(let i=0;i<kept;i++)items[i]=old[i+drop];
      for(let i=kept;i<items.length;i++)history.append(message(items[i],s));
      if(follow)bottom();
      else{
        if(anchor)scroll.scrollTop=oldTop+anchor.offsetTop-before;
        latest.hidden=nearEnd();
      }
      return;
    }
    const nodes=[];
    if(limited)nodes.push(limitNote());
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
  function commands(s,available=s.available){
    const q=input.value.trim().toLowerCase();
    const matches=actions.filter(([cmd,,...agents])=>cmd.startsWith(q)&&(!agents.length||agents.includes(s.agent)));
    if(input.value||!s.ready||s.edit.sending)s.browsing=false;
    s.slash=q.startsWith('/')||!!s.browsing;
    shortcuts.hidden=!!input.value;
    shortcuts.disabled=!s.ready||!!s.edit.sending;
    shortcuts.setAttribute('aria-expanded',String(!!s.browsing));
    s.matches=s.slash?matches:[];
    menu.hidden=!s.slash||!matches.length||!!s.edit.sending||!available;
    const query=s.slash?q:null;
    if(s.query!==query){
      s.query=query;s.choice=0;s.selected=false;
      menu.replaceChildren();
      if(s.slash)for(const [cmd,label] of matches){
        const b=node('button');b.type='button';
        b.append(node('code',cmd),node('span',label),icon('shell'));
        b.onmousedown=e=>e.preventDefault();
        b.onclick=()=>{
          if(!valid(s)||s.edit.sending||!s.ready)return;
          input.value=cmd;update(s);form.requestSubmit();
        };
        menu.append(b);
      }
    }
    // A bare slash only opens the picker. Never execute an implicit first item.
    s.command=s.slash&&(s.selected||q.length>1&&matches.length===1)?s.matches[s.choice]?.[0]:null;
    for(const [i,b] of Array.from(menu.children).entries()){
      b.disabled=!s.ready;
      b.classList.toggle('chosen',!!s.command&&i===s.choice);
    }
  }
  const encoder=new TextEncoder(),maxPromptBytes=16*1024;
  function promptIssue(text){
    // Each UTF-16 code unit accounts for at most three UTF-8 bytes.
    if(text.length>maxPromptBytes||(text.length*3>maxPromptBytes&&encoder.encode(text).length>maxPromptBytes))
      return '消息超过 16 KiB，请分段发送';
    if(text.trimStart().startsWith('!'))return '请在终端中执行此命令';
    if(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text))return '请移除消息中的控制字符';
    return '';
  }
  function update(s,available=s.available){
    commands(s,available);
    const issue=promptIssue(input.value);
    submit.disabled=!s.ready||!!s.edit.sending||!input.value.trim()||!!issue||s.slash&&!s.command;
    input.readOnly=!!s.edit.sending;
    note.textContent=s.edit.sending?'正在发送…':s.edit.warning||issue||s.reason||'';
    if(s.slash&&!issue&&!s.edit.warning&&s.ready&&!s.edit.sending)note.textContent=s.matches.length?'选择后在当前终端执行':'请在终端中执行此命令';
    back.textContent=s.edit.warning||s.reason?'去终端':'回到终端';
    back.hidden=!s.reason&&!s.edit.warning&&!(s.slash&&!s.matches.length)&&!input.value.trimStart().startsWith('!');
    form.hidden=!available&&!input.value;
  }
  function schedule(s){
    clearTimeout(s.timer);
    if(!valid(s)||pageActivity.hidden||s.edit.sending)return;
    if(s.dirty){
      s.dirty=false;
      s.timer=setTimeout(()=>poll(s),10);
      return;
    }
    const fast=(!s.available&&Date.now()-s.opened<4000)||Date.now()<s.fastUntil;
    // A subscription request can fail (e.g. the first transcript is not on disk yet).
    // Slow polling only after a file event on this connection and binding.
    const watching=s.watching&&s.confirmedSocket===events&&events?.readyState===WebSocket.OPEN;
    const delay=fast?250:s.available&&!s.ready?(watching?1500:700):(watching?5000:1500);
    s.timer=setTimeout(()=>poll(s),delay);
  }
  function changed(address,kind){
    const s=session;
    if(!valid(s)||s.target.address!==address||!['foreground','turn','status','chat'].includes(kind))return;
    if(kind!=='chat')s.fastUntil=Date.now()+1200;
    else if(s.watching)s.confirmedSocket=events;
    if(s.loading){s.dirty=true;return}
    if(!s.edit.sending&&!s.notified&&!pageActivity.hidden){
      s.notified=true;clearTimeout(s.timer);
      s.timer=setTimeout(()=>poll(s),kind==='chat'?10:80);
    }
  }
  async function poll(s){
    if(!valid(s)||pageActivity.hidden||s.edit.sending)return;
    clearTimeout(s.timer);
    s.loading=true;s.notified=false;
    const stamp=++s.version;
    try{
      const data=await api({op:'chat',...s.target,revision:s.revision});
      if(!valid(s)||stamp!==s.version)return;
      const binding=data.available&&typeof data.binding==='string'?data.binding:'';
      if(s.binding&&s.binding!==binding){
        // Temporary loss of identification must hide the old draft. A
        // different confirmed binding must never inherit it.
        if(!binding)s.resume=snapshot(s);
        input.value='';input.style.height='';s.edit={};s.items=[];s.painted=false;
        if(s.watching)syncChatWatch(null);
        s.watching=false;
        latest.hidden=true;scroll.scrollTop=0;
      }
      const revision=typeof data.revision==='string'?data.revision:'';
      const unchanged=data.available&&binding===s.binding&&revision&&(revision===s.revision||!!data.unchanged&&s.painted);
      s.binding=binding;s.revision=revision;
      if(chatWatchSupport&&data.available&&binding&&!s.watching){
        s.confirmedSocket=null;s.watching=true;syncChatWatch(s.target);
      }
      else if(!data.available&&s.watching){s.watching=false;syncChatWatch(null)}
      s.ready=Boolean(data.available&&data.canSend&&binding&&revision);
      s.reason=typeof data.reason==='string'&&data.reason?data.reason:
        !data.available?'当前无法显示对话，请到终端查看。':
        !s.ready?'正在回复或等待处理，请到终端继续。':'';
      const resume=s.resume;
      if(binding)s.resume=null;
      const same=!!(binding&&data.available&&resume?.binding===binding);
      if(same)s.edit=resume.edit;
      if(same&&s.edit.draft){
        input.value=s.edit.draft;
        form.hidden=false;
        input.style.height=Math.min(input.scrollHeight,144)+'px';
      }
      // Size the composer before paint computes the visible history height.
      update(s,data.available);
      if(!unchanged||!s.items.length)paint(s,data);
      if(same&&resume.top!==null){
        scroll.scrollTop=resume.top;
        latest.hidden=nearEnd();
      }
    }catch(e){
      if(!valid(s)||stamp!==s.version)return;
      // Older servers also return 409 for temporary HC outages. Let a
      // fresh terminal list decide whether this generation still exists.
      if(e.status===409)queueRefresh(40);
      s.ready=false;s.reason='连接中断，将在前台自动重试…';update(s);
    }finally{if(valid(s)&&stamp===s.version){s.loading=false;schedule(s)}}
  }
  async function deliver(edit,request,command){
    try{
      const accepted=await api(request);
      if(accepted!==true)throw Error('未确认送达，请先核对终端');
      edit.draft='';
    }catch(e){
      edit.warning=e.message||'未确认送达，请先核对终端';
    }finally{
      edit.sending=false;
    }
    const s=session;
    if(!valid(s)||s.edit!==edit)return;
    if(!edit.warning){
      if(command){close(false);focus();return}
      s.fastUntil=Date.now()+2500;
      input.value='';input.style.height='';bottom();
    }
    s.ready=false;update(s);
    poll(s);
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const s=session;
    if(!valid(s))return;
    update(s);
    if(submit.disabled)return;
    const text=s.slash?s.command:input.value;
    s.version++;s.loading=false;clearTimeout(s.timer);
    Object.assign(s.edit,{draft:input.value,sending:true,warning:''});
    update(s);
    return deliver(s.edit,{op:'chat-send',...s.target,binding:s.binding,revision:s.revision,text},s.slash);
  };
  // Browsing is transient. Do not insert a slash, send a default action,
  // or open the software keyboard just to inspect available commands.
  shortcuts.onmousedown=e=>e.preventDefault();
  shortcuts.onclick=()=>{
    if(!session?.ready||session.edit.sending||input.value)return;
    session.browsing=!session.browsing;
    update(session);
    if(session.browsing&&!touchMode)menu.querySelector('button')?.focus({preventScroll:true});
  };
  panel.addEventListener('pointerdown',e=>{
    if(!session?.browsing||menu.contains(e.target)||shortcuts.contains(e.target))return;
    session.browsing=false;update(session);
  });
  panel.addEventListener('keydown',e=>{
    if(!session?.browsing||composingKey(e))return;
    if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();
      session.browsing=false;update(session);shortcuts.focus({preventScroll:true});
    }else if(menu.contains(e.target)&&(e.key==='ArrowDown'||e.key==='ArrowUp')){
      e.preventDefault();e.stopPropagation();
      const buttons=Array.from(menu.children);
      const step=e.key==='ArrowDown'?1:-1;
      buttons[(buttons.indexOf(e.target)+step+buttons.length)%buttons.length].focus();
    }
  },true);
  input.oninput=()=>{
    if(!session)return;
    input.style.height='auto';
    input.style.height=Math.min(input.scrollHeight,144)+'px';
    session.edit.warning='';update(session);
  };
  input.onkeydown=e=>{
    if(!menu.hidden&&!composingKey(e)){
      const s=session;
      if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault();
        const step=e.key==='ArrowUp'?-1:1;
        s.choice=s.command?(s.choice+step+s.matches.length)%s.matches.length:step<0?s.matches.length-1:0;
        s.selected=true;
        update(s);menu.children[s.choice]?.scrollIntoView({block:'nearest'});return;
      }
      if(e.key==='Tab'){
        e.preventDefault();input.value=s.matches[s.choice][0];update(s);return;
      }
      if(e.key==='Escape'){e.preventDefault();input.value='';update(s);return}
    }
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
    if(pageActivity.hidden){clearTimeout(session.timer);session.version++;session.ready=false;session.watching=false;syncChatWatch(null);update(session)}
    else poll(session);
  });
  window.addEventListener('pagehide',()=>paused.clear());
  header();
  return {sync,open,close,changed,supports,opened:()=>!!session};
}
