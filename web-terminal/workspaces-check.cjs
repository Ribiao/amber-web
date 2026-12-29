// Run by TestSharedWorkspaceBrowser. Two origins, a synthetic HC, no user data.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const [local,mesh]=process.argv.slice(2);
for(const url of [local,mesh])assert.equal(new URL(url).hostname,'127.0.0.1');
assert.notEqual(local,mesh);
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    const desktop=await browser.newPage({viewport:{width:1300,height:850}});
    const mobile=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:375,height:780}});
    const errors=[],writes=[];
    for(const p of [desktop,mobile]){
      p.setDefaultTimeout(5200);
      p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
      p.on('request',r=>{
        if(r.url().endsWith('/api')&&r.postDataJSON()?.op==='workspaces')writes.push(r.postData());
      });
    }
    await desktop.addInitScript(()=>{
      if(!localStorage.getItem('amber.layout'))localStorage.setItem('amber.layout',JSON.stringify({
        groups:['Alpha','Empty'],prefs:{'t7#101':{group:'Alpha',name:'private-alias'},'t8#99':{group:'Alpha'}},
        folders:{Alpha:'/private-folder'},fold:[],open:[],hide:false
      }));
    });
    await Promise.all([desktop.goto(local),mobile.goto(mesh)]);
    const loadedBoth=()=>Promise.all([desktop,mobile].map(p=>p.waitForFunction(()=>loaded&&events?.readyState===1&&rows.length===2)));
    await loadedBoth();
    assert.equal(writes.length,0);
    assert.equal(await mobile.title(),'Amber · 默认');
    assert.equal(await mobile.evaluate(()=>group(find('t7#101'))),'默认');
    await desktop.click('#importGroups');
    await desktop.click('#confirm');
    await mobile.waitForFunction(()=>groups().includes('Empty')&&group(find('t7#101'))==='Alpha');
    assert.equal(await mobile.evaluate(()=>group(find('t8#102'))),'默认');
    assert.doesNotMatch(writes.join(''),/private-|t8#99/);
    assert.equal(await mobile.evaluate(()=>spaces.directory('Alpha')),'');
    await desktop.click('#newSpace');
    await desktop.fill('#workspaceName','Beta');
    await desktop.click('#confirm');
    await mobile.waitForFunction(()=>groups().includes('Beta'));
    await mobile.tap('#spacePicker');
    await mobile.tap('#spaces .section:has-text("Alpha") .spaceSettings');
    await mobile.fill('#workspaceName','Gamma');
    await mobile.tap('#confirm');
    await desktop.waitForFunction(()=>group(find('t7#101'))==='Gamma'&&!groups().includes('Alpha'));
    assert.equal(await desktop.evaluate(()=>spaces.directory('Gamma')),'/private-folder');
    assert.equal(await desktop.evaluate(()=>spaces.directory('Alpha')),'');
    await desktop.reload();
    await loadedBoth();
    assert.equal(await desktop.evaluate(()=>spaces.directory('Gamma')),'/private-folder');
    await desktop.evaluate(()=>showTabMenu(find('t7#101'),get('homeBtn')));
    await desktop.click('[data-action="move"]');
    await desktop.click('#tabCommands button:has-text("Beta")');
    await mobile.waitForFunction(()=>group(find('t7#101'))==='Beta');
    assert.equal(await mobile.evaluate(()=>current),null);
    await mobile.reload();
    await loadedBoth();
    assert.equal(await mobile.evaluate(()=>group(find('t7#101'))),'Beta');
    await desktop.hover('#spaces .section:has-text("Beta")');
    await desktop.click('#spaces .section:has-text("Beta") .spaceSettings');
    await desktop.click('#removeWorkspace');
    await desktop.click('#confirm');
    await mobile.waitForFunction(()=>!groups().includes('Beta')&&group(find('t7#101'))==='默认');
    assert.equal(writes.length,5);
    console.log('PASS explicit migration, stale generation, empty groups, two-way changes, reload, removal');
    await desktop.click('#preferencesBtn');
    await desktop.fill('#machineName','Demo host');
    await desktop.click('#applyPrefs');
    await mobile.waitForFunction(()=>document.title==='Demo host · 默认');
    await mobile.tap('#spaceLinks [aria-label="查看工作区 Empty"]');
    assert.equal(await mobile.title(),'Demo host · Empty');
    await mobile.tap('#spaceLinks [aria-label^="查看工作区 默认"]');
    await mobile.tap('.recent[aria-label^="连接 t7 "]');
    assert.equal(await mobile.evaluate(()=>current),'t7#101');
    assert.equal(await mobile.title(),'Demo host · 默认');
    for(const key of ['t8#102','t7#101']){
      await mobile.evaluate(k=>openTab(find(k)),key);
      assert.equal(await mobile.evaluate(()=>current),key);
      assert.equal(await mobile.title(),'Demo host · 默认');
    }
    await desktop.evaluate(()=>showTabMenu(find('t7#101'),get('homeBtn')));
    await desktop.click('[data-action="move"]');
    await desktop.click('#tabCommands button:has-text("Gamma")');
    await mobile.waitForFunction(()=>document.title==='Demo host · Gamma');
    await mobile.reload();
    await loadedBoth();
    assert.equal(await mobile.title(),'Demo host · Gamma');
    await desktop.evaluate(()=>openTab(find('t7#101')));
    assert.equal(await desktop.title(),'Demo host · Gamma');
    await desktop.click('#preferencesBtn');
    assert.equal(await desktop.inputValue('#machineName'),'Demo host');
    await desktop.fill('#machineName','discard');
    await desktop.click('#cancelPrefs');
    assert.equal(await desktop.title(),'Demo host · Gamma');
    await desktop.click('#preferencesBtn');
    await desktop.fill('#machineName','');
    await desktop.click('#applyPrefs');
    await mobile.waitForFunction(()=>document.title==='Amber · Gamma');
    assert.equal(writes.length,8);
    await mobile.evaluate(()=>spaces.edit({kind:'create',name:'Alpha'}));
    await desktop.waitForFunction(()=>groups().includes('Alpha'));
    assert.deepEqual(await desktop.evaluate(()=>[spaces.directory('Alpha'),spaces.directory('Gamma')]),['','/private-folder']);
    await mobile.evaluate(()=>spaces.edit({kind:'remove',old:'Gamma'}));
    await mobile.evaluate(()=>spaces.edit({kind:'create',name:'Gamma'}));
    await desktop.waitForFunction(v=>spaces.shared.version===v,await mobile.evaluate(()=>spaces.shared.version));
    assert.equal(await desktop.evaluate(()=>spaces.directory('Gamma')),'');
    assert.deepEqual(await desktop.evaluate(()=>{
      const t=find(current);
      t.StartFolder='/project';t.Folder='/project/subdir';
      return [startDirectory(group(t)),fileContext().path];
    }),['/project','/project']);
    assert.doesNotMatch(writes.join(''),/private-|discard/);
    assert.deepEqual(errors,[]);
    console.log('PASS server and workspace title, empty workspace, tab privacy, remote move, reload, cancel and clear');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
