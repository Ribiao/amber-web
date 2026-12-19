// Uses the file suite's real renderer and file server with mocked HC. The browser must
// actually deliver the bytes, not merely call an activation callback.
const assert=require('node:assert/strict');
const fs=require('node:fs');

module.exports=async function checkLinks(browser,base,errors,touch){
  const page=await browser.newPage({viewport:touch?{width:361,height:713}:{width:1160,height:760},
    hasTouch:touch,isMobile:touch,acceptDownloads:true});
  const inputs=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api',r=>r.fulfill({json:[{Address:'t1',Created:1,Program:'shell',State:'live'}]}));
  await page.routeWebSocket('**/events',()=>{});
  await page.routeWebSocket('**/attach',socket=>socket.onMessage(msg=>{
    if(typeof msg!=='string')inputs.push(msg);
    else if(JSON.parse(msg).address)socket.send(JSON.stringify('ready'));
  }));
  await page.goto(base);
  await page.locator('.recent').first().click();
  await page.waitForFunction(()=>active?.active());
  const frame=page.frameLocator('#stage iframe'),canvas=frame.locator('#term canvas');
  const box=await canvas.boundingBox();
  const [cols,rows]=await page.evaluate(()=>get('dims').textContent.split(' × ').map(Number));
  const point=(x,y)=>[box.x+(x-.5)*box.width/cols,box.y+(y-.5)*box.height/rows];
  const click=(x,y)=>touch?page.touchscreen.tap(...point(x,y)):page.mouse.click(...point(x,y));
  const output=async(...parts)=>page.evaluate(async parts=>{
    const f=active.frame.contentWindow;
    for(const part of parts)f.receive(new TextEncoder().encode(part));
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  },parts);
  const downloads=[],url=new URL('/download?name=',base).href;
  page.on('download',file=>downloads.push(file.url()));
  const download=async(x,y,name,source=url+name,gesture=click)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),gesture(x,y)]);
    assert.equal(file.suggestedFilename(),name);
    assert.equal(file.url(),source);
    assert.equal(fs.readFileSync(await file.path(),'utf8'),'download '+name);
    await file.delete();
    assert.deepEqual(downloads.splice(0),[source]);
    assert.deepEqual(inputs,[]);
  };
  const osc=(href,label)=>'\x1b]8;;'+href+'\x1b\\'+label+'\x1b]8;;\x1b\\';
  const at=(x,y)=>'\x1b['+y+';'+x+'H';
  // Split the OSC introducer, URI, ST and a pair of adjacent wide labels.
  await output('\x1b[2J'+at(1,1)+'\x1b]', '8;id=a;'+url.slice(0,12),url.slice(12)+'a.apk\x1b',
    '\\下载\x1b]8;;\x07'+osc(url+'b.apk','下载')+at(1,2)+'hello'+
    at(cols-10,3)+'('+url+'plain.apk&x=1&y=2).'+at(1,6)+'[附件]('+url+'file.zip)'+
    at(1,8)+osc('javascript:alert(1)',url+'wrong.apk')+
    at(1,9)+osc('https://example.test/path?q=1&z=2','查看')+
    at(1,10)+'/download?name=file.zip'+at(1,11));
  await download(2,1,'a.apk');
  await download(7,1,'b.apk');
  await download(7,4,'plain.apk',url+'plain.apk&x=1&y=2');
  await download(3,6,'file.zip');
  await download(3,10,'file.zip');
  await click(3,8);
  assert.equal(await page.locator('dialog[open]').count(),0);
  await click(2,9);
  await page.locator('#dialog[open] .linkAddress').waitFor();
  assert.equal(await page.locator('.linkAddress').textContent(),'https://example.test/path?q=1&z=2');
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{window.copiedLink=text}
    }});
  });
  await page.getByRole('button',{name:'复制链接'}).click();
  assert.equal(await page.evaluate(()=>window.copiedLink),'https://example.test/path?q=1&z=2');
  await page.click('#cancel');
  assert.deepEqual(downloads,[]);
  // HC may restore a soft wrap as two independent rows on reattach.
  // The first and last fragments must both offer review of the *whole*
  // filename. Neither a partial download nor a guessed one may start.
  const prefix=url+'pl';
  await output(at(cols-prefix.length+1,12)+prefix+at(1,13)+'ain.apk');
  await click(cols-2,12);
  assert.equal(await page.locator('#dialog[open] .linkAddress').innerText(),url+'plain.apk');
  await page.click('#cancel');
  await click(2,13);
  assert.equal(await page.locator('#dialog[open] .linkAddress').innerText(),url+'plain.apk');
  assert.deepEqual(downloads,[]);
  await download(0,0,'plain.apk',url+'plain.apk',()=>page.click('#confirm'));
  await output(at(1,15)+osc('https://user@example.test/path','user')+
    at(1,16)+osc(url+'a.apk&name=b.apk','ambiguous')+
    at(1,17)+osc('file:///tmp/example','file'));
  for(const row of [15,16,17])await click(2,row);
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.deepEqual(downloads,[]);
  if(touch){
    assert.equal(await frame.locator('#direct').getAttribute('aria-pressed'),'false');
    // Real hardware mice must work on touch-first devices, too.
    await download(2,1,'a.apk',url+'a.apk',(x,y)=>page.mouse.click(...point(x,y)));
    const cdp=await page.context().newCDPSession(page);
    const finger=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,
      touchPoints:x?[{x,y}]:[]});
    await finger('touchStart',...point(2,1));
    await finger('touchMove',...point(12,1));
    await finger('touchEnd');
    await finger('touchStart',...point(2,1));
    await page.waitForTimeout(390);
    await finger('touchEnd');
    await cdp.detach();
  }else{
    await page.keyboard.down('ControlOrMeta');
    try{await download(2,1,'a.apk')}finally{await page.keyboard.up('ControlOrMeta')}
  }
  await output('\x1b[?1000h\x1b[?1006h');
  if(touch){
    await frame.locator('#grip').tap();
    await frame.locator('#mouse').tap();
    assert.equal(await frame.locator('#mouse').getAttribute('aria-pressed'),'true');
  }
  await download(5,1,'b.apk');
  await click(2,2);
  await page.waitForTimeout(80);
  assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x1b[<0;2;2M\x1b[<0;2;2m']);
  // Move both link types into history, including a soft-wrapped URL
  // straddling the boundary between scrollback and the live viewport.
  await output('\x1b[?1000l\x1b[?1006l'+at(1,rows)+'\r\n'.repeat(3));
  await canvas.evaluate(el=>el.dispatchEvent(new WheelEvent('wheel',{
    bubbles:true,cancelable:true,deltaMode:1,deltaY:-3,clientX:25,clientY:25})));
  await frame.locator('#latest').waitFor();
  await download(6,1,'b.apk');
  await download(7,4,'plain.apk',url+'plain.apk&x=1&y=2');
  await frame.locator('#latest').click();
  assert.deepEqual(inputs,[]);
  assert.ok(await page.evaluate(()=>active?.active()));
  await page.close();
  console.log('PASS',touch?'phone':'desktop','OSC 8, plain and Markdown links, download bytes, gestures, SGR and history');
};
