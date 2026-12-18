// Two disposable origins. No user data or HC process involved.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const http=require('node:http');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH||undefined,headless:true});
  let proc;
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    const network=[];
    page.on('request',r=>network.push([r.url(),r.postData()]));
    async function site(port=0){
      const server=http.createServer((req,res)=>res.end('<!doctype html><title>Fixture</title>'));
      server.listen(port,'127.0.0.1');await once(server,'listening');
      const n=server.address().port;
      await page.goto('http://127.0.0.1:'+n);
      server.close();server.closeAllConnections();
      return n;
    }
    const old=await site();
    await page.evaluate(()=>{
      localStorage.setItem('amber.layout',JSON.stringify({groups:['studio'],prefs:{},open:[],font:13}));
      localStorage.setItem('amber.replies',JSON.stringify(['private-test']));
      localStorage.setItem('amber.tools',JSON.stringify({a:'old'}));
      localStorage.setItem('amber.access','do-not-transfer');
    });
    const dest=await site();
    await page.evaluate(()=>localStorage.setItem('amber.tools',JSON.stringify({a:'new'})));
    proc=spawn('python3',['-B',join(__dirname,'migrate_local.py'),old,dest],{stdio:['ignore','pipe','inherit']});
    const exit=once(proc,'exit');
    const url=String((await once(proc.stdout,'data'))[0]).trim();
    assert.ok(url.startsWith('http://127.0.0.1:'+dest+'/move-'));
    await page.goto(url);
    await page.getByText('复制设置',{exact:true}).click();
    await page.getByText('打开工作区',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).sort()),['amber.layout','amber.replies','amber.tools']);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage['amber.tools']).a),'new');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage['amber.replies'])[0]),'private-test');
    assert.ok(network.every(([url,body])=>!body&&!url.includes('private-test')));
    assert.equal((await exit)[0],0);
    await site(old);
    assert.equal(await page.evaluate(()=>localStorage['amber.access']),'do-not-transfer');
    console.log('PASS migration, no overwrite, browser-only, no access key, original preserved, both ports released');
  } finally {
    if(proc&&proc.exitCode===null)proc.kill();
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
