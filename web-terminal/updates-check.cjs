// Browser contract for About. The release host is never contacted here.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.join(__dirname,'../tunnel/internal/desktop/ui');

async function check(browser,width,height,touch){
  const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch,colorScheme:'dark'});
  page.setDefaultTimeout(5500);
  const events=[],errors=[],external=[];
  const click=id=>touch?page.tap('#'+id):page.click('#'+id);
  const wait=(id,expected)=>page.waitForFunction(([id,expected])=>get(id).textContent.includes(expected),[id,expected]);
  const id='1.2.0-'+'a'.repeat(64);
  let snapshot={phase:'idle',auto:false,current:'1.1.0'};
  let unavailable=false,failPolicy=false,fileBusy=false;
  const offer={phase:'available',latest:'1.2.0',id,size:4*1024*1024};
  const shot=async phase=>{
    const bad=await page.evaluate(()=>['preferences','prefContent','aboutPanel','updateRow','confirmUpdate'].filter(id=>{
      const el=get(id);return el.clientWidth&&el.scrollWidth>el.clientWidth+1;
    }));
    assert.deepEqual(bad,[]);
    if(process.env.AMBER_NAV_SHOTS)await page.screenshot({
      path:path.join(process.env.AMBER_NAV_SHOTS,'updates-'+width+'-'+phase+'.png'),scale:'css'
    });
  };
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!=='http://localhost'){external.push(url.origin);return route.abort()}
    const file=url.pathname.slice(1)||'index.html';
    if(file==='api')return route.fulfill({json:[]});
    if(file==='version.json')return route.fulfill({json:{
      version:snapshot.current,build:'111',os:'windows',arch:'amd64',assets:'a'.repeat(32),commit:'abcdef123456'
    }});
    if(file==='updates'){
      const data=req.postDataJSON();
      events.push(data);
      assert.equal(req.method(),'POST');
      switch(data.op){
        case 'status':
          if(unavailable)return route.fulfill({status:503});
          break;
        case 'auto':
          if(failPolicy)return route.fulfill({status:409,json:{...snapshot,message:'无法写入更新目录'}});
          snapshot.auto=data.enabled;break;
        case 'check':snapshot.phase='checking';break;
        case 'install':
          assert.deepEqual(data,{op:'install',id});
          if(fileBusy)return route.fulfill({status:409,json:{...snapshot,message:'文件传输进行中'}});
          snapshot.phase='downloading';snapshot.received=1048576;break;
        case 'cancel':Object.assign(snapshot,offer);break;
        default:throw Error('unexpected '+data.op);
      }
      return route.fulfill({json:snapshot});
    }
    if(!/^[a-z0-9.-]+$/.test(file))return route.abort();
    return route.fulfill({path:path.join(ui,file==='surface'?'surface.html':file)});
  });
  await page.routeWebSocket('**/events',()=>{});
  try{
    await page.goto('http://localhost/');
    await page.waitForFunction(()=>window.amberSettings&&loaded);
    assert.deepEqual(events,[]);
    const before=await page.evaluate(()=>JSON.stringify(localStorage));
    const open=async()=>{
      await page.evaluate(()=>amberSettings.open('about'));
      await page.waitForFunction(()=>!get('updateAction').disabled);
    };
    await open();
    assert.deepEqual(events,[{op:'status'}]);
    assert.equal(await page.isChecked('#autoUpdate'),false);
    await shot('idle');
    failPolicy=true;
    await click('autoUpdate');await wait('updateNote','无法写入');
    assert.equal(await page.isChecked('#autoUpdate'),false);
    failPolicy=false;
    await click('autoUpdate');await wait('updateNote','开启');
    await click('applyPrefs');
    assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),before);
    await open();
    assert.equal(await page.isChecked('#autoUpdate'),true);
    await click('autoUpdate');await wait('updateNote','关闭');
    await click('updateAction');await wait('updateTitle','正在检查');
    Object.assign(snapshot,offer);
    await wait('updateAction','立即升级');
    await click('updateAction');
    await shot('confirm');
    assert.equal(await page.getAttribute('#releaseNotes','href'),'https://github.com/Weakcat/amber-web/releases/tag/v1.2.0');
    assert.equal(await page.isVisible('#updateAction'),false);
    assert.equal(events.some(e=>e.op==='install'),false);
    assert.match(await page.textContent('#updateTarget'),/1\.1\.0.*1\.2\.0/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#confirmUpdate',{state:'hidden'});
    assert.ok(await page.isVisible('#preferences'));
    fileBusy=true;
    await click('updateAction');await click('applyUpdate');await wait('updateNote','文件传输');
    fileBusy=false;
    await click('updateAction');await click('applyUpdate');await wait('updateAction','取消下载');
    assert.equal(await page.evaluate(()=>get('updateProgress').position),0.25);
    await shot('downloading');
    await click('updateAction');await wait('updateAction','立即升级');
    await click('updateAction');await click('applyUpdate');await wait('updateTitle','正在下载');
    snapshot.phase='restarting';
    await wait('updateTitle','服务正在重启');
    unavailable=true;
    await wait('updateTitle','等待服务');
    snapshot={phase:'updated',auto:false,current:'1.2.0'};
    unavailable=false;
    await wait('updateAction','刷新网页');await wait('aboutVersion','1.2.0');
    await shot('updated');
    // A second client upgrades again while this About panel remains open.
    snapshot.current='1.2.1';
    await page.evaluate(()=>amberSettings.connected());
    await wait('aboutVersion','1.2.1');
    await wait('updateTitle','1.2.1');
    await click('applyPrefs');
    const settled=events.length;
    await page.evaluate(()=>amberSettings.connected());
    await page.waitForTimeout(150);
    assert.equal(events.length,settled);
    assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),before);
    assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    console.log('PASS',width+'x'+height,'manual check, opt-in, confirmation, transfer conflict, progress, cancel, restart, refresh');
  }finally{await page.close()}
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    await Promise.all([[1280,800,false],[390,812,true],[320,568,true],[844,390,true]].map(args=>check(browser,...args)));
  }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
