// Synthetic login tickets only. No saved preferences, real QR or live auth service.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ui=path.resolve(__dirname,'../tunnel/internal/desktop/ui');

async function assertSquareImage(page,mode){
  const frame=await page.locator('.frame').boundingBox();
  assert.ok(frame.width>=140&&frame.height>=140,mode+' frame has a reliable lower bound '+JSON.stringify(frame));
  assert.ok(Math.abs(frame.width-frame.height)<=1,mode+' frame is square '+JSON.stringify(frame));
  const qr=await page.locator('#qr').evaluate(img=>({complete:img.complete,naturalWidth:img.naturalWidth,naturalHeight:img.naturalHeight}));
  assert.ok(qr.complete&&qr.naturalWidth>0&&qr.naturalHeight>0,mode+' image element loaded');
  const box=await page.locator('#qr').boundingBox();
  assert.ok(box.width>=140&&box.height>=140&&Math.abs(box.width-box.height)<=1,mode+' rendered QR is square '+JSON.stringify(box));
}

async function checkShortViewport(page,mode,width){
  await page.setViewportSize({width,height:1});
  await page.waitForFunction(()=>document.querySelector('#qr').getBoundingClientRect().height>=140);
  await assertSquareImage(page,mode+' zero-height');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight>innerHeight),'short viewport remains scrollable');
  await page.setViewportSize({width,height:240});
  for(const selector of ['#message','.frame','#code']){
    await page.locator(selector).scrollIntoViewIfNeeded();
    const box=await page.locator(selector).boundingBox();
    assert.ok(box.y>=-1&&box.y+box.height<=241,mode+' short viewport shows '+selector+' '+JSON.stringify(box));
  }
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH});
  try{
    for(const [mode,width,height,colorScheme] of [
      ['desktop',1280,800,'light'],['phone',390,812,'dark'],['small',320,568,'dark'],['landscape',844,390,'light'],
    ]){
      const page=await browser.newPage({viewport:{width,height},colorScheme,isMobile:mode==='phone'||mode==='small',hasTouch:mode==='phone'||mode==='small'});
      page.setDefaultTimeout(4000);
      const errors=[],requests=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('request',request=>requests.push(new URL(request.url()).pathname));
      await page.addInitScript(()=>{
        const original=Storage.prototype.getItem;
        Storage.prototype.getItem=function(key){
          if(key==='amber.layout')throw new Error('login must not read saved workspace preferences');
          return original.call(this,key);
        };
      });
      let unpaired=false;
      await page.route('http://localhost/**',async route=>{
        const url=new URL(route.request().url()),file=url.pathname.slice(1)||'login.html';
        if(file==='auth/start'&&unpaired)return route.fulfill({json:{unpaired:true}});
        if(file==='auth/start')return route.fulfill({json:{
          id:'synthetic-ticket',poll:'synthetic-poll',code:'123456',
          image:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="white"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1zM11 11h3v3h-3zM16 12h4v4h-4zM12 18h3v2h-3z" fill="black"/></svg>'),
        }});
        if(file==='auth/poll')return route.fulfill({json:{waiting:true,scanned:false}});
        if(!['login.html','login.js','auth-flow.js','amber.svg'].includes(file))return route.abort();
        return route.fulfill({path:path.join(ui,file)});
      });
      const zeroStart=mode==='small'||mode==='landscape';
      if(zeroStart)await page.setViewportSize({width,height:1});
      await page.goto('http://localhost/login.html');
      await page.waitForSelector('#qr:visible');
      await assertSquareImage(page,mode);
      if(zeroStart){
        await checkShortViewport(page,mode+' initial',width);
        await page.setViewportSize({width,height});
      }
      assert.equal(await page.textContent('#code'),'123 456');
      assert.equal(await page.textContent('#host'),'localhost');
      assert.match(await page.textContent('#help'),/Amber Android/);
      assert.match(await page.locator('ol').textContent(),/主页打开「扫码与设备」/);
      assert.match(await page.locator('ol').textContent(),/「扫一扫」/);
      assert.match(await page.locator('ol').textContent(),/核对域名和六位数字/);
      assert.equal(await page.locator('.sameDevice').textContent(),'在 Amber 内打开此页时，点右上角「识别当前页 → 登录当前页」。');
      assert.equal(await page.locator('ol').isVisible(),mode==='desktop'||mode==='landscape');
      assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),colorScheme==='dark'?'#101417':'#f4f5f7');
      const frame=await page.locator('.frame').boundingBox();
      assert.ok(frame.y>=0&&frame.y+frame.height<=height+1,mode+' QR remains inside the viewport '+JSON.stringify(frame));
      const codeBox=await page.locator('#code').boundingBox();
      assert.ok(codeBox.y>=0&&codeBox.y+codeBox.height<=height+1,mode+' verification code remains inside the viewport '+JSON.stringify(codeBox));
      const main=await page.locator('main').boundingBox();
      assert.ok(main.y>=0&&main.y+main.height<=height+1,mode+' login card remains inside the viewport '+JSON.stringify(main));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),mode+' horizontal overflow');
      await page.locator('#replace').focus();
      assert.equal(await page.locator('#replace').evaluate(el=>getComputedStyle(el).outlineWidth),'2px');
      assert.equal(requests.filter(file=>file==='/appearance.js').length,0);
      if(process.env.AMBER_NAV_SHOTS)await page.screenshot({path:path.join(process.env.AMBER_NAV_SHOTS,'login-'+mode+'.png'),scale:'css'});
      await checkShortViewport(page,mode+' restored',width);
      await page.setViewportSize({width,height});
      if(mode==='small'){
        unpaired=true;
        await page.click('#replace');
        await page.waitForFunction(()=>document.getElementById('message').textContent==='尚未绑定手机');
        assert.ok(await page.locator('#notice').isVisible());
        await page.setViewportSize({width,height:240});
        const frame=await page.locator('.frame').boundingBox();
        assert.ok(frame.width>=140&&frame.height>=140&&Math.abs(frame.width-frame.height)<=1,'notice frame remains square');
        await page.locator('#again').scrollIntoViewIfNeeded();
        const retry=await page.locator('#again').boundingBox();
        assert.ok(retry.y>=-1&&retry.y+retry.height<=241,'unpaired notice and retry remain reachable');
      }
      assert.deepEqual(errors,[]);
      console.log('PASS',mode,width+'x'+height,'system theme, Android instructions, QR/code visibility, focus and restricted resources');
      await page.close();
    }
  }finally{await browser.close()}
})();
