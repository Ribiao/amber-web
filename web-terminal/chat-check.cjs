// Synthetic HC and conversations. No production service or user data is read.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test,label){
  for(let i=0;i<200;i++){if(test())return;await wait(20)}
  assert.fail('timeout: '+label);
}
async function check(browser,touch){
  const page=await browser.newPage({viewport:touch?{width:320,height:568}:{width:1240,height:820},
    hasTouch:touch,isMobile:touch,colorScheme:touch?'dark':'light'});
  page.setDefaultTimeout(6000);
  await page.clock.install();
  const errors=[],sent=[],external=[],wire=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  const now=Date.now();
  const rows=[
    {Address:'t1',Created:now-240000,Title:'界面优化',Group:'Amber',Agent:'codex',Program:'codex',State:'done',Folder:'/demo'},
    {Address:'t2',Created:now-780000,Title:'回归测试',Group:'Amber',Agent:'kimi',Program:'kimi',State:'done',Folder:'/demo'},
    {Address:'t3',Created:now-480000,Title:'移动适配',Group:'Amber',Agent:'claude',Program:'claude',State:'done',Folder:'/demo'}
  ];
  const code='cd tunnel\ngo test ./...';
  const chats={
    t1:{available:true,binding:'one',canSend:true,truncated:false,messages:[
      {role:'user',text:'怎么验证这次修改？'},
      {role:'assistant',text:'先在仓库根目录运行 **Go 测试**。\n```sh\n'+code+'\n```\n外链 https://example.com 和 <img src="https://invalid.example/spy"> 都只显示为文字。'}
    ]},
    t2:{available:true,binding:'kimi-binding',canSend:false,reason:'正在回复…',truncated:false,messages:[]},
    t3:{available:false,binding:'',canSend:false,reason:'当前会话尚未绑定',truncated:false,messages:[]}
  };
  let readError=0,delaySend=false,releaseSend;
  let reads=0,accept=true,fail=false,hold=false,held,release;
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.copied=v}}});
    Object.defineProperty(document,'hidden',{get:()=>!!top.simulateHidden});
  });
  await page.route('**/*',route=>{external.push(route.request().url());return route.abort()});
  await page.route('http://localhost/**',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(file==='api'){
      const a=route.request().postDataJSON();
      if(a.op==='list')return route.fulfill({json:rows,headers:touch?{'Amber-Chat-Watch':'1'}:{}});
      if(a.op==='new'){
        assert.equal(a.program,'codex-chat');
        const t={Address:'t5',Created:5,Title:'新对话',Group:'Amber',Agent:'codex',Program:'codex',State:'live',Folder:'/demo'};
        rows.push(t);chats.t5={available:true,binding:'new-binding',canSend:true,truncated:false,messages:[]};
        return route.fulfill({json:t});
      }
      if(a.op==='chat'){
        assert.deepEqual(Object.keys(a).sort(),['address','created','op','revision']);
        reads++;
        if(readError)return route.fulfill({status:readError,body:'无法连接本机 HC'});
        const chat=chats[a.address];
        const json={...chat,revision:chat.revision||chat.binding+'-'+chat.messages.length};
        if(a.revision===json.revision){delete json.messages;delete json.truncated}
        if(hold){
          hold=false;held();await new Promise(resolve=>{release=resolve});
        }
        return route.fulfill({json});
      }
      if(a.op==='chat-send'){
        assert.deepEqual(Object.keys(a).sort(),['address','binding','created','op','revision','text']);
        const chat=chats[a.address];
        assert.equal(a.revision,chat.binding+'-'+chat.messages.length);
        sent.push(a);
        if(delaySend)await new Promise(resolve=>{releaseSend=resolve});
        if(fail)return route.fulfill({status:409,body:'未确认送达，请先在终端核对'});
        if(!accept)return route.fulfill({json:false});
        chats[a.address].messages.push({role:'user',text:a.text});
        return route.fulfill({json:true});
      }
      return route.fulfill({json:{}});
    }
    if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
    return route.fulfill({path:path.join(ui,file==='surface'?'surface.html':file)});
  });
  const subscriptions=[];
  let eventSocket;
  await page.routeWebSocket('**/events',socket=>{
    eventSocket=socket;
    socket.onMessage(raw=>{
      const msg=JSON.parse(raw);
      if(msg.op==='watch-chat')subscriptions.push(msg.address||'');
    });
  });
  let terminal,credit=0;
  await page.routeWebSocket('**/attach',ws=>ws.onMessage(msg=>{
    if(typeof msg!=='string'){wire.push(msg.toString());return}
    const data=JSON.parse(msg);
    if(data.address){terminal=ws;ws.send(JSON.stringify('ready'))}
    if(data.op==='credit')credit+=data.count;
  }));
  const click=s=>touch?page.tap(s):page.click(s);
  const hide=hidden=>page.evaluate(value=>{
    window.simulateHidden=value;
    for(const w of [window,...Array.from(frames)])w.document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await page.goto('http://localhost/');
  await click('.recent');
  await page.waitForFunction(()=>active?.active());
  assert.equal(await page.isHidden('#chatPanel'),true,'terminal is the default view');
  await page.evaluate(()=>{
    const term=active.frame.contentWindow.amberTerminal,after=term.afterPaint;
    window.paints=0;
    term.afterPaint=ms=>{window.paints++;after(ms)};
  });
  await click('#chatToggle');
  await page.waitForSelector('.chatCode pre');
  assert.equal(await page.isVisible('#chatCompose'),true,'composer must be ready with the first snapshot');
  const covered=await page.evaluate(()=>paints);
  const payload=Buffer.from('covered-output');
  terminal.send(payload);
  await until(()=>credit===payload.length,'hidden terminal still releases credit');
  await page.clock.fastForward(100);
  assert.equal(await page.evaluate(()=>paints),covered,'chat skips covered paints');
  await click('#chatToggle');
  await page.waitForFunction(n=>paints>n,covered);
  assert.equal(await page.evaluate(()=>['codex','claude','kimi'].every(a=>conversation.supports({Agent:a}))),true);
  await click('#chatToggle');
  await page.waitForSelector('.chatCode pre');
  assert.equal((await page.textContent('.chatCode pre')).trimEnd(),code.trimEnd());
  assert.equal(await page.textContent('.chatText strong'),'Go 测试');
  assert.equal(await page.locator('#chatHistory .chatText img').count(),0);
  assert.equal(await page.locator('#chatHistory a').count(),0);
  assert.equal(await page.evaluate(()=>document.querySelector('#chatPanel').scrollWidth<=document.querySelector('#stage').clientWidth),true);
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.terminalPane')].every(p=>p.inert&&p.getAttribute('aria-hidden')==='true')),true);
  await page.evaluate(()=>focus());
  assert.equal(await page.evaluate(()=>get('chatPanel').contains(document.activeElement)),true,'covered terminal must not take focus');
  await page.keyboard.type('不得进入终端');
  assert.deepEqual(wire,[]);
  if(touch)assert.ok((await page.locator('#chatToggle').boundingBox()).height>=36);
  if(process.env.AMBER_CHAT_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_CHAT_SHOTS,(touch?'phone':'desktop')+'.png')});

  const initialReads=reads;
  await page.clock.fastForward(1400);
  assert.equal(reads,initialReads,'polling must wait for 1500ms');
  await page.clock.fastForward(100);
  await until(()=>reads===initialReads+1,'first foreground poll');
  await page.clock.fastForward(1500);
  await until(()=>reads===initialReads+2,'second foreground poll');
  // No file notification yet: the ordinary poll above must run even
  // when a native watcher was requested but the file does not yet exist.
  if(touch){
    await until(()=>subscriptions.at(-1)==='t1','watch current chat');
    const before=reads;
    eventSocket.send(JSON.stringify(['t1','chat']));
    await page.clock.fastForward(100);
    await until(()=>reads===before+1,'chat change refresh');
  }else assert.deepEqual(subscriptions,[]);
  const eventReads=reads;
  await page.evaluate(()=>conversation.changed('t1','turn'));
  await page.clock.fastForward(100);
  await until(()=>reads===eventReads+1,'turn change refresh');
  await hide(true);
  const hiddenReads=reads;
  await page.clock.fastForward(12000);
  assert.equal(reads,hiddenReads,'background polling must stop');
  await hide(false);
  await until(()=>reads===hiddenReads+1,'immediate foreground refresh');

  await click('.chatCode button');
  assert.equal(await page.evaluate(()=>window.copied.trimEnd()),code.trimEnd());
  const input=page.locator('#chatInput');
  await input.fill('<img src="https://invalid.example/spy">');
  await click('#chatSubmit');
  await page.waitForFunction(()=>document.querySelectorAll('#chatHistory article').length===3);
  assert.equal(sent.length,1);assert.equal(sent[0].binding,'one');
  assert.equal(await page.locator('.question img').count(),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('/spy')),false);
  assert.deepEqual(wire,[],'chat submission must not write to the terminal');

  fail=true;
  await input.fill('保留草稿');
  await click('#chatSubmit');
  await page.waitForFunction(()=>document.querySelector('#chatNote').textContent.includes('未确认'));
  assert.equal(await input.inputValue(),'保留草稿');
  await page.clock.fastForward(5000);
  assert.equal(sent.length,2,'a failed submission must never retry automatically');
  fail=false;accept=false;
  await click('#chatSubmit');
  await page.waitForFunction(()=>document.querySelector('#chatNote').textContent.includes('未确认'));
  assert.equal(await input.inputValue(),'保留草稿','a false acknowledgement must preserve the draft');
  assert.equal(sent.length,3);
  accept=true;

  Object.assign(chats.t1,{binding:'two',canSend:false,reason:'需要确认，请回到终端处理'});
  chats.t1.messages.push({role:'assistant',text:'```sh\n'+'echo abc '.repeat(20)+'\n```'});
  for(let i=0;i<30;i++)chats.t1.messages.push({role:'assistant',text:'模拟回复 '+i});
  await page.clock.fastForward(1500);
  await page.waitForFunction(()=>document.querySelectorAll('#chatHistory article').length>30);
  assert.equal(await input.inputValue(),'','binding changes must clear drafts');
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  assert.match(await page.textContent('#chatNote'),/终端处理/);
  assert.equal(await page.textContent('#chatReturn'),'去终端');
  assert.ok(await page.evaluate(()=>get('chatPanel').scrollWidth<=get('stage').clientWidth));
  await page.evaluate(()=>{document.querySelector('#chatScroll').scrollTop=84});
  chats.t1.messages.push({role:'assistant',text:'增加一条'});
  await page.clock.fastForward(1500);
  await page.waitForFunction(()=>document.querySelector('#chatHistory').textContent.includes('增加一条'));
  assert.equal(await page.evaluate(()=>document.querySelector('#chatScroll').scrollTop),84,'reading history must not jump');
  assert.equal(await page.isVisible('#chatLatest'),true);
  await input.fill('临时草稿一');
  await page.evaluate(()=>openTab(rows[1]));
  assert.equal(await page.isHidden('#chatPanel'),true);
  await click('#chatToggle');
  await page.waitForSelector('.chatEmpty');
  assert.equal(await input.inputValue(),'');
  await input.fill('临时草稿二');
  await page.evaluate(()=>openTab(rows[0]));
  await page.waitForSelector('#chatHistory article');
  assert.equal(await input.inputValue(),'临时草稿一');
  assert.equal(await page.evaluate(()=>get('chatScroll').scrollTop),84);
  assert.equal(await page.evaluate(()=>[localStorage,sessionStorage,window.history.state].some(v=>JSON.stringify(v).includes('临时草稿'))),false);
  chats.t2.binding='changed';
  await page.evaluate(()=>openTab(rows[1]));
  await page.waitForSelector('.chatEmpty');
  assert.equal(await input.inputValue(),'','new thread cannot inherit a paused draft');
  await click('#chatToggle');
  await page.evaluate(()=>openTab(rows[0]));
  await page.waitForSelector('#chatHistory article');
  assert.equal(await input.inputValue(),'临时草稿一');
  await click('#chatLatest');
  assert.equal(await page.evaluate(()=>get('chatScroll').scrollHeight-get('chatScroll').clientHeight-get('chatScroll').scrollTop<2),true);

  const windowed=Array.from({length:100},(_,i)=>({role:'assistant',text:'row-'+i+'!'}));
  Object.assign(chats.t1,{messages:windowed,revision:'full'});
  await page.clock.fastForward(1500);
  await page.waitForFunction(()=>get('chatHistory').querySelectorAll('article').length===100);
  for(const drop of [1,3]){
    const top=await page.evaluate(()=>{
      const items=[...get('chatHistory').querySelectorAll('article')];
      window.kept=items.slice(0);
      get('chatScroll').scrollTop=items[12].offsetTop;
      return items[14].getBoundingClientRect().top;
    });
    windowed.splice(0,drop);
    for(let n=0;n<drop;n++)windowed.push({role:'assistant',text:'tail-'+drop+'-'+n});
    Object.assign(chats.t1,{revision:'shift-'+drop,truncated:true});
    await page.clock.fastForward(1500);
    await page.waitForFunction(d=>get('chatHistory').textContent.includes('tail-'+d+'-0'),drop);
    assert.equal(await page.locator('.chatLimit').count(),1);
    assert.equal(await page.locator('#chatHistory article').count(),100);
    assert.equal(await page.evaluate(()=>kept.filter(el=>el.isConnected).length),100-drop);
    assert.ok(Math.abs(await page.evaluate(()=>kept[14].getBoundingClientRect().top)-top)<=1);
  }
  windowed.shift();
  windowed[10]={role:'assistant',text:'改写已有消息'};
  windowed.push({role:'user',text:'新的末尾'});
  chats.t1.revision='rewritten';
  await page.clock.fastForward(1500);
  await page.waitForFunction(()=>get('chatHistory').textContent.includes('新的末尾'));
  assert.equal(await page.evaluate(()=>kept.some(el=>el.isConnected)),false,'divergent window must rebuild');
  assert.equal(await page.locator('#chatHistory article').nth(10).locator('.chatText').textContent(),'改写已有消息');
  windowed[5]=windowed[1];
  chats.t1.revision='duplicates';
  await page.clock.fastForward(1500);
  await page.waitForFunction(text=>get('chatHistory').querySelectorAll('article')[5].textContent.includes(text),windowed[1].text);
  await page.evaluate(()=>{window.kept=[...get('chatHistory').querySelectorAll('article')]});
  windowed.shift();
  windowed.push({role:'assistant',text:'重复消息之后'});
  chats.t1.revision='ambiguous';
  await page.clock.fastForward(1500);
  await page.waitForFunction(()=>get('chatHistory').textContent.includes('重复消息之后'));
  assert.equal(await page.evaluate(()=>kept.some(el=>el.isConnected)),false,'ambiguous overlap must rebuild');

  await click('#chatToggle');
  assert.equal(await page.locator('#chatHistory article').count(),0);
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.terminalPane')].every(p=>!p.inert&&!p.hasAttribute('aria-hidden'))),true);
  const closedReads=reads;
  await page.clock.fastForward(5000);
  assert.equal(reads,closedReads,'closed conversations must stop polling');

  const started=new Promise(resolve=>{held=resolve});
  hold=true;
  await click('#chatToggle');await started;
  await page.evaluate(()=>openTab(rows[1]));
  release();
  await page.waitForFunction(()=>current==='t2#'+rows[1].Created);
  assert.equal(await page.isHidden('#chatPanel'),true);
  assert.equal(await page.textContent('#chatHistory'),'','a stale response must not cross terminals');

  await page.evaluate(()=>openTab(rows[2]));
  await page.evaluate(()=>showTabMenu(rows[2],document.querySelector('.tabTarget')));
  assert.match(await page.textContent('[data-action=chat]'),/查看对话/);
  await click('[data-action=chat]');
  await page.waitForSelector('.chatEmpty');
  assert.match(await page.textContent('.chatEmpty'),/Claude/);
  assert.match(await page.textContent('.chatEmpty'),/当前会话尚未绑定/);
  await click('.chatEmpty button');
  assert.equal(await page.isHidden('#chatPanel'),true);

  await page.evaluate(()=>newTab('Amber'));
  const options=await page.locator('#fields select').nth(0).locator('option').allTextContents();
  assert.deepEqual(options,['shell','codex','claude','kimi','agy']);
  const launcher=page.locator('#fields select').nth(0), mode=page.locator('#fields select').nth(2);
  for(const agent of ['shell','agy','kimi','claude','codex']){
    await launcher.selectOption(agent);
    const chat=['kimi','claude','codex'].includes(agent);
    assert.equal(await mode.isDisabled(),!chat);
    assert.equal(await mode.inputValue(),chat?'对话':'终端');
  }
  await mode.selectOption('终端');
  assert.equal(await mode.inputValue(),'终端');
  await mode.selectOption('对话');
  await click('#confirm');
  await page.waitForFunction(()=>current==='t5#5'&&!get('chatPanel').hidden);
  assert.match(await page.locator('#chatInput').getAttribute('placeholder'),/Codex/);
  await page.waitForFunction(()=>get('chatCompose').hidden===false);
  // Interrupt a read and switch views. Never show a draft until the
  // binding has been confirmed again.
  const resumeChat=async()=>{
    await page.evaluate(()=>conversation.changed('t5','turn'));
    await page.clock.fastForward(200);
  };
  await input.fill('mode draft');
  await click('#chatToggle');await click('#chatToggle');
  await page.waitForFunction(()=>get('chatInput').value==='mode draft');
  for(const status of [503,409]){
    readError=status;
    await resumeChat();
    await page.waitForFunction(()=>get('chatNote').textContent.includes('重试'));
    assert.equal(await input.inputValue(),'mode draft');
    assert.ok(await page.isDisabled('#chatSubmit'));
    readError=0;
    await resumeChat();
    await page.waitForFunction(()=>!get('chatSubmit').disabled);
  }
  const identified=chats.t5;
  chats.t5={available:false,messages:[],reason:'临时未确认'};
  await resumeChat();
  await page.waitForFunction(()=>get('chatCompose').hidden);
  assert.equal(await input.inputValue(),'');
  chats.t5=identified;
  await resumeChat();
  await page.waitForFunction(()=>get('chatInput').value==='mode draft');
  // Delayed failure on another tab, then a successful acknowledgement
  // while this tab has already been reopened.
  for(const failure of [true,false]){
    const n=sent.length;
    fail=failure;delaySend=true;releaseSend=null;
    await click('#chatSubmit');
    await until(()=>!!releaseSend);
    await page.evaluate(()=>openTab(rows[1]));
    await page.waitForFunction(()=>current.startsWith('t2#'));
    if(failure){
      const reply=page.waitForResponse(r=>r.status()===409&&r.request().postDataJSON()?.op==='chat-send');
      releaseSend();await reply;
    }
    assert.notEqual(await input.inputValue(),'mode draft');
    await page.evaluate(()=>openTab(rows.at(-1)));
    await page.waitForFunction(()=>!get('chatCompose').hidden);
    if(failure){
      await page.waitForFunction(()=>get('chatNote').textContent.includes('未确认'));
      assert.equal(await input.inputValue(),'mode draft');
    }else{
      assert.ok(await page.isDisabled('#chatSubmit'));
      releaseSend();
      await page.waitForFunction(()=>!get('chatInput').value&&!get('chatInput').readOnly);
    }
    assert.equal(sent.length,n+1);
    delaySend=false;
  }
  await page.waitForFunction(()=>!get('chatShortcuts').disabled);
  const sentBeforeMenu=sent.length;
  await input.fill('中'.repeat(5461)+'a');
  assert.equal(await page.isDisabled('#chatSubmit'),false);
  await input.fill('中'.repeat(5462));
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  assert.match(await page.textContent('#chatNote'),/16 KiB/);
  await input.fill('!echo');
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  assert.equal(await page.isVisible('#chatReturn'),true);
  await input.fill('/');
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  await input.press(touch?'Control+Enter':'Enter');
  await page.evaluate(()=>get('chatCompose').requestSubmit());
  assert.equal(sent.length,sentBeforeMenu);
  await input.press('ArrowDown');
  assert.equal(await page.isDisabled('#chatSubmit'),false);
  assert.equal(sent.length,sentBeforeMenu);
  await input.fill('');
  await click('#chatShortcuts');
  await page.waitForSelector('#chatCommands button');
  assert.equal(await input.inputValue(),'','browsing commands must not change the draft');
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  if(touch)await page.tap('#chatScroll',{position:{x:18,y:20}});
  else{
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(()=>document.activeElement.querySelector('code').textContent),'/fork');
    await page.keyboard.press('Escape');
  }
  assert.equal(await page.isHidden('#chatCommands'),true);
  assert.equal(sent.length,sentBeforeMenu);
  await input.fill('仍在输入');
  assert.equal(await page.isHidden('#chatShortcuts'),true);
  await input.fill('/unknown');
  assert.equal(await page.isDisabled('#chatSubmit'),true);
  await input.fill('/');
  assert.ok(await page.locator('#chatCommands button').count()>=4);
  await input.fill('/res');
  assert.equal(await page.locator('#chatCommands button').count(),1);
  assert.equal(await page.textContent('#chatCommands code'),'/resume');
  if(touch)await click('#chatCommands button');
  else await input.press('Enter');
  await page.waitForFunction(()=>get('chatPanel').hidden);
  assert.equal(sent.at(-1).text,'/resume');
  assert.equal(sent.at(-1).binding,'new-binding');
  await click('#chatToggle');
  rows.pop();
  await page.evaluate(()=>refresh());
  await page.waitForFunction(()=>!current);
  assert.equal(await page.textContent('#chatHistory'),'','ending a terminal must clear its conversation');
  assert.equal(await page.isHidden('#chatPanel'),true);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS',touch?'touch':'desktop','chat protocol, polling, focus, copy, drafts, scroll, stale responses and launch');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{await check(browser,false);await check(browser,true)}finally{await browser.close()}
})();
