const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [base,root]=process.argv.slice(2);
assert.match(base,/^http:\/\/127\.0\.0\.1:/);
const put=(name,content)=>fs.writeFileSync(path.join(root,'Notes',name),content);
put('test.html','<h2>OK</h2><script>document.querySelector("h2").textContent+="!";try{parent.document.title="leak"}catch{};<\/script>');
if(process.env.AMBER_TEST_HTML)put('case.html',fs.readFileSync(process.env.AMBER_TEST_HTML));
put('stale.step','new');put('stale.glb','old');
fs.utimesSync(path.join(root,'Notes','stale.glb'),1,1);
put('case.step','source');put('missing.step','no sidecar');
if(process.env.AMBER_TEST_EPRO2)put('board.epro2',fs.readFileSync(process.env.AMBER_TEST_EPRO2));
if(process.env.AMBER_TEST_EPRJ3)fs.cpSync(process.env.AMBER_TEST_EPRJ3,path.join(root,'Board'),{recursive:true});
// A self-contained single-triangle GLB.
const data=Buffer.from(new Float32Array([0,0,0,1,0,0,0,1,0]).buffer);
const desc=JSON.stringify({asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
  meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:data.length}],
  bufferViews:[{buffer:0,byteLength:data.length}],accessors:[{bufferView:0,componentType:5126,
  type:'VEC3',count:3,min:[0,0,0],max:[1,1,0]}]});
const json=Buffer.from(desc.padEnd(Math.ceil(desc.length/4)*4));
const ints=(...values)=>Buffer.from(new Uint32Array(values).buffer);
put('case.glb',Buffer.concat([ints(0x46546c67,2,28+data.length+json.length,json.length,0x4e4f534a),
  json,ints(data.length,0x004e4942),data]));
