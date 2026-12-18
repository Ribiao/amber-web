// Started by TestWorkspacePickerBrowser. Directory I/O runs against a temporary
// Mac filesystem tree. Only HC is mocked. No live session or user folder is used.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const [origin,home]=process.argv.slice(2);
assert.equal(new URL(origin).hostname,'127.0.0.1');
assert.ok(![1469,7823].includes(+new URL(origin).port));
async function exercise(browser,mode,viewport,touch){
  const page=await browser.newPage({viewport,hasTouch:touch,isMobile:touch,colorScheme:mode==='desktop'?'light':'dark'});
  const errors=[],actions=[],wire=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().includes('/workspace/directories'))requests.push(r.postDataJSON())});
  page.setDefaultTimeout(4500);
  const records=[{Address:'t1',Created:1,Title:'shell',Program:'zsh',State:'live',Folder:home+'/Downloads'}];
  await page.route('**/api',route=>{
    const req=route.request().postDataJSON();
    if(req.op==='list')return route.fulfill({json:records});
    actions.push(req);
    const record={Address:'t2',Created:2,Program:'shell',State:'live',Folder:req.folder};
    records.push(record);return route.fulfill({json:record});
  });
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',ws=>ws.onMessage(msg=>{
    const data=typeof msg==='string'?JSON.parse(msg):msg;
    if(data.op==='credit')return;
    wire.push(data);
    if(data.address)ws.send(JSON.stringify('ready'));
  }));
  await page.goto(origin);
  const click=s=>touch?page.tap(s):page.click(s);
  const shot=async name=>{
    if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,mode+'-'+name+'.png'),scale:'css'});
  };
  const openFolder=async name=>{
    await click('#folderList button[aria-label="'+name+'"]');
    await page.locator('#chooseFolder:enabled').waitFor();
  };
  const selected=async p=>page.waitForFunction(want=>get('selectedPath').title===want&&!get('chooseFolder').disabled,wantPath(p));
  const wantPath=p=>home+(p?'/'+p:'');
  const name='新项目 '+mode;
  const full=home+'/Projects/'+name;
  await page.waitForSelector('.recent');
  assert.deepEqual(requests,[],'no directory lookup on startup');
  if(touch)await click('#spacePicker');
  await click('#newSpace');
  await page.waitForSelector('#workspaceName');
  if(touch)assert.notEqual(await page.evaluate(()=>document.activeElement.tagName),'INPUT');
  await click('#browseDirectory');
  await selected('');
  await openFolder('Projects');
  await selected('Projects');
  await shot('folders');
  assert.ok((await page.locator('#folderPicker').boundingBox()).y>=0);
  assert.ok(await page.evaluate(()=>get('folderPicker').scrollWidth===get('folderPicker').clientWidth&&document.documentElement.scrollWidth===innerWidth));
  assert.equal(await page.locator('#folderList button[aria-label=".private"]').count(),0);
  assert.doesNotMatch(await page.innerText('#folderList'),/note.txt/);
  await click('#showHiddenFolders');
  await page.waitForSelector('#folderList button[aria-label=".private"]');
  await page.waitForSelector('#folderList button[aria-label=".ssh"]');
  await page.fill('#folderFilter','测试');
  assert.equal(await page.locator('#folderList button').count(),1);
  await click('#folderParent');await selected('');
  await page.fill('#folderPath','~/Projects/../Downloads');await click('#goFolder');
  await page.waitForSelector('#folderMessage.danger');
  await page.fill('#folderPath','~/Projects');await page.press('#folderPath','Enter');await selected('Projects');
  await click('#newFolder');await page.fill('#folderName','未创建');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#makeFolder').isVisible(),false);
  assert.equal(fs.existsSync(home+'/Projects/未创建'),false);
  await click('#newFolder');await page.fill('#folderName','Explorer');await click('#createFolder');
  await page.waitForSelector('#folderMessage.danger');
  assert.match(await page.innerText('#folderMessage'),/同名/);
  await page.fill('#folderName',name);await click('#createFolder');await selected('Projects/'+name);
  assert.ok(fs.statSync(full).isDirectory());
  await click('#chooseFolder');
  assert.equal(await page.inputValue('#workspacePath'),'~/Projects/'+name);
  assert.equal(await page.getAttribute('#workspacePath','title'),full);
  assert.equal(await page.inputValue('#workspaceName'),name);
  await shot('bound');
  await click('#confirm');
  await page.waitForFunction(n=>get('welcome').textContent===n,name);
  await page.reload();
  await page.waitForFunction(n=>loaded&&get('welcome').textContent===n,name);
  await click('#create');
  assert.equal(await page.inputValue('#workspacePath'),full);
  const workspace=page.locator('#fields select').nth(1);
  await workspace.selectOption('默认');
  assert.equal(await page.inputValue('#workspacePath'),'');
  await workspace.selectOption(name);
  assert.equal(await page.inputValue('#workspacePath'),full);
  await click('#browseDirectory');await selected('Projects/'+name);
  await click('#folderHome');await selected('');await click('#closeFolder');
  assert.equal(await page.inputValue('#workspacePath'),full);
  await click('#confirm');
  await page.waitForFunction(()=>active?.active());
  assert.deepEqual(actions,[{op:'new',program:'shell',folder:full}]);
  const view=await page.evaluateHandle(()=>active);
  const settings=async group=>{
    if(touch)await click('#toggle');
    else await page.locator('.section.active').hover();
    await click('.section.active .spaceSettings');
    assert.equal(await page.inputValue('#workspaceName'),group);
    assert.equal(await page.inputValue('#workspacePath'),full);
  };
  await settings(name);
  await page.fill('#workspaceName','renamed');
  await click('#confirm');await page.waitForSelector('#dialog',{state:'hidden'});
  await settings('renamed');
  await click('#removeWorkspace');await click('#confirm');
  await page.waitForSelector('#dialog',{state:'hidden'});
  assert.equal(await page.evaluate(()=>workspace()),'默认');
  assert.equal(await page.evaluate(()=>spaces.directory('renamed')),'');
  assert.equal(await page.evaluate(old=>old===active&&active.active(),view),true);
  assert.ok(fs.statSync(full).isDirectory());
  assert.equal(actions.length,1);assert.equal(wire.length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS',mode,'picker, hidden folders, path checks, filtering, mkdir, cancel, binding, reload, HC cwd, rename and removal');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    await exercise(browser,'desktop',{width:1210,height:780},false);
    await exercise(browser,'phone',{width:360,height:724},true);
    await exercise(browser,'landscape',{width:818,height:358},true);
  }finally{await browser.close()}
})();
