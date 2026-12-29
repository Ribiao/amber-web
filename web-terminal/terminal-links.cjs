// Uses the file suite's real renderer and file server with mocked HC. The browser must
// actually deliver the bytes, not merely call an activation callback.
const assert=require('node:assert/strict');
const fs=require('node:fs');

async function terminal(browser,base,errors,touch,verify){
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
  const worker=page.workers().find(w=>new URL(w.url()).pathname==='/vt-worker-bundle.js');
  assert.ok(worker,'the actual isolated VT is required');
  assert.equal(await worker.evaluate(async()=>{
    try { await fetch('/version.json');return true; } catch { return false; }
  }),false,'worker CSP blocks even same-origin API access');
  const frame=page.frameLocator('#stage iframe'),canvas=frame.locator('#term canvas');
  const box=await canvas.boundingBox();
  const [cols,rows]=await page.evaluate(()=>get('dims').textContent.split(' × ').map(Number));
  const point=(x,y)=>[box.x+(x-.5)*box.width/cols,box.y+(y-.5)*box.height/rows];
  const click=(x,y)=>touch?page.touchscreen.tap(...point(x,y)):page.mouse.click(...point(x,y));
  const wheel=lines=>canvas.evaluate((el,deltaY)=>el.dispatchEvent(new WheelEvent('wheel',{
    bubbles:true,cancelable:true,deltaMode:1,deltaY,clientX:25,clientY:25})),lines);
  const output=async(...parts)=>page.evaluate(async parts=>{
    const f=active.frame.contentWindow;
    for(const part of parts)await f.receive(new TextEncoder().encode(part));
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
  await verify({page,frame,canvas,box,rows,cols,point,click,wheel,output,downloads,inputs,url,download,at,osc,touch});
  assert.deepEqual(inputs,[]);
  assert.deepEqual(downloads,[]);
  assert.ok(await page.evaluate(()=>active?.active()));
  await page.close();
}

async function links({page,frame,cols,point,click,output,downloads,url,download,at,osc,touch}){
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
}

async function pointers({page,frame,canvas,box,rows,point,click,wheel,output,downloads,inputs,url,download,at,osc,touch}){
  const cursor=pointer=>page.waitForFunction(pointer=>{
    const w=active.frame.contentWindow;
    return (w.getComputedStyle(w.document.querySelector('#term canvas')).cursor==='pointer')===pointer;
  },pointer,{timeout:2000});
  await output('\x1b[?1000h\x1b[?1006h');
  if(touch){
    // Folding the ordinary toolbar should not swallow the first link tap.
    await frame.locator('#grip').tap();
    await download(5,1,'b.apk');
    await frame.locator('#grip').tap();
    await frame.locator('#mouse').tap();
    assert.equal(await frame.locator('#mouse').getAttribute('aria-pressed'),'true');
    assert.deepEqual(await canvas.boundingBox(),box);
    await frame.locator('#mouseRight').tap();
    await click(5,1);
    assert.equal(await frame.locator('#mouseLeft').getAttribute('aria-pressed'),'true');
    await page.mouse.click(...point(2,2),{button:'right'});
    await frame.locator('#mouseRight').tap();
    await page.mouse.move(...point(4,2));
    await page.mouse.down({button:'right'});
    await page.mouse.move(...point(7,2));
    await page.mouse.up({button:'right'});
    assert.equal(await frame.locator('#mouseRight').getAttribute('aria-pressed'),'false');
    await page.waitForTimeout(70);
    assert.deepEqual(downloads,[]);
    assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x1b[<2;5;1M\x1b[<2;5;1m','\x1b[<2;2;2M\x1b[<2;2;2m']);
  }
  await download(5,1,'b.apk');
  await click(2,2);
  await page.waitForTimeout(80);
  assert.deepEqual(inputs.splice(0).map(b=>b.toString()),['\x1b[<0;2;2M\x1b[<0;2;2m']);
  // Move both link types into history, including a soft-wrapped URL
  // straddling the boundary between scrollback and the live viewport.
  await output('\x1b[?1000l\x1b[?1006l'+at(1,rows)+'\r\n'.repeat(3));
  if(touch)assert.ok(await frame.locator('#mouseButtons').isHidden());
  await wheel(-3);
  await frame.locator('#latest').waitFor();
  await download(6,1,'b.apk');
  await download(7,4,'plain.apk',url+'plain.apk&x=1&y=2');
  await frame.locator('#latest').click();
  // A stationary pointer used to leave a blue stripe on the *screen*
  // after the link scrolled away. Check the actual canvas, including a
  // real SGR underline that must move with its text.
  const pixels=row=>canvas.evaluate((c,[row,rows])=>{
    const h=c.height/rows;
    const data=c.getContext('2d').getImageData(0,Math.round((row-1)*h),c.width,Math.floor(h)).data;
    let blue=0,red=0;
    for(let i=0;i<data.length;i+=4){
      if(data[i+2]-data[i+1]>23&&data[i+1]-data[i]>18)blue++;
      if(data[i]-data[i+1]>100&&data[i+2]<60)red++;
    }
    return {blue,red};
  },[row,rows]);
  await output(at(1,rows)+'\r\n'.repeat(8)+'\x1b[2J'+
    at(1,2)+'\x1b[4;38;2;255;0;0m          \x1b[0m'+
    at(1,6)+url+'a.apk'+at(1,12)+osc(url+'a.apk','first')+' '+osc(url+'b.apk','second')+at(1,15));
  assert.ok((await pixels(2)).red>0);
  await page.mouse.move(...point(4,6));
  await cursor(true);
  assert.equal((await pixels(6)).blue,0);
  await download(4,6,'a.apk');
  await cursor(false);
  await wheel(-4);
  await frame.locator('#latest').waitFor();
  await page.waitForTimeout(125);
  assert.equal((await pixels(2)).red,0);
  assert.ok((await pixels(6)).red>0);
  assert.equal((await pixels(6)).blue,0);
  await page.mouse.move(...point(4,10));
  await cursor(true);
  await wheel(4);
  await cursor(false);
  await page.mouse.move(...point(3,12));
  await cursor(true);
  assert.equal((await pixels(12)).blue,0);
  await output('\x1b[2J\x1b[Hcleared');
  await cursor(false);
  assert.equal((await pixels(12)).blue,0);
}

async function touchCopy({page,cols,rows,point,wheel,output,at,frame,inputs}){
  const cdp=await page.context().newCDPSession(page);
  const finger=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x?[{x,y}]:[]});
  const sheet=page.locator('.terminalCopy[open]');
  const marks=sheet.locator('.copyMarks>div');
  async function drag(from,to){
    await finger('touchStart',...from);
    await finger('touchMove',...to);
    await page.waitForTimeout(65);
    await finger('touchEnd');
  }
  const copy=async()=>{
    await sheet.getByRole('button',{name:'复制选区'}).tap();
    return page.evaluate(()=>window.copiedTerminal);
  };
  const open=async()=>{
    await page.locator('#copyTerminal').tap();
    await sheet.waitFor();
  };
  const selectLine=async row=>{
    await open();
    await page.touchscreen.tap(...point(7,row));
  };
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async text=>{window.copiedTerminal=text}
  }}));
  const long='run-example '+('参数'.repeat(cols))+' end';
  await output('\x1b[2J'+at(1,1)+'  中文 😀'+at(1,2)+'<b>text</b>'+at(1,3)+long);
  await page.locator('#copyTerminal').tap();
  assert.ok((await copy()).includes('中文 😀\n<b>text</b>'));
  await page.evaluate(()=>delete window.copiedTerminal);
  // Holding still past the old timer, browser context menu and release
  // must all leave the terminal in reading mode.
  await finger('touchStart',...point(3,1));
  await page.waitForTimeout(550);
  assert.equal(await sheet.count(),0);
  await finger('touchEnd');
  await page.waitForTimeout(75);
  assert.equal(await sheet.count(),0);
  assert.deepEqual(inputs,[]);
  await selectLine(1);
  assert.equal(await marks.count(),1);
  assert.equal(await sheet.locator('b').count(),0);
  assert.equal(await page.evaluate(()=>window.copiedTerminal),undefined);
  await output(at(1,1)+'changed');
  await sheet.getByRole('button',{name:'复制选区'}).tap();
  assert.equal(await page.evaluate(()=>window.copiedTerminal),'中文 😀');
  await selectLine(4);
  assert.equal(await copy(),long);
  await open();
  await finger('touchStart',...point(4,2));
  await finger('touchMove',...point(7,2));
  await page.waitForTimeout(90);
  await finger('touchEnd');
  assert.equal(await copy(),'text');
  await selectLine(2);
  await sheet.getByRole('button',{name:'全选'}).tap();
  assert.ok((await copy()).includes('<b>text</b>\n'+long));
  await selectLine(4);
  await drag(point(4,2),point(7,2));
  assert.equal(await copy(),'text');
  await selectLine(2);
  const handle=await sheet.locator('.copyHandle.end').boundingBox();
  const top=[handle.x+20,handle.y+20];
  await drag(top,[top[0]-(point(11,2)[0]-point(7,2)[0]),top[1]]);
  assert.equal(await copy(),'<b>text');
  await output(at(1,rows)+'\r\n'.repeat(3));
  await wheel(-3);
  await frame.locator('#latest').waitFor();
  await selectLine(2);
  assert.equal(await copy(),'<b>text</b>');
  await selectLine(2);
  await sheet.getByRole('button',{name:'取消'}).tap();
  await finger('touchStart',...point(3,2));
  await finger('touchMove',...point(3,4));
  await page.waitForTimeout(530);
  await finger('touchEnd');
  assert.equal(await sheet.count(),0);
  assert.equal(await page.evaluate(()=>window.copiedTerminal),'<b>text</b>');
  await cdp.detach();
}

