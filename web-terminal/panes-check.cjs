// Real Ghostty and pointer interactions with deterministic per-terminal peers.
// No connection is made to the developer's HC server.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const errors=[];
const box=async locator=>locator.boundingBox();
const shot=async(page,name)=>{
  if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,'panes-'+name+'.png'),scale:'css'});
};
function list(){
  return ['分析日志','前端调试','回归测试','构建服务','独立任务'].map((Title,i)=>({
    Address:'t'+(i+1),Created:Date.now()-((i+1)*180000),State:['working','live','idle','live','done'][i],
    Program:['codex','zsh','claude','zsh','codex'][i],Agent:['codex','','claude','','codex'][i],
    Title,Group:'Amber',Folder:'/work/Amber'
  }));
}
const key=t=>t.Address+'#'+t.Created;
const pane=a=>'.terminalPane[data-address="'+a+'"]:not([hidden])';
const ready=(page,address,count)=>page.waitForFunction(([a,n])=>current?.startsWith(a+'#')&&active?.active()&&
  mounted.size===n&&[...mounted.values()].every(s=>s.view?.connected()),[address,count]);
async function fixture(browser,records,shared,viewport,touch=false){
  const page=await browser.newPage({viewport,hasTouch:touch,isMobile:touch,colorScheme:'dark'});
  const wire=[],actions=[],streams=new Map(),inputs=[],credits=new Map();
  let events;
  page.setDefaultTimeout(5000);
  page.on('pageerror',err=>{errors.push(err.message);console.error(err)});
  await page.route('http://localhost/**',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
    if(file==='api'){
      const data=route.request().postDataJSON();
      if(data.op==='list')return route.fulfill({json:{tabs:records,groups:shared.groups}});
      if(data.op==='panes'){
        const {keys,groups}=data.change;
        shared.groups=shared.groups.filter(g=>!g.some(k=>keys.includes(k))).concat(groups);
        return route.fulfill({json:true});
      }
      actions.push(data);
      if(data.op==='new'){
        const t={...records[0],Address:'t'+(records.length+1),Created:Date.now(),Title:'新终端',Program:'zsh',Agent:''};
        records.push(t);return route.fulfill({json:t});
      }
      return route.fulfill({status:400,body:'unexpected API call'});
    }
    if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
    return route.fulfill({path:path.join(ui,file==='surface'?'surface.html':file)});
  });
  await page.routeWebSocket('**/events',ws=>{events=ws});
  await page.routeWebSocket('**/attach',ws=>{
    let address;
    ws.onMessage(msg=>{
      if(typeof msg!=='string'){inputs.push([address,msg.toString()]);return}
      const m=JSON.parse(msg);
      if(m.op==='credit'){credits.set(address,(credits.get(address)||0)+m.count);return}
      if(m.address){
        address=m.address;streams.set(address,ws);ws.send('"ready"');
        const row=records.find(t=>t.Address===address);
        ws.send(Buffer.from('\x1b[32m~/Amber\x1b[0m  ❯  '+row.Program+'\r\n\r\n\x1b[36m'+row.Title+'\x1b[0m · '+address+'\r\n'));
      }
      wire.push({address,...m});
    });
  });
  await page.goto('http://localhost/');
  await page.waitForFunction(()=>loaded);
  const open=async(i,n=1)=>{
    await page.locator('#recents .recent').filter({hasText:records[i].Title}).first().click();
    await ready(page,records[i].Address,n);
  };
  return {page,streams,wire,inputs,actions,credits,open,notify:()=>events.send('["","panes"]')};
}
async function split(page,who,side='right'){
  await page.click('#paneSplit');
  await page.click('#tabCommands [data-side='+side+']');
  if(who)await page.click('#tabCommands [data-address='+who+']');
  else await page.click('[data-action=newPane]');
}
async function drag(page,from,to,x=.92,y=.5){
  const src=await box(page.locator(from)),dest=await box(page.locator(to));
  assert.ok(src&&dest);
  const tx=dest.x+dest.width*x,ty=dest.y+dest.height*y;
  await page.mouse.move(src.x+src.width/2,src.y+src.height/2);
  await page.mouse.down();
  await page.mouse.move(tx,ty,{steps:12});
  await page.mouse.move(tx+1,ty);
  await page.waitForSelector('.paneDropHint');
  await page.mouse.up();
}
async function desktop(browser){
  const shared={groups:[]},records=list();
  const {page:p,streams,wire,inputs,actions,open,credits}=await fixture(browser,records,shared,{width:1440,height:900});
  await open(0);
  const first=await p.evaluateHandle(()=>active);
  await split(p,'t2');await ready(p,'t2',2);
  await p.waitForFunction(()=>pendingGroups===0);
  assert.deepEqual(shared.groups,[records.slice(0,2).map(key)]);
  assert.equal(await p.locator('.tab').count(),4);
  assert.equal(await p.innerText('.paneCount'),'2/2');
  assert.ok(await p.evaluate(v=>mounted.get(id(rows[0])).view===v,first));
  const firstPane=p.locator(pane('t1')+' iframe');
  const secondPane=p.locator(pane('t2')+' iframe');
  const second=await p.evaluateHandle(()=>active);
  const old=await box(firstPane);
  await p.waitForTimeout(220);
  await p.evaluate(()=>refresh());
  const divider=p.locator('.paneSeparator'),bar=await box(divider);
  const n=wire.filter(m=>m.op==='size').length;
  await p.mouse.move(bar.x+2,bar.y+30);await p.mouse.down();
  await p.mouse.move(bar.x-100,bar.y+30,{steps:10});await p.waitForTimeout(170);
  assert.deepEqual(await box(firstPane),old);
  assert.equal(wire.filter(m=>m.op==='size').length,n);
  await p.mouse.up();
  await p.waitForTimeout(250);
  const resized=await box(firstPane);
  assert.ok(old.width-resized.width>90);
  assert.ok(await p.evaluate(()=>read('layout',{}).panes[0].ratio<.48));
  assert.equal(wire.filter(m=>m.op==='size').length,n+2,'one resize per affected terminal');
  await divider.focus();await p.keyboard.press('ArrowRight');
  assert.ok((await box(firstPane)).width>resized.width);
  await divider.dblclick();
  assert.ok(Math.abs((await box(firstPane)).width-(await box(secondPane)).width)<=1);
  await p.waitForTimeout(190);
  const before=wire.length;
  await firstPane.click({position:{x:50,y:60}});await ready(p,'t1',2);
  await p.keyboard.type('xy');
  await secondPane.click({position:{x:60,y:90}});await ready(p,'t2',2);
  const cdp=await p.context().newCDPSession(p);
  await cdp.send('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
  assert.ok(await p.evaluate(()=>active.frame.contentDocument.querySelector('textarea').hasAttribute('data-preedit')));
  await cdp.send('Input.insertText',{text:'你'});
  await p.evaluate(()=>{
    const transfer=new DataTransfer();transfer.setData('text/plain','abc');
    const view=active.frame.contentWindow;
    view.document.dispatchEvent(new view.ClipboardEvent('paste',{clipboardData:transfer}));
    mounted.get(id(rows[0])).view.message({op:'input',text:'not focused'});
  });
  await p.waitForTimeout(120);
  assert.deepEqual(inputs,[['t1','x'],['t1','y'],['t2','你'],['t2','abc']]);
  assert.equal(wire.length,before,'focus change does not reattach or resize');
  await p.waitForTimeout(180);
  await split(p,'t3','bottom');await ready(p,'t3',3);
  await drag(p,'.tabTarget[aria-label*=" · t4 · "]',pane('t1'),.5,.94);
  await ready(p,'t4',4);
  assert.equal(await p.locator('#paneSplit').isVisible(),false);
  assert.equal(await p.locator('.paneSeparator').count(),3);
  assert.equal(await p.locator('.tab').count(),2);
  assert.equal(await p.evaluate(()=>joinPane(id(rows[4]),current,'bottom')),false);
  assert.equal(await p.locator('.terminalPane:visible').count(),4);
  assert.ok(await p.evaluate(v=>mounted.get(id(rows[1])).view===v,second));
  assert.equal(await p.evaluate(()=>[...mounted.values()].filter(s=>s.view.frame.contentDocument.getElementById('dock').offsetWidth>0).length),1);
  await p.evaluate(()=>keyTools.showDraft('only t4'));
  const draft=await box(p.locator('#tools')),target=await box(p.locator(pane('t4')));
  assert.ok(draft.x>=target.x&&draft.x+draft.width<=target.x+target.width&&draft.y>=target.y);
  await p.click('#discard');
  await p.evaluate(()=>get('toast').hidden=true);
  await shot(p,'desktop');
  await drag(p,pane('t3')+' .paneLabel',pane('t1'),.5,.5);
  await ready(p,'t3',4);
  assert.equal(await p.inputValue('#draftText'),'');
  assert.equal(wire.filter(m=>!m.op).length,4,'moving keeps existing renderers');
  assert.ok((await box(p.locator(pane('t3')))).y<(await box(p.locator(pane('t2')))).y+2);
  await p.dblclick(pane('t1')+' .paneLabel');await ready(p,'t1',1);
  assert.equal(await p.locator('.terminalPane:visible').count(),1);
  assert.equal(await p.locator('#paneRestore').isVisible(),true);
  const stashed=credits.get('t2')||0;
  streams.get('t2').send(Buffer.from('paused-data'));
  await p.waitForTimeout(260);
  assert.equal(credits.get('t2'),stashed);
  await p.click('#paneRestore');await ready(p,'t1',4);
  await p.waitForTimeout(300);
  assert.equal(credits.get('t2'),stashed+11);
  await p.click(pane('t4')+' .paneLabel');await ready(p,'t4',4);
  assert.equal(await p.inputValue('#draftText'),'only t4');
  await p.click(pane('t1')+' .paneLabel');await ready(p,'t1',4);
  await p.evaluate(()=>window.savedFrames=[...mounted.values()].map(s=>s.view.frame));
  await p.setViewportSize({width:620,height:760});await ready(p,'t1',1);
  assert.equal(await p.locator('.paneSeparator').count(),0);
  await p.click('.paneCount');await p.click('#tabCommands [data-address=t3]');await ready(p,'t3',1);
  await p.setViewportSize({width:1440,height:900});await ready(p,'t3',4);
  assert.ok(await p.evaluate(()=>[...mounted.values()].every(s=>savedFrames.includes(s.view.frame))));
  await p.waitForFunction(()=>pendingGroups===0);
  const grip=await box(p.locator(pane('t1')+' .paneLabel'));
  const strip=await box(p.locator('main>header'));
  await p.mouse.move(grip.x+20,grip.y+grip.height/2);
  await p.mouse.down();await p.mouse.move(strip.x+strip.width-130,strip.y+20,{steps:12});
  await p.mouse.up();await ready(p,'t1',1);
  await p.waitForFunction(()=>pendingGroups===0);
  assert.equal(await p.locator('.tab').count(),3);
  await drag(p,'.tab:has(.paneCount) button:first-child',pane('t1'));
  await ready(p,'t3',4);
  await p.waitForFunction(()=>pendingGroups===0);
  const tree=await p.evaluate(()=>JSON.stringify(layout.panes));
  await p.reload();await ready(p,'t3',4);
  assert.equal(await p.evaluate(()=>JSON.stringify(layout.panes)),tree);
  console.log('PASS split, real drag, nested layout, 4-pane limit, focus/IME/paste, resize-on-release, maximize, compact and reload');
  await streams.get('t2').close({code:1011});
  await p.waitForFunction(()=>!mounted.get(id(rows[1])).view.connected());
  await ready(p,'t3',4);
  assert.equal(wire.filter(v=>v.address==='t2'&&!v.op).length,3);
  assert.equal(wire.filter(v=>v.address==='t3'&&!v.op).length,2);
  await streams.get('t2').close({code:4004});
  await p.waitForSelector(pane('t2')+' .paneNotice button');
  assert.equal(await p.evaluate(()=>current),key(records[2]));
  await p.locator(pane('t2')+' .paneNotice button').first().click();
  await ready(p,'t3',4);
  await p.click(pane('t2')+' .paneOptions');await p.click('[data-action=extract]');await ready(p,'t2',1);
  assert.equal(await p.locator('.tab').count(),3);
  await p.click('.tab:has(.paneCount) button:first-child');await ready(p,'t3',3);
  const stale=key(records[2]);records[2].Created++;
  await p.evaluate(()=>refresh());
  await p.waitForFunction(()=>mounted.size===2&&active?.active());
  assert.ok(await p.evaluate(k=>!warm.has(k)&&!mounted.has(k)&&!panes.groups().flat().includes(k),stale));
  await p.click('.tab.active .tabTarget',{button:'right'});await p.click('[data-action=hide]');await p.waitForFunction(()=>mounted.size===1);
  assert.deepEqual(actions,[]);
  await split(p,null,'bottom');
  assert.equal(await p.locator('#fields input').inputValue(),'/work/Amber');
  await p.click('#confirm');await ready(p,'t6',2);
  assert.deepEqual(actions,[{op:'new',program:'shell',folder:'/work/Amber'}]);
  await p.waitForFunction(()=>pendingGroups===0);
  await p.close();
  console.log('PASS pane-specific failure, independent retry, extract, stale generation, close without kill and new terminal');
}
async function touch(browser,tablet){
  const records=list(),shared={groups:[records.slice(0,3).map(key)]};
  const viewport=tablet?{width:1024,height:768}:{width:390,height:844};
  const {page:p,wire,open,notify}=await fixture(browser,records,shared,viewport,true);
  await open(0,tablet?3:1);
  assert.equal(await p.locator('.paneTop:visible').count(),tablet?3:0);
  assert.equal(await p.locator('.tab').count(),3);
  assert.equal(await p.innerText('.paneCount'),'1/3');
  if(!tablet){
    assert.equal(await p.locator('#paneSplit').isVisible(),false);
    assert.equal(wire.filter(x=>!x.op).length,1);
    await shot(p,'mobile');
    await p.tap('.paneCount');await shot(p,'picker');
    assert.equal(await p.locator('.paneChoice').count(),3);
    await p.tap('.paneChoice[data-address=t3]');await ready(p,'t3',1);
    assert.equal(await p.innerText('.paneCount'),'3/3');
    await p.setViewportSize({width:844,height:390});
    await p.waitForTimeout(230);
    assert.equal(await p.locator('.terminalPane:visible').count(),1);
    assert.equal(await p.locator('.paneSeparator').count(),0);
    assert.deepEqual(wire.filter(x=>!x.op).map(x=>x.address),['t1','t3']);
    await p.evaluate(()=>{
      window.alerts=[];
      window.Notification=class {static permission='granted';constructor(title){alerts.push(title)}};
      layout.notify=true;
    });
    shared.groups=[records.slice(1,3).map(key)];notify();
    await p.waitForFunction(()=>get('tabs').querySelector('.paneCount')?.innerText==='2/2');
    assert.deepEqual(await p.evaluate(()=>alerts),[],'layout sync must not raise a task notification');
  }else{
    await shot(p,'tablet');
    await p.setViewportSize({width:650,height:844});await ready(p,'t1',1);
    await p.setViewportSize(viewport);await ready(p,'t1',3);
  }
  await p.close();
  console.log('PASS',tablet?'tablet responsive layout':'one phone pane in both orientations, list, live group updates');
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    await desktop(browser);
    await touch(browser,false);
    await touch(browser,true);
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
