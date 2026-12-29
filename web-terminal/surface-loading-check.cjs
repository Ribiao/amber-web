// Synthetic surface host and delayed local assets; no HC or user session.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');
const scripts=['surface.js','ghostty-web.js','kitty-layout.js','kitty.js','vt-client.js','screen.js'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test,label){
  for(let i=0;i<250;i++){if(await test())return;await wait(20)}
  assert.fail('timeout: '+label);
}
async function fixture(browser,failure=''){
  const page=await browser.newPage({viewport:{width:900,height:640}});
  page.setDefaultTimeout(8000);
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    if(window!==top)return;
    window.__messages=[];
    window.surfaceFor=()=>({
      touchMode:false,active:()=>true,foreground:()=>true,
      message:m=>window.__messages.push(m.op),beforePaint:()=>true,
      afterPaint(){},focus(){},pictures:null
    });
  });
  await page.addInitScript(()=>{
    if(window===top)return;
    window.__scriptStarts=[];window.__events=[];
    document.addEventListener('error',e=>{
      if(e.target instanceof HTMLScriptElement)window.__events.push('error:'+new URL(e.target.src).pathname);
    },true);
    document.addEventListener('DOMContentLoaded',()=>window.__events.push('DOMContentLoaded'));
  });
  let release,blocked=!failure;
  const gate=new Promise(resolve=>{release=()=>{blocked=false;resolve()}});
  await page.route('http://localhost/**',async route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:'<iframe src="/surface?synthetic=1"></iframe>'});
    if(name==='surface')return route.fulfill({contentType:'text/html',path:path.join(ui,'surface.html')});
    requests.push(name);
    if(name===failure)return route.abort();
    if(scripts.includes(name)&&blocked)await gate;
    if(scripts.includes(name)){
      let source=require('node:fs').readFileSync(path.join(ui,name),'utf8');
      source+='\n;if(typeof document!=="undefined"&&document.currentScript)window.__scriptStarts.push({name:'+JSON.stringify(name)+
        ',ready:document.readyState,term:!!document.getElementById("term"),dock:!!document.getElementById("dock"),current:document.currentScript.src});';
      return route.fulfill({contentType:'text/javascript',body:source});
    }
    if(name==='vt-worker.js')return route.fulfill({contentType:'text/javascript',path:path.join(ui,name)});
    if(name==='ghostty-vt.wasm')return route.fulfill({contentType:'application/wasm',path:path.join(ui,name)});
    return route.fulfill({status:404,body:''});
  });
  return {page,errors,requests,release};
}
async function successful(browser){
  const {page,errors,requests,release}=await fixture(browser);
  const loading=page.goto('http://localhost/');
  try{
    await until(()=>scripts.every(name=>requests.includes(name)),'all deferred requests discovered');
    assert.equal(await page.evaluate(()=>frames[0]?.__scriptStarts?.length||0),0,'delayed scripts must not execute early');
  }finally{release();await loading}
  await page.waitForFunction(n=>frames[0]?.receive&&frames[0].__scriptStarts.length===n,scripts.length);
  const result=await page.evaluate(()=>({
    starts:frames[0].__scriptStarts,
    head:[...frames[0].document.head.querySelectorAll('script')].map(s=>({name:new URL(s.src).pathname.slice(1),defer:s.defer})),
    bodyScripts:frames[0].document.body.querySelectorAll('script').length,
    vt:document.querySelector('iframe').contentWindow.document.querySelector('script[src*="vt-client.js"]').src
  }));
  result.worker=await page.frames()[1].evaluate(()=>vtWorkerURL.href);
  assert.deepEqual(result.starts.map(s=>s.name),scripts);
  assert.deepEqual(result.head,scripts.map(name=>({name,defer:true})));
  assert.equal(result.bodyScripts,0);
  for(const item of result.starts){
    assert.equal(item.ready,'interactive');
    assert.equal(item.term,true);assert.equal(item.dock,true);
    assert.equal(new URL(item.current).pathname,'/'+item.name);
  }
  assert.equal(new URL(result.worker).search,new URL(result.vt).search);
  assert.deepEqual(errors,[]);
  const counts=Object.fromEntries([...new Set(requests)].map(name=>[name,requests.filter(n=>n===name).length]));
  for(const name of ['surface.js','kitty-layout.js','kitty.js','vt-client.js','screen.js','vt-worker.js','ghostty-vt.wasm'])
    assert.equal(counts[name],1,name+' request count');
  assert.ok([1,2].includes(counts['ghostty-web.js']),'worker may share or revalidate the existing wrapper');
  assert.equal(requests.some(name=>!['ghostty-vt.wasm','vt-worker.js',...scripts].includes(name)),false);
  await page.close();
  console.log('PASS deferred discovery, ordered execution, DOM, currentScript and bounded requests');
}
async function failed(browser){
  const {page,errors}=await fixture(browser,'ghostty-web.js');
  await page.goto('http://localhost/');
  await page.waitForFunction(()=>top.__messages.includes('error'));
  const result=await page.evaluate(()=>({events:frames[0].__events,starts:frames[0].__scriptStarts.map(s=>s.name)}));
  assert.ok(result.events.indexOf('error:/ghostty-web.js')>=0);
  assert.ok(result.events.indexOf('error:/ghostty-web.js')<result.events.indexOf('DOMContentLoaded'));
  assert.deepEqual(result.starts,['surface.js','kitty-layout.js','kitty.js','vt-client.js','screen.js']);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS deferred script failure reaches DOMContentLoaded and the original error path');
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{await successful(browser);await failed(browser)}finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