async function scrollSelection({page,point,canvas,rows,cols,at,wheel,inputs,output}){
  const select=async(y,release=true)=>{
    await page.mouse.move(...point(3,y));
    await page.mouse.down();
    await page.mouse.move(...point(10,y),{steps:4});
    if(release)await page.mouse.up();
    await page.waitForTimeout(60);
  };
  const copy=()=>canvas.evaluate(el=>{
    const w=el.ownerDocument.defaultView;
    const data=new w.DataTransfer();
    w.document.dispatchEvent(new w.ClipboardEvent('copy',{clipboardData:data,cancelable:true}));
    return data.getData('text/plain');
  });
  const color=y=>canvas.evaluate((el,[y,rows,cols])=>Array.from(el.getContext('2d').getImageData(
    Math.floor(4.05*el.width/cols),Math.floor((y-.93)*el.height/rows),1,1).data),[y,rows,cols]);
  const line=(y,n)=>at(1,y)+'  row-'+String(n).padStart(4,'0');
  const rowsAt=y=>'\x1b[2J'+line(y-3,6)+line(y,9)+line(y+3,12);
  await output(at(1,rows)+'\r\n'.repeat(15)+rowsAt(9));
  const background=await color(9);
  await select(9);
  const highlight=await color(9);
  assert.notDeepEqual(highlight,background);
  const check=async(y,previous)=>{
    assert.equal(await copy(),'row-0009');
    assert.deepEqual(await color(y),highlight);
    assert.deepEqual(await color(previous),background);
  };
  await wheel(-3);await output();await check(12,9);
  await wheel(3);await output();await check(9,12);
  await select(9,false);await wheel(-3);await output();await page.mouse.up();
  assert.equal(await copy(),'6\n\n\n  r','wheel drag extends to the stationary pointer');
  await wheel(3);await output();
  // A remote TUI decides its own scroll distance. A single wheel step
  // can move several lines, no lines, or a completely different page.
  await output('\x1b[?1049h\x1b[?1000h\x1b[?1006h'+rowsAt(9));
  await select(9);
  const report=async n=>{
    await wheel(n);
    await page.waitForTimeout(50);
    assert.equal(inputs.length,1);
    assert.match(inputs.shift().toString(),/^\x1b\[<6[45];\d+;\d+M$/);
  };
  await report(-1);await check(9,12);
  await output('\x1b[?2026h\x1b[2J'+line(9,6));
  assert.equal(await copy(),'row-0009','copy before synchronized redraw commits');
  await output(line(12,9)+line(15,12)+'\x1b[?2026l');
  await check(12,9);
  await report(1);await output(rowsAt(9));await check(9,12);
  await report(-1);await output('\x1b[2J'+line(6,9)+line(12,9));
  assert.equal(await copy(),'','ambiguous matches');
  assert.deepEqual(await color(9),background);
  // Reverse-direction selection spanning two rows with wide characters.
  const pair=y=>'\x1b[2J'+at(1,y)+'  你好世界'+at(1,y+1)+'  next row';
  await output(pair(9));
  await page.mouse.move(...point(10,10));await page.mouse.down();
  await page.mouse.move(...point(3,9),{steps:4});await page.mouse.up();
  const original='你好世界\n  next row';
  assert.equal(await copy(),original);
  await report(1);await output(pair(5));
  assert.equal(await copy(),original);
  assert.deepEqual(await color(5),highlight);
  assert.deepEqual(await color(9),background);
  await report(1);await output('\x1b[2J'+line(5,42));
  assert.equal(await copy(),'','selected lines left the alternate buffer');
  assert.deepEqual(await color(5),background);
  await output(rowsAt(9));await select(9,false);await report(-1);
  await output(rowsAt(12));await page.mouse.up();
  assert.equal(await copy(),'6\n\n\n  r','remote drag tracks the fixed end only');
}

module.exports=async function checkLinks(browser,base,errors,touch){
  // Separate browser contexts also avoid the browser's burst download limit.
  await terminal(browser,base,errors,touch,links);
  await terminal(browser,base,errors,touch,pointers);
  if(touch)await terminal(browser,base,errors,touch,touchCopy);
  else await terminal(browser,base,errors,false,scrollSelection);
  console.log('PASS',touch?'phone':'desktop','OSC 8, plain and Markdown links, downloads, SGR mouse, hover pixels and history');
};
