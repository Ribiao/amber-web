// Invoked by TestFileBrowser against a temporary share, never a live Mac.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const checkLinks=require('./terminal-links.cjs');
const [base,share]=process.argv.slice(2);
assert.ok(base.startsWith('http://127.0.0.1:'));
const shot=async(page,name)=>{
  if(process.env.AMBER_SCREENSHOTS)await page.screenshot({path:path.join(process.env.AMBER_SCREENSHOTS,name+'.png')});
};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH,headless:true});
  try{
    const errors=[];
    for(const touch of [false,true]){
      const page=await browser.newPage({viewport:touch?{width:361,height:713}:{width:1160,height:760},
        isMobile:touch,hasTouch:touch,colorScheme:touch?'dark':'light',acceptDownloads:true});
      page.setDefaultTimeout(5000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{if(r.url().includes(':7822'))errors.push('unexpected request to Agent')});
      const click=selector=>touch?page.tap(selector):page.click(selector);
      const wait=selector=>page.waitForSelector(selector);
      const open=title=>click('.fileLabel[aria-label="'+title+'"]');
      const save=async(name,content)=>{
        const [file]=await Promise.all([page.waitForEvent('download'),click('a[aria-label="下载 '+name+'"]')]);
        assert.equal(file.suggestedFilename(),name);
        const buf=fs.readFileSync(await file.path());
        assert.equal(buf.length,content.length);
        assert.ok(buf.equals(content));
      };
      await page.goto(base);
      await click(touch?'#homeFiles':'#browseFiles');
      await wait('.fileLabel.folder');
      await page.waitForTimeout(180);
      await shot(page,touch?'phone':'desktop');
      await open('预览 README.md');
      assert.equal(await page.textContent('#filePreview pre'),'# Amber\n<script>alert(1)</script>');
      await click('[aria-label="返回列表"]');
      await open('Amber 安装包');
      await wait('.fileLabel[aria-label="0.17.5"]');
      assert.ok(await page.isHidden('#uploadFiles'));
      assert.equal(await page.locator('.fileLabel').first().textContent(),'0.17.5');
      await open('0.17.5');
      await save('Amber-0.17.5.apk',Buffer.from('release'));
      await click('#crumbs button:first-child');
      await open('文档');
      await wait('[aria-label="复制路径 测试 & #1.txt"]');
      await page.context().grantPermissions(['clipboard-read','clipboard-write']);
      await click('[aria-label="复制路径 测试 & #1.txt"]');
      await wait('#fileReport');
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),share+'/文档/测试 & #1.txt');
      await save('测试 & #1.txt',Buffer.from('0123456789'));
      const name=touch?'手机 & test.txt':'本地测试.txt';
      const payload=Buffer.from('hello + 世界');
      const files=[{name,mimeType:'text/plain',buffer:payload},{name:'测试 & #1.txt',mimeType:'text/plain',buffer:Buffer.from('NO')}];
      await page.setInputFiles('#filePicker',files);
      assert.equal(fs.existsSync(share+'/文档/'+name),false);
      await click('#confirmUpload');
      await wait('#fileReport.error');
      assert.match(await page.textContent('#fileReport'),/同名/);
      assert.equal(fs.readFileSync(share+'/文档/测试 & #1.txt','utf8'),'0123456789');
      await save(name,payload);
      await page.fill('#fileSearch',name);
      assert.equal(await page.locator('.fileEntry').count(),1);
      await click('#parentFolder');
      await wait('.fileLabel[aria-label="文档"]');
      if(!touch){
        // Use the same in-memory bytes for comparison, but let the browser
        // own the actual download. The app must never construct a large blob.
        const n='80 MiB.bin',data=crypto.randomBytes(80*1024*1024);
        fs.writeFileSync(path.join(share,n),data);
        await click('#reloadFiles');
        await wait('[aria-label="下载 80 MiB.bin"]');
        const t=performance.now();
        await save(n,data);
        console.log('80 MiB browser download + byte comparison on loopback:',Math.round(performance.now()-t),'ms');
        fs.unlinkSync(path.join(share,n));
      }else{
        await page.setViewportSize({width:320,height:600});
        await wait('.fileLabel[aria-label="文档"]');
        assert.ok(await page.evaluate(()=>document.querySelector('#fileList').scrollWidth<=320));
      }
      // Same-directory reload must retain pagination and the first visible
      // file even if another client inserts an earlier filename.
      const many=Array.from({length:260},(_,i)=>({Name:'fixture-'+i+'.txt',Size:8}));
      await page.route('**/files?*',r=>r.fulfill({json:{Path:share,Files:many}}));
      await click('#reloadFiles');
      await wait('.moreFiles');
      await click('.moreFiles');
      const position=()=>page.evaluate(()=>{
        const list=document.getElementById('fileList'),box=list.getBoundingClientRect();
        const item=document.elementFromPoint(box.left+box.width/2,box.top+6).closest('.fileEntry');
        return [list.querySelectorAll('.fileEntry').length,item.dataset.name,Math.round(item.getBoundingClientRect().top-box.top)];
      });
      await page.evaluate(()=>{document.getElementById('fileList').scrollTop=7600});
      const before=await position();
      assert.equal(before[0],200);
      many.unshift({Name:'added.txt',Size:4});
      await click('#reloadFiles');
      await page.waitForFunction(()=>document.querySelector('.fileEntry')?.dataset.name==='added.txt');
      assert.deepEqual(await position(),before);
      await click('#closeFiles');
      assert.ok(await page.isHidden('#files'));
      await page.close();
    }
    // The direct bookmark uses no terminal RPCs, subscriptions or WebViews.
    const direct=await browser.newPage({viewport:{width:1024,height:768}});
    const calls=[];
    direct.on('websocket',socket=>calls.push(socket.url()));
    direct.on('request',r=>{if(['/api','/surface','/attach','/events'].includes(new URL(r.url()).pathname))calls.push(r.url())});
    const pixels=await direct.screenshot();
    fs.writeFileSync(path.join(share,'图片.png'),pixels);
    await direct.setContent('<h1>Amber</h1>');
    await direct.pdf({path:path.join(share,'季度小结.pdf')});
    await direct.goto(base+'/?files');
    await direct.waitForSelector('.fileLabel.image');
    await direct.click('.fileLabel.image');
    await direct.waitForFunction(()=>document.querySelector('#filePreview img')?.naturalWidth>0);
    await direct.keyboard.press('Escape');
    await direct.waitForSelector('.fileLabel.pdf');
    const res=await direct.request.get(await direct.locator('.fileLabel.pdf').getAttribute('href').then(h=>base+h));
    assert.equal(res.headers()['content-type'],'application/pdf');
    assert.match(res.headers()['content-disposition'],/^inline/);
    assert.ok((await res.body()).equals(fs.readFileSync(path.join(share,'季度小结.pdf'))));
    await shot(direct,'direct');
    // NetBird HTTP does not have the secure clipboard API. Capture the
    // synchronous copy event without writing into the machine clipboard.
    await direct.evaluate(()=>{
      Object.defineProperty(navigator,'clipboard',{value:undefined});
      document.addEventListener('copy',e=>{
        const el=document.activeElement;
        window.copied=el.value.slice(el.selectionStart,el.selectionEnd);e.preventDefault();
      });
    });
    await direct.click('[aria-label="复制路径 README.md"]');
    assert.equal(await direct.evaluate(()=>window.copied),share+'/README.md');
    const transfer=await direct.evaluateHandle(()=>{
      const dt=new DataTransfer();
      dt.items.add(new File(['drop test'],'drag.txt',{type:'text/plain'}));
      return dt;
    });
    await direct.dispatchEvent('#fileList','drop',{dataTransfer:transfer});
    await direct.click('#confirmUpload');
    await direct.waitForSelector('[aria-label="下载 drag.txt"]');
    assert.equal(fs.readFileSync(share+'/drag.txt','utf8'),'drop test');
    // Real Go upload endpoint and renderer, deterministic HC sessions.
    // Use a DataTransfer instead of modifying the system clipboard.
    const term=await browser.newPage({viewport:{width:1120,height:730},deviceScaleFactor:2});
    term.setDefaultTimeout(4500);
    term.on('pageerror',e=>errors.push(e.message));
    const sent=[],automatic=[];
    await term.route('**/api',r=>r.fulfill({json:['t1','t2'].map((Address,i)=>({Address,Created:i+1,Program:'shell',State:'live'}))}));
    await term.routeWebSocket('**/events',()=>{});
    await term.routeWebSocket('**/attach',socket=>{
      let addr;
      socket.onMessage(b=>{
        if(typeof b!=='string'){sent.push([addr,b.toString()]);return}
        const a=JSON.parse(b);
        if(a.op==="automatic")automatic.push(a.text);
        if(a.address){addr=a.address;socket.send(JSON.stringify('ready'))}
      });
    });
    const transferFiles=async(locator,files,text='',drop=false)=>locator.evaluate((el,{files,text,drop})=>{
      const data=new DataTransfer();
      if(text)data.setData('text/plain',text);
      for(const [name,payload,type] of files){
        const bytes=type==='image/png'?Uint8Array.from(atob(payload),c=>c.charCodeAt(0)):payload;
        data.items.add(new File([bytes],name,{type:type||'text/plain'}));
      }
      const opts={bubbles:true,cancelable:true};
      el.dispatchEvent(drop?new DragEvent('drop',{...opts,dataTransfer:data}):new ClipboardEvent('paste',{...opts,clipboardData:data}));
    },{files,text,drop});
    await term.goto(base);
    await term.locator('.recent').first().click();
    const ready=address=>term.waitForFunction(a=>current?.startsWith(a+'#')&&active?.active(),address);
    await ready('t1');
    const terminal=term.frameLocator('iframe:not([hidden])').locator('#term textarea');
    const done=async()=>{
      await term.locator('#attachmentJob').waitFor({state:'hidden'});
      await term.waitForTimeout(80);
    };
    await transferFiles(terminal,[],'normal');
    const png=['image.png',pixels.toString('base64'),'image/png'];
    await transferFiles(terminal,[png],'ignored fallback');
    await done();
    assert.deepEqual(sent.shift(),['t1','normal']);
    const [address,reference]=sent.shift();
    assert.equal(address,'t1');
    assert.ok(!/[\r\n]/.test(reference));
    const imagePath=reference.trim().replace(/^'|'$/g,'');
    assert.ok(path.basename(imagePath).startsWith('screenshot-'));
    assert.ok(fs.readFileSync(imagePath).equals(pixels));
    await transferFiles(terminal,[png]);
    await done();
    assert.notEqual(sent.shift()[1],reference);
    // Same grid, regardless of foreground process name. A stationary
    // click forwards one press/release. Dragging must never do so.
    const output=async text=>{
      await term.evaluate(data=>active.frame.contentWindow.receive(new TextEncoder().encode(data)),text);
      await term.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    };
    await terminal.evaluate(el=>{
      const w=el.ownerDocument.defaultView;
      w.writes=[];
      Object.defineProperty(w.navigator,'clipboard',{configurable:true,value:{writeText:async s=>w.writes.push(s)}});
    });
    const writes=()=>terminal.evaluate(e=>e.ownerDocument.defaultView.writes.splice(0));
    await output('\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[6;1HBack to bottom · esc\x1b[7;1Hhello world\x1b[8;1H[Image #1]\x1b[9;1H图片 ~/Amber/'+path.basename(imagePath)+'\x1b[1;1H');
    const box=await term.frameLocator('iframe').locator('#term canvas').boundingBox();
    const [cols,rows]=await term.evaluate(()=>get('dims').textContent.split(' × ').map(Number));
    const point=(x,y)=>[box.x+(x-.5)*box.width/cols,box.y+(y-.5)*box.height/rows];
    await term.mouse.click(...point(5,6));await done();
    assert.deepEqual(sent.splice(0),[['t1','\x1b[<0;5;6M\x1b[<0;5;6m']]);
    assert.deepEqual(await writes(),[]);
    await term.mouse.move(...point(1,7));await term.mouse.down();
    await term.mouse.move(...point(5,7),{steps:5});await term.mouse.up();await done();
    assert.deepEqual(await writes(),['hello']);
    assert.deepEqual(sent,[]);
    await term.mouse.move(...point(1,9));await term.mouse.down();
    await term.mouse.move(...point(4,9),{steps:3});await term.mouse.up();await done();
    assert.deepEqual(await writes(),['图片']);
    await terminal.evaluate(el=>{
      const w=el.ownerDocument.defaultView;
      Object.defineProperty(w.navigator,'clipboard',{value:undefined});
      w.document.execCommand=cmd=>{
        if(cmd!=='copy')return false;
        const data=new w.DataTransfer();
        w.document.dispatchEvent(new w.ClipboardEvent('copy',{clipboardData:data,cancelable:true}));
        w.writes.push(data.getData('text/plain'));return true;
      };
    });
    await term.mouse.move(...point(11,7));await term.mouse.down();
    await term.mouse.move(...point(7,7),{steps:3});await term.mouse.up();await done();
    assert.deepEqual(await writes(),['world']);
    await term.mouse.click(...point(5,8));
    await term.waitForSelector('#imageBody .imageGrid button');
    await term.locator('#imageBody .imageGrid button').first().click();
    await term.waitForFunction(()=>get('imageBody').querySelector('img')?.naturalWidth>0);
    await term.keyboard.press('Escape');
    await term.waitForSelector('#imageView',{state:'hidden'});
    await term.mouse.click(...point(18,9));
    await term.waitForFunction(()=>get('imageBody').querySelector('img')?.naturalWidth>0);
    assert.equal(await term.innerText('#imageTitle'),path.basename(imagePath));
    assert.ok((await term.locator('#imageBody img').boundingBox()).width<=1120);
    await term.click('#imageFit');
    assert.ok(await term.isVisible('#imageBody.original'));
    await term.click('#imageClose');
    assert.equal(await term.locator('#imageTray').count(),0);
    // An oversized preview must keep the real browser download available.
    const bigImage='大图 #1.png',bigBytes=Buffer.alloc(20*1024*1024+1);
    pixels.copy(bigBytes);bigBytes[bigBytes.length-1]=42;
    fs.writeFileSync(path.join(share,bigImage),bigBytes);
    await term.evaluate(name=>amberImages.open(current,'~/Amber/'+name),bigImage);
    await term.waitForFunction(()=>get('imageBody').textContent.includes('请下载'));
    assert.equal(await term.locator('#imageBody img').count(),0);
    const [original]=await Promise.all([term.waitForEvent('download'),term.click('#imageSave')]);
    assert.equal(original.suggestedFilename(),bigImage);
    assert.ok(fs.readFileSync(await original.path()).equals(bigBytes));
    await term.click('#imageClose');
    console.log('PASS oversized preview skips decode and preserves the original download');
    await output('\x1b[?1000l\x1b[?1006l\x1b[?1049l');
    await term.mouse.click(...point(5,6));await done();
    assert.deepEqual(await writes(),[]);
    assert.deepEqual(sent,[]);
    console.log('PASS mouse click, selection copy, marker, path, thumbnail and image viewer');
    // Kitty APC boundaries have no connection to WebSocket packet boundaries.
    const apc=(opts,data='')=>'\x1b_G'+opts+';'+data+'\x1b\\';
    const tile=term.frameLocator('iframe:not([hidden])').locator('.kitty-graphics canvas');
    const pixel=()=>tile.evaluate(c=>[...c.getContext('2d').getImageData(1,1,1,1).data]);
    const grid=()=>tile.evaluate(c=>[c.offsetLeft,c.offsetTop,c.offsetWidth,c.offsetHeight]);
    const cell=[Math.round(box.width/cols),Math.round(box.height/rows)];
    const split=async s=>term.evaluate(s=>{
      const receive=active.frame.contentWindow.receive;
      for(const b of new TextEncoder().encode(s))receive(Uint8Array.of(b));
    },s);
    await split('\x1b[?1049h\x1b[4;9H'+apc('a=q,i=32,s=1,v=1,f=24','AAAA')+
      apc('a=T,i=1,f=24,s=1,v=1,r=3,c=6,C=1,q=2','/wAA'));
    await tile.waitFor();
    assert.deepEqual(await pixel(),[255,0,0,255]);
    assert.equal(await term.locator('#imageTray').count(),0);
    assert.deepEqual(await grid(),[8*cell[0],3*cell[1],3*cell[1],3*cell[1]]);
    assert.deepEqual(automatic.splice(0),[apc('i=32','OK')]);
    await output(apc('a=d,d=i,i=1,q=2')+'\x1b[2;3H'+apc('a=p,i=1,p=4,c=2,r=2,C=1,q=2'));
    assert.deepEqual(await grid(),[2*cell[0],cell[1],2*cell[0],2*cell[0]]);
    await output(apc('a=d,d=I,i=1')+apc('a=p,i=1,q=1'));
    await tile.waitFor({state:'detached'});
    assert.match(automatic.shift(),/ENOENT/);
    const compressed=require('node:zlib').deflateSync(Buffer.from([0,0,255,255]));
    await split(apc('a=t,f=32,s=1,v=1,o=z,i=12,q=2',compressed.toString('base64'))+
      apc('a=p,i=12,c=1,r=1,C=1,q=2'));
    await tile.waitFor();
    assert.deepEqual(await pixel(),[0,0,255,255]);
    await output(apc('a=d,d=A'));
    const chunks=png[1].match(/.{1,4096}/g);
    assert.ok(chunks.length>1);
    const stream=chunks.map((s,i)=>apc((i?'':'a=T,i=99,t=d,f=100,c=6,r=3,C=1,')+
      'q=2,m='+Number(i<chunks.length-1),s)).join('');
    await term.evaluate(s=>{
      const receive=active.frame.contentWindow.receive;
      const bytes=new TextEncoder().encode(s);
      for(let n=0;n<bytes.length;n+=997)receive(bytes.subarray(n,n+997));
    },stream);
    await tile.waitFor();
    assert.deepEqual(await grid(),[2*cell[0],cell[1],6*cell[0],Math.ceil(6*cell[0]*768/1024)]);
    await output(apc('a=d,d=I,i=99')+apc('a=T,t=f,i=4,f=100','L3RtcA==')+
      apc('a=T,i=6,f=32,s=4294967295,v=9999','AAAA')+apc('a=T,i=7,f=100','YWJj')+
      apc('a=T,i=8,f=24,s=1,v=1,q=2','/wAA')+apc('a=d,d=I,i=8')+'\x1b[?1049l');
    await tile.waitFor({state:'detached'});
    assert.deepEqual(automatic.splice(0).map(x=>x.split(';')[1].split(':')[0]),['ENOTSUP','ENOSPC','EINVAL']);
    assert.deepEqual(sent,[]);
    console.log('PASS Kitty APC splits, query, RGB, zlib RGBA, PNG chunks, grid placement, deletion, limits');
    // Keep the real VT and renderer in the loop. No simulated text rows.
    const mark='\u{10eeee}', sub=term.frameLocator('iframe:not([hidden])');
    const raster=(w,h,color)=>Buffer.from(Array.from({length:w*h},()=>color).flat()).toString('base64');
    const [cw,ch]=cell;
    const double=raster(2*cw,2*ch,[0,255,0]);
    const virtual=apc('a=T,U=1,i=42,p=15,f=24,s='+2*cw+',v='+2*ch+',r=2,c=2,q=2',double);
    const labels='\x1b[38;5;42m\x1b[3;5H'+mark+'\u0305'+mark+'\x1b[4;5H'+mark+'\u030d'+mark+'\x1b[0m';
    await output(apc('a=q,i=31,e=T,U=1,C=1')+apc('a=q,i=31,e=f'));
    assert.deepEqual(automatic.splice(0),[apc('i=31,e=T,C=1,U=1','OK'),apc('i=31','OK')]);
    await output('\x1b[2J'+virtual+labels);
    await tile.waitFor();
    assert.deepEqual(await grid(),[4*cw,2*ch,2*cw,2*ch]);
    assert.deepEqual(await pixel(),[0,255,0,255]);
    await term.evaluate(()=>openTab(find(current),true));
    await ready('t1');
    await output(labels);
    await tile.waitFor();
    assert.deepEqual(await grid(),[4*cw,2*ch,2*cw,2*ch]);
    await term.mouse.click(...point(6,4));
    const viewer=sub.locator('#kitty-preview');
    await viewer.waitFor();
    assert.equal(await viewer.locator('span').textContent(),'终端小图 · '+2*cw+' × '+2*ch);
    assert.equal((await viewer.locator('canvas').boundingBox()).width,2*cw);
    await viewer.locator('[aria-label="放大"]').click();
    await term.keyboard.press('Escape');
    await viewer.waitFor({state:'detached'});
    assert.deepEqual(sent,[]);
    await output('\x1b[3;5HX');
    assert.equal((await pixel())[3],0);
    await output('\x1b[2J');
    await tile.waitFor({state:'detached'});
    await output(labels);
    await tile.waitFor();
    // The whole image follows its placeholders into scrollback and back.
    await output('\x1b['+rows+';1H'+'\r\n'.repeat(5));
    await tile.waitFor({state:'detached'});
    const mainCanvas=sub.locator('#term > canvas').first();
    await mainCanvas.hover();
    await term.mouse.wheel(0,-120);
    await tile.waitFor();
    assert.deepEqual(await pixel(),[0,255,0,255]);
    await term.evaluate(()=>active.frame.contentWindow.jumpToLive());
    await tile.waitFor({state:'detached'});
    await output(apc('a=d,d=I,i=42'));
    // RGB + high byte and an explicit column. Only one cell should show.
    await output(virtual.replace('i=42','i=33620483')+'\x1b[1;2H\x1b[38;2;1;2;3m'+mark+'\u0305\u030d\u030e\x1b[0m');
    await tile.waitFor();
    assert.deepEqual(await grid(),[cw,0,cw,ch]);
    await output(apc('a=d,d=I,i=33620483'));
    await tile.waitFor({state:'detached'});
    const parent=apc('a=T,i=5,p=10,c=2,r=2,C=1,f=24,s=1,v=1,q=2','/wAA');
    const child=apc('a=T,i=6,p=11,P=5,Q=10,H=2,V=1,c=1,r=1,f=24,s=1,v=1,q=2','AAD/');
    await output('\x1b[?1049h\x1b[2J\x1b[5;5H'+parent+child);
    await tile.waitFor();
    await term.waitForFunction(w=>active.frame.contentDocument.querySelector('.kitty-graphics')?.shadowRoot.firstChild.offsetWidth===w,3*cw);
    await output(apc('a=p,i=5,p=10,P=6,Q=11,q=1'));
    assert.match(automatic.shift(),/ECYCLE/);
    await output('\x1b[7;6H'+apc('a=p,i=5,p=10,c=2,r=2,C=1,q=2'));
    assert.deepEqual(await grid(),[5*cw,6*ch,3*cw,ch+cw]);
    await output('\x1b[3;15r\x1b[2S');
    assert.deepEqual(await grid(),[5*cw,4*ch,3*cw,ch+cw]);
    await output(apc('a=d,d=I,i=5'));
    await tile.waitFor({state:'detached'});
    await output('\x1b[?25l\x1b[r\x1b[2J\x1b[2;2H\x1b[48;2;1;2;3m X\x1b[0m\x1b[2;2H'+parent.replace('p=10','p=10,z=-1'));
    const colorAt=()=>mainCanvas.evaluate((c,[x,y])=>[...c.getContext('2d').getImageData(x*devicePixelRatio+1,y*devicePixelRatio+1,1,1).data],cell);
    await done();
    assert.deepEqual(await colorAt(),[255,0,0,255]);
    await output(apc('a=p,i=5,p=10,z=-1073741825,c=2,r=2,C=1,q=2'));
    assert.deepEqual(await colorAt(),[1,2,3,255]);
    await output(apc('a=d,d=A')+'\x1b[?25h\x1b[?1049l\x1b[2J');
    assert.deepEqual(sent,[]);
    console.log('PASS virtual placeholders, scrollback, high byte, hit testing, zoom, relative placements, scroll margins and z layers');
    await term.evaluate(()=>active.frame.contentWindow.receive(new TextEncoder().encode('\x1b[?2004h')));
    // The PTY sends only a framed 48px tile, with no attachment id.
    const [source,small]=await term.evaluate(()=>{
      const draw=(width,height)=>{
        const c=document.createElement('canvas');c.width=width;c.height=height;
        return c.getContext('2d');
      };
      const a=draw(320,198),b=draw(48,48);
      a.fillStyle='#16415d';a.fillRect(0,0,320,198);
      a.fillStyle='#fda944';a.fillRect(40,50,76,110);
      a.fillStyle='#ddffef';a.fillRect(170,120,120,30);
      b.fillStyle='#999';b.fillRect(0,0,48,48);
      b.fillStyle='#292929';b.fillRect(1,1,46,46);
      b.drawImage(a.canvas,1,10,46,28);
      return [a,b].map(ctx=>ctx.canvas.toDataURL().split(',')[1]);
    });
    const pasteChart=async name=>{
      await transferFiles(terminal,[[name,source,'image/png']]);
      await done();
      assert.equal(sent.shift()[0],'t1');
      assert.equal(await term.locator('#imageTray').count(),0);
    };
    await pasteChart('chart.png');
    await output('\x1b[2;2H'+apc('a=T,i=55,f=100,c=6,r=3,C=1,q=2',small));
    await tile.waitFor();
    await term.mouse.click(...point(3,3));
    await term.waitForFunction(()=>get('imageBody').querySelector('img')?.naturalWidth===320);
    assert.equal(await term.innerText('#imageSize'),'320 × 198');
    const ratio=await term.evaluate(()=>devicePixelRatio);
    if(ratio!==1){
      await term.click('#imagePixels');
      assert.ok(Math.abs((await term.locator('#imageBody img').boundingBox()).width*ratio-320)<1);
      await term.click('#imagePixels');
    }
    await term.click('#imageClose');
    await pasteChart('duplicate.png');
    await term.mouse.click(...point(3,3));
    await term.waitForSelector('#imageBody .imageGrid button');
    assert.equal(await term.locator('#imageBody .imageGrid button').count(),2);
    await term.click('#imageClose');
    await output(apc('a=d,d=I,i=55'));
    await tile.waitFor({state:'detached'});
    assert.deepEqual(sent,[]);
    console.log('PASS framed Kitty thumbnail opens original, ambiguous duplicates require selection');
    const odd="test ' $file.txt";
    await transferFiles(terminal,[[odd,'original'],['multi.txt','PT2']],'do not paste text');
    await term.click('#confirmUpload:enabled');
    await done();
    const quoted="'"+(share+'/'+odd).replaceAll("'","'\\''")+"'";
    assert.deepEqual(sent.shift(),['t1','\x1b[200~'+quoted+' '+share+'/multi.txt \x1b[201~']);
    assert.equal(fs.readFileSync(share+'/'+odd,'utf8'),'original');
    await transferFiles(terminal,[['multi.txt','second']], '',true);
    await term.click('#confirmUpload:enabled');
    await done();
    const renamed=sent.shift()[1].slice(6,-7);
    assert.notEqual(renamed,share+'/multi.txt');
    assert.equal(fs.readFileSync(renamed,'utf8'),'second');
    assert.equal(fs.readFileSync(share+'/multi.txt','utf8'),'PT2');
    await sub.locator('#grip').click();
    await sub.locator('#draft').click();
    await term.waitForFunction(()=>document.activeElement.id==='draftText');
    assert.deepEqual(await sub.locator('#term canvas').first().boundingBox(),box);
    await term.fill('#draftText','before after');
    await term.locator('#draftText').evaluate(e=>e.setSelectionRange(7,7));
    await transferFiles(term.locator('#draftText'),[['draft.png',png[1],png[2]]]);
    await done();
    assert.equal(await term.inputValue('#draftText'),'before '+share+'/draft.png after');
    const editWait=new Promise(resolve=>term.route('**/upload?*',route=>resolve(route),{times:1}));
    await transferFiles(term.locator('#draftText'),[['editing.txt','editing']]);
    await term.click('#confirmUpload:enabled');
    const editing=await editWait;
    await term.fill('#draftText','updated ');
    await term.locator('#draftText').evaluate(el=>el.select());
    await editing.continue();
    await done();
    assert.equal(await term.inputValue('#draftText'),'updated '+share+'/editing.txt ');
    await term.click('#discard');
    const typeWait=new Promise(resolve=>term.route('**/upload?*',route=>resolve(route),{times:1}));
    await transferFiles(terminal,[['late.txt','late']]);
    await term.click('#confirmUpload:enabled');
    const late=await typeWait;
    await term.keyboard.press('x');
    await late.continue();
    await done();
    assert.deepEqual(sent.splice(0),[['t1','x']]);
    assert.ok((await term.inputValue('#draftText')).endsWith('/late.txt '));
    const delayed=new Promise(resolve=>term.route('**/upload?*',route=>resolve(route),{times:1}));
    await transferFiles(terminal,[['slow.txt','slow']]);
    await term.click('#confirmUpload:enabled');
    const slow=await delayed;
    await term.locator('#tabs .tab').nth(1).locator('button').first().click();
    await ready('t2');
    assert.equal(await term.isVisible('#imageTray'),false);
    await slow.continue();await done();
    assert.equal(await term.inputValue('#draftText'),'');
    await term.locator('#tabs .tab').first().locator('button').first().click();
    await ready('t1');
    assert.ok((await term.inputValue('#draftText')).endsWith('/slow.txt '));
    const blocked=new Promise(resolve=>term.route('**/upload?*',route=>resolve(route),{times:1}));
    await transferFiles(terminal,[['abort.txt','no'],['skip.txt','no']]);
    await term.click('#confirmUpload:enabled');
    const aborted=await blocked;await term.click('#cancelAttachment');await aborted.abort().catch(()=>{});
    await done();
    assert.equal(fs.existsSync(share+'/skip.txt'),false);
    assert.deepEqual(sent,[]);
    await term.close();
    await transferFiles(direct.locator('#fileList'),[['clipboard.txt','from clipboard']]);
    await direct.click('#confirmUpload');
    await direct.waitForSelector('[aria-label="下载 clipboard.txt"]');
    assert.equal(fs.readFileSync(share+'/clipboard.txt','utf8'),'from clipboard');
    console.log('PASS clipboard PNG, multi-file, quotes, drag/drop, duplicate, draft, switch, cancel, file view');
    // Stall the first upload until the cancel click. Never enqueue the next one.
    const pending=new Promise(resolve=>direct.route('**/upload?*',route=>resolve(route)));
    await direct.setInputFiles('#filePicker',['cancel.txt','next.txt'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('cancel')})));
    await direct.click('#confirmUpload');
    const stalled=await pending;
    await direct.click('#cancelUpload');
    await stalled.abort().catch(()=>{});
    await direct.waitForSelector('#fileReport.error');
    assert.match(await direct.textContent('#fileReport'),/已取消/);
    assert.equal(fs.existsSync(share+'/next.txt'),false);
    assert.deepEqual(calls,[]);
    await direct.click('#closeFiles');
    await direct.waitForSelector('#homeFiles');
    await direct.close();
    for(const name of ['a.apk','b.apk','plain.apk','file.zip'])
      fs.writeFileSync(path.join(share,name),'download '+name,{flag:'wx'});
    for(const touch of [false,true])await checkLinks(browser,base,errors,touch);
    assert.deepEqual(errors,[]);
    console.log('PASS desktop + touch, listing, releases, upload conflict, search, copy, preview and downloads');
  }finally{await browser.close()}
})();
