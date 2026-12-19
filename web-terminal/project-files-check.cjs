// Run by TestProjectFilesBrowser with a scratch filesystem and synthetic HC.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const [base,home,root]=process.argv.slice(2);
assert.match(base,/^http:\/\/127\.0\.0\.1:/);
assert.ok(home.startsWith(root+'/'));
const A=home+'/Projects/Alpha',B=home+'/Projects/Beta',C=home+'/Projects/空白 项目';
const shots=dir=>dir+'/.amber/screenshots';
const snap=async(page,mode,tag)=>{
  if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,mode+'-'+tag+'.png'),scale:'css'});
};
async function exercise(browser,mode,width,height,touch){
  const page=await browser.newPage({viewport:{width,height},isMobile:touch,hasTouch:touch,
    colorScheme:'dark',acceptDownloads:true});
  const errors=[],sent=[],calls=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  const records=[
    {Address:'t10',Created:1234,Group:'Alpha',StartFolder:A,Folder:A+'/Notes',Program:'zsh',State:'live'},
    {Address:'t11',Created:1235,Group:'Beta',Folder:B,Program:'zsh',State:'live'},
    {Address:'t12',Created:1236,Group:'Alpha',Folder:A,Program:'zsh',State:'live'},
  ];
  await page.addInitScript(({C,A,B})=>{
    localStorage.setItem('amber.layout',JSON.stringify({groups:['空白 项目'],space:'空白 项目',prefs:{},fold:[],open:[],hide:false,folders:{'空白 项目':C,Alpha:A,Beta:B}}));
  },{C,A,B});
  await page.route('**/api',r=>r.fulfill({json:records}));
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',ws=>{
    let address;
    ws.onMessage(m=>{
      if(typeof m!=='string'){sent.push([address,m.toString()]);return}
      const msg=JSON.parse(m);
      if(msg.address){address=msg.address;ws.send(JSON.stringify('ready'))}
    });
  });
  page.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/workspace/')||u.pathname==='/upload')calls.push([u.pathname,r.postDataJSON&&u.pathname!=='/upload'?r.postDataJSON():null])});
  const click=selector=>touch?page.tap(selector):page.click(selector);
  const wait=selector=>page.waitForSelector(selector);
  const entry=name=>'.fileLabel[aria-label="'+name+'"]';
  const checkWidth=async()=>{
    const overflow=await page.evaluate(()=>['files','fileNav','filePlaces','fileList','uploadChoice'].filter(id=>{
      const el=get(id);return el.clientWidth>0&&el.scrollWidth>el.clientWidth+1;
    }));
    assert.deepEqual(overflow,[]);
  };
  const openFiles=async()=>{
    if(!await page.isVisible('#browseFiles'))await click('#toggle');
    await click('#browseFiles');
    await wait('#files[open]');
  };
  await page.goto(base);
  await page.waitForFunction(()=>loaded&&get('welcome').textContent==='空白 项目');
  assert.deepEqual(calls,[]);
  await click('#homeFiles');await wait(entry('预览 计划.txt'));
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].path,C);
  await checkWidth();await snap(page,mode,'project');
  await click('#parentFolder');await click(entry('Alpha'));await wait(entry('预览 README.md'));
  await click(entry('Docs'));await wait(entry('预览 data.txt'));
  assert.equal(await page.locator('#crumbs button').last().innerText(),'Notes');
  await click('#parentFolder');await wait(entry('预览 Linked.md'));
  await click(entry('预览 Linked.md'));assert.equal(await page.textContent('#filePreview pre'),'# Beta');
  await click('[aria-label="返回列表"]');
  await click(entry('预览 README.md'));assert.equal(await page.textContent('#filePreview pre'),'# Alpha');
  await click('[aria-label="返回列表"]');
  assert.equal(await page.locator('[aria-label="下载 .editorconfig"]').count(),0);
  await click('#filesHidden');await wait('[aria-label="下载 .editorconfig"]');
  await click(entry('预览 .editorconfig'));assert.equal(await page.textContent('#filePreview pre'),'root = true');
  await click('[aria-label="返回列表"]');
  await click('#filesHome');await click(entry('Projects'));await click(entry('Beta'));await wait(entry('预览 README.md'));
  const [download]=await Promise.all([page.waitForEvent('download'),click('[aria-label="下载 README.md"]')]);
  assert.equal(fs.readFileSync(await download.path(),'utf8'),'# Beta');
  await click('#filesVolumes');await click(entry('Example Disk'));await wait(entry('预览 外接盘.txt'));
  await click('#filesProject');await wait(entry('预览 计划.txt'));
  await click('#filesScreenshots');await wait('#fileList .fileEmpty');
  assert.ok(!fs.existsSync(shots(C)));
  await click('#parentFolder');await wait(entry('预览 计划.txt'));
  await click('#closeFiles');
  await page.evaluate(()=>selectSpace('Alpha'));
  const ready=addr=>page.waitForFunction(address=>active?.active()&&find(current).Address===address,addr);
  await ready('t10');
  const view=await page.evaluateHandle(()=>active);
  await openFiles();await wait(entry('预览 README.md'));
  await click(entry('Notes'));await wait(entry('预览 data.txt'));
  await click('#closeFiles');
  await openFiles();await wait(entry('Notes'));
  await checkWidth();
  const transfer={name:mode+'-manual.txt',mimeType:'text/plain',buffer:Buffer.from('manual '+mode)};
  await page.setInputFiles('#filePicker',transfer);
  await wait('#confirmUpload:enabled');
  await click('#declineUpload');
  assert.equal(fs.existsSync(A+'/'+transfer.name),false);
  await page.setInputFiles('#filePicker',transfer);await click(entry('Notes'));await wait('#confirmUpload:enabled');
  await checkWidth();await snap(page,mode,'destination');
  assert.equal(await page.innerText('#choicePath'),A+'/Notes');
  await click('#confirmUpload');await wait(entry('预览 '+transfer.name));
  assert.equal(fs.readFileSync(A+'/Notes/'+transfer.name,'utf8'),'manual '+mode);
  await click('#closeFiles');assert.equal(await page.evaluate(v=>active===v&&active.active(),view),true);
  await view.dispose();
  const png=await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=170;c.height=110;
    const ctx=c.getContext('2d');ctx.fillStyle='#1e313c';ctx.fillRect(0,0,170,110);
    ctx.fillStyle='#ffc078';ctx.font='20px monospace';ctx.fillText('Amber',30,55);
    return c.toDataURL().split(',')[1];
  });
  const paste=async(name,picture=true)=>page.frameLocator('.terminalPane.focused iframe:not([hidden])').locator('#term textarea').evaluate((el,{name,png,picture})=>{
    const data=new DataTransfer();
    data.items.add(new File([picture?Uint8Array.from(atob(png),c=>c.charCodeAt(0)):'file'],name,{type:picture?'image/png':'text/plain'}));
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  },{name,png,picture});
  const stall=()=>new Promise(resolve=>page.route('**/upload?*',route=>resolve(route),{times:1}));
  const done=async()=>{await page.waitForFunction(()=>get('attachmentJob').hidden);await page.waitForTimeout(100)};
  const delayed=stall();
  await paste('image.png');
  const route=await delayed;
  await page.evaluate(()=>selectSpace('Beta'));await ready('t11');
  await route.continue();await done();
  assert.deepEqual(sent,[]);
  assert.equal(await page.inputValue('#draftText'),'');
  assert.equal(await page.evaluate(()=>amberImages.open(current,'[Image #1]')),false);
  await paste('image.png');await done();
  assert.equal(sent.length,1);assert.equal(sent[0][0],'t11');
  const second=sent.shift()[1].trim();
  assert.equal(path.dirname(second),shots(B));
  assert.ok(fs.readFileSync(second).equals(Buffer.from(png,'base64')));
  await page.evaluate(()=>selectSpace('Alpha'));await ready('t10');
  const first=(await page.inputValue('#draftText')).trim();
  assert.equal(path.dirname(first),shots(A));
  assert.notEqual(path.basename(first),path.basename(second));
  assert.ok(fs.readFileSync(first).equals(Buffer.from(png,'base64')));
  assert.equal(await page.evaluate(()=>amberImages.open(current,'[Image #1]')),true);
  assert.equal(await page.locator('.imageGrid button').count(),1);
  assert.equal(await page.locator('.imageGrid button').innerText(),path.basename(first));
  await click('.imageGrid button');
  await page.waitForFunction(()=>get('imageBody').querySelector('img')?.naturalWidth===170);
  await click('#imageClose');
  await openFiles();await click('#filesScreenshots');await wait(entry('预览 '+path.basename(first)));
  assert.equal(await page.locator(entry('预览 '+path.basename(second))).count(),0);
  await snap(page,mode,'shots');
  await click('#closeFiles');
  const ordinary='attachment-'+mode+'.txt';
  await paste(ordinary,false);
  await wait('#confirmUpload:enabled');
  assert.equal(fs.existsSync(A+'/'+ordinary),false);
  await click(entry('Notes'));await wait('#confirmUpload:enabled');await click('#confirmUpload');await done();
  assert.equal(fs.readFileSync(A+'/Notes/'+ordinary,'utf8'),'file');
  assert.equal(sent.shift()[1],A+'/Notes/'+ordinary+' ');
  if(!touch){
    await click('#paneSplit');await click('.paneChoice[data-address=t12]');await ready('t12');
    const pending=stall();
    await paste('image.png');const upload=await pending;
    await click('[data-address=t10] .paneLabel');await ready('t10');
    await upload.continue();await done();
    assert.deepEqual(sent,[],'must not inject a late upload into either visible PTY');
    assert.equal((await page.inputValue('#draftText')).trim(),first);
    await click('[data-address=t12] .paneLabel');await ready('t12');
    const saved=(await page.inputValue('#draftText')).trim();
    assert.equal(path.dirname(saved),shots(A));assert.notEqual(saved,first);
    assert.ok(fs.readFileSync(saved).equals(Buffer.from(png,'base64')));
    await click('[data-address=t10] .paneLabel');await ready('t10');
  }
  const late=stall();
  await paste('image.png');const queued=await late;
  await page.evaluate(()=>{assignWorkspace(current,'Beta');render()});
  await queued.continue();await done();
  assert.deepEqual(sent,[]);
  assert.equal(await page.evaluate(()=>amberImages.open(current,'[Image #1]')),false);
  assert.deepEqual(errors,[]);
  console.log('PASS',mode,'workspace root, parent, home, external disk fixture, hidden files, chooser, clips, cross-tab delay, preview, workspace reassignment');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    for(const args of [['wide',1280,800,false],['phone',390,812,true],['small',320,568,true],['landscape',844,390,true]])
      await exercise(browser,...args);
  }finally{await browser.close()}
})();