if(process.env.AMBER_TEST_GLB)put('case.glb',fs.readFileSync(process.env.AMBER_TEST_GLB));
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--enable-unsafe-swiftshader']});
 try{
 for(const touch of [false,true]){
  const page=await browser.newPage({viewport:touch?{width:390,height:780}:{width:1350,height:820},isMobile:touch,hasTouch:touch});
  const errors=[],inputs=[],sizes=[],requests=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));

  page.on('request',r=>requests.push(new URL(r.url()).pathname));
  await page.route('**/api',r=>r.fulfill({json:[{Address:'t1',Created:1,StartFolder:root,Folder:root,Program:'shell',State:'live'}]}));
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',ws=>ws.onMessage(msg=>{
    if(typeof msg!=='string')inputs.push(msg);else if(JSON.parse(msg).op==='size')sizes.push(JSON.parse(msg));else if(JSON.parse(msg).address)ws.send(JSON.stringify('ready'));
  }));
  await page.goto(base);
  await page.locator('.recent').first().click();
  await page.waitForFunction(()=>active?.active());
  assert(!requests.some(p=>p.startsWith('/preview-')));
  const hit=async name=>{
    await page.evaluate(async text=>{
      await active.frame.contentWindow.receive(new TextEncoder().encode('\x1b[2J\x1b[1;1H'+text));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    },name);
    const box=await page.frameLocator('#stage iframe').locator('#term canvas').boundingBox();
    const [w,h]=await page.evaluate(()=>get('dims').textContent.split(' × ').map(Number));
    const device=touch?page.touchscreen:page.mouse;
    await device[touch?'tap':'click'](box.x+3*box.width/w,box.y+box.height/h/2);
    await page.locator('#review').waitFor();
  };
  const close=async()=>{
    await page.click('#reviewClose');await page.waitForTimeout(180);
    assert(await page.evaluate(()=>active.active()&&get('review').hidden));
  };
  assert.deepEqual(await page.evaluate(()=>[
   amberReview.match('D:\\Work','D:\\Work\\a.step',4),
   amberReview.match('/pr','"Notes/A B.html"',6),
   amberReview.match('/pr','../other/a.step',10)??null,
   amberReview.match('/pr','/private/a.step',10)??null,
   amberReview.match('/pr','[图纸](Notes/a.epro2)',1),
  ]),['a.step','Notes/A B.html',null,null,'Notes/a.epro2']);
  // Simulate the table emitted by Codex, including hard wraps without
  // VT continuation flags. Only the current workspace is backed by files.
  const frame=page.frameLocator('#stage iframe'),canvas=frame.locator('#term canvas');
  async function renderRows(rows){
    await page.evaluate(async text=>{
      await active.frame.contentWindow.receive(new TextEncoder().encode('\x1b[2J\x1b[H'+text));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    },rows.join('\r\n'));
    const box=await canvas.boundingBox();
    const [cols,n]=await page.evaluate(()=>get('dims').textContent.split(' × ').map(Number));
    return (x,y)=>[box.x+(x+.5)*box.width/cols,box.y+(y+.5)*box.height/n];
  }
  if(!touch){
    const drawer=page.locator('#review'),grip=page.locator('#reviewResize');
    const size=()=>page.textContent('#dims'),width=async()=>Math.round((await drawer.boundingBox()).width);
    const grid=await size(),initial=await canvas.boundingBox();
    // Scroll back first. Both files remain under the same cells as the
    // drawer opens, changes content, expands and closes.
    const pos=await renderRows(Array(140).fill('Notes/data.txt    Notes/test.html'));
    await page.mouse.move(...pos(2,4));await page.mouse.wheel(0,-170);
    const latest=frame.locator('#latest');
    await latest.waitFor();await page.waitForTimeout(200);
    const history=await latest.textContent(),count=sizes.length;
    await page.mouse.click(...pos(3,5));await page.getByText('keep this',{exact:true}).waitFor();
    await page.waitForTimeout(300);
    assert.equal(await width(),743);
    assert.equal(await size(),grid);
    assert.deepEqual(await canvas.boundingBox(),initial);
    assert.equal(await latest.textContent(),history);
    assert(await page.evaluate(()=>document.activeElement===active.frame));
    await page.mouse.click(...pos(20,7));
    await page.frameLocator('#reviewBody iframe').getByText('OK!').waitFor();
    assert.equal(await latest.textContent(),history);
    const drag=async dx=>{
      const b=await grip.boundingBox();
      await page.mouse.move(b.x+5,b.y+140);await page.mouse.down();
      await page.mouse.move(b.x+5+dx,b.y+140,{steps:6});
    };
    await drag(45);await page.keyboard.press('Escape');await page.mouse.up();
    assert.equal(await width(),743);
    await drag(108);await page.mouse.up();await page.waitForTimeout(180);
    assert.equal(await width(),635);
    await grip.press('ArrowLeft');assert.equal(await width(),643);
    await grip.press('ArrowRight');assert.equal(await width(),635);
    await page.click('#reviewExpand');
    assert.equal(await width(),1350);
    assert(await grip.isHidden());
    await page.click('#reviewExpand');
    assert.equal(await width(),635);
    assert.equal(await size(),grid);
    assert.equal(sizes.length,count);
    assert.equal(await latest.textContent(),history);
    await close();
    assert.equal(await size(),grid);
    assert.equal(await latest.textContent(),history);
    assert.equal(sizes.length,count);
    assert(await page.evaluate(()=>document.activeElement===active.frame));
    await latest.click();
    await hit('Notes/data.txt');await page.getByText('keep this',{exact:true}).waitFor();
    await page.click('#reviewPin');
    await page.waitForFunction(s=>get('dims').textContent!==s,grid);
    const docked=await size();
    assert.equal(sizes.length,count+1);
    await drag(60);await page.waitForTimeout(230);assert.equal(await size(),docked);
    await page.mouse.up();await page.waitForTimeout(280);
    assert.notEqual(await size(),docked);
    assert.equal(sizes.length,count+2);
    await page.click('#reviewExpand');await page.waitForTimeout(200);
    await page.click('#reviewExpand');await page.waitForTimeout(200);
    assert.equal(sizes.length,count+2);
    await page.click('#reviewPin');await page.waitForFunction(s=>get('dims').textContent===s,grid);
    await grip.dblclick();assert.equal(await width(),743);
    await close();
    console.log('PASS overlay retains grid, scrollback and focus, pin resizes only on release');
  }
  const table=[' data.txt (\x1b[32mNotes/da\x1b[0m     9 B','   ta.txt)'];
  for(const [x,y] of [[2,0],[14,0],[5,1]]){
    const pos=await renderRows(table);
    if(!touch){
      await page.mouse.move(...pos(x,y));await page.waitForTimeout(100);
      assert.match(await canvas.getAttribute('title')||'',/Notes\/data.txt/);
    }
    await (touch?page.touchscreen.tap(...pos(x,y)):page.mouse.click(...pos(x,y)));
    await page.getByText('keep this',{exact:true}).waitFor();await close();
  }
  const wrapped=await renderRows([' Notes/','  data.txt']);
  await (touch?page.touchscreen.tap(...wrapped(3,1)):page.mouse.click(...wrapped(3,1)));
  await page.getByText('keep this',{exact:true}).waitFor();await close();
  if(!touch){
    const count=()=>requests.filter(x=>x==='/download').length;
    const before=count(),p=await renderRows([' data.txt (Notes/data.txt)']);
    await page.mouse.dblclick(...p(2,0));
    await page.waitForTimeout(390);
    assert.equal(count(),before);
    // Stay clear of the top edge, which autoscrolls when scrollback exists.
    const q=await renderRows([...Array(6).fill(''),'Notes/da','ta.txt']);
    await page.mouse.move(...q(0,6));await page.mouse.down();
    await page.mouse.move(...q(5,7),{steps:8});await page.mouse.up();
    const action=frame.locator('#selectionPreview');
    await action.waitFor();
    assert.equal(count(),before);
    await action.click();await page.getByText('keep this',{exact:true}).waitFor();await close();
  }
  assert.deepEqual(await page.evaluate(()=>[
    amberReview.match('/pr','data.txt (Notes/data.txt)',2),
    amberReview.match('/pr','data.txt (../data.txt)',2)??null,
    amberReview.selection('/pr','Notes/data.txt\nother.txt')??null,
    amberReview.selection('/pr','No\ntes/../data.txt')??null,
    amberReview.match('/pr','data.txt',3,i=>i===1?'  (Notes/data.txt)':''),
    amberReview.match('/pr','t.txt)',1,i=>({[-1]:'  Notes/tes',[-2]:'test.txt ('})[i]),
    amberReview.match('/pr','data.txt (Notes/da     9 B',24,i=>i===1?'ta.txt)':'')??null,
  ]),['Notes/data.txt',null,null,null,'Notes/data.txt','Notes/test.txt',null]);
  await hit('Notes/data.txt');
  await page.getByText('keep this',{exact:true}).waitFor();
  assert.equal(await page.locator('#reviewDialog').isVisible(),touch);
  if(touch)assert(await page.locator('#reviewPin').isHidden()&&await page.locator('#reviewResize').isHidden());
  put('data.txt','updated');await page.click('#reviewReload');
  await page.getByText('updated',{exact:true}).waitFor();put('data.txt','keep this');
  await close();
  await hit('Notes/missing.step');
  await page.getByText(/缺少同目录/).waitFor();
  await close();
  await hit('Notes/test.html');
  await page.frameLocator('#reviewBody iframe').getByText('OK!',{exact:true}).waitFor();
  assert.notEqual(await page.title(),'leak');
  await close();
  await hit('Notes/stale.step');
  await page.getByText(/重新导出 GLB/).waitFor();
  await close();
  if(process.env.AMBER_TEST_HTML){
   await hit('Notes/case.html');
   const html=page.frameLocator('#reviewBody iframe');
   await html.getByText('上盖',{exact:true}).first().click();
   await html.locator('canvas#gl').waitFor();
   await page.waitForTimeout(450);
   if(process.env.AMBER_SCREENSHOTS)await page.screenshot({path:path.join(process.env.AMBER_SCREENSHOTS,(touch?'phone':'desktop')+'html.png')});
   await close();
  }
  await hit('Notes/case.step');
  await page.frameLocator('#reviewBody iframe').locator('canvas').waitFor();
  const model=page.frameLocator('#reviewBody iframe');
  await model.getByText('正视').click();
  await model.getByText('等轴').click();
  if(process.env.AMBER_SCREENSHOTS)await page.screenshot({path:path.join(process.env.AMBER_SCREENSHOTS,(touch?'phone':'desktop')+'glb.png')});
  const download=page.waitForEvent('download');
  await page.click('#reviewSave');
  assert.equal(fs.readFileSync(await (await download).path(),'utf8'),'source');
  await close();
  for(const name of [process.env.AMBER_TEST_EPRO2&&'Notes/board.epro2',process.env.AMBER_TEST_EPRJ3&&'Board/RA6E2.eprj3'].filter(Boolean)){
   await hit(name);
   await page.waitForFunction(()=>['图纸预览','未能预览'].includes(get('reviewStatus').textContent),null,{timeout:35000});
   assert.equal(await page.textContent('#reviewStatus'),'图纸预览',await page.textContent('#reviewBody'));
   await page.frameLocator('#reviewBody iframe').locator('canvas').first().waitFor();
   const eda=page.frameLocator('#reviewBody iframe');
   const sheets=eda.locator('select[aria-label="选择图纸"]');
   await sheets.waitFor();
   assert(await eda.locator('.ev-left').isHidden()&&await eda.locator('.ev-right').isHidden());
   if(!touch){
    const count=requests.filter(x=>x==='/download').length;
    await page.click('#reviewExpand');
    await eda.locator('.ev-left').waitFor();
    await eda.locator('.ev-right').waitFor();
    assert(await sheets.isHidden());
    await page.click('#reviewExpand');
    await sheets.waitFor();
    assert(await eda.locator('.ev-left').isHidden()&&await eda.locator('.ev-right').isHidden());
    assert.equal(requests.filter(x=>x==='/download').length,count);
   }
   await page.waitForTimeout(420);
   if(process.env.AMBER_SCREENSHOTS)await page.screenshot({path:path.join(process.env.AMBER_SCREENSHOTS,(touch?'phone':'desktop')+name.split('.').pop()+'.png')});
   await close();
  }
  await hit('Notes/test.html');
  await page.click('#reviewFolder');
  await page.locator('#files[open] [aria-label="预览 test.html"]').click();
  await page.frameLocator('#reviewBody iframe').getByText('OK!').waitFor();
  assert(await page.evaluate(()=>amberWorkspace('back')));
  await page.locator('#files[open]').waitFor();
  await page.click('#closeFiles');
  assert.deepEqual(errors,[]);assert.deepEqual(inputs,[]);
  await page.close();console.log('PASS',touch?'phone':'desktop','terminal review, reload, isolation, model, source download');
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
