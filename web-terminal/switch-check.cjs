// Point only at an isolated loopback Amber Web with four HC cat processes.
// Playwright routing disables HTTP caching, so observe real CDP transfers.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535 && ![1469, 7823].includes(port),
  'Use a separate test listener, e.g. node web-terminal/switch-check.cjs 17829');

(async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.BROWSER_PATH});
  try {
    const page = await browser.newPage({viewport:{width:1210,height:830},deviceScaleFactor:2});
    page.setDefaultTimeout(9000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions',{
      offline:false, latency:45, downloadThroughput:1250000, uploadThroughput:1250000,
    });
    const resources = new Set();
    let bytes = 0;
    const engines=[];
    cdp.on('Network.responseReceived', e => {
      const url=new URL(e.response.url);
      if(url.pathname==='/ghostty-vt.wasm')engines.push(url.searchParams.get('v'));
      if (['Script','Image','Document','Stylesheet'].includes(e.type)||url.pathname.endsWith('.wasm')) resources.add(e.requestId);
    });
    cdp.on('Network.loadingFinished', e => {
      if (resources.delete(e.requestId)) bytes += e.encodedDataLength;
    });
    const zstd=process.argv.includes('--zstd');
    await page.goto('http://127.0.0.1:'+port+'/'+(zstd?'?zstd=1':''));
    await page.waitForFunction(() => rows?.length === 4 && rows.every(t => t.Program === 'cat'));
    let firstBytes;
    const baseline=process.argv.includes('--baseline');
    const times = [], cold = [];
    let connects=0;
    page.on('websocket',ws=>{if(ws.url().endsWith('/attach'))connects++});
    // Two full rotations after warmup, followed by forced cache misses.
    // Both paths must reuse the renderer's immutable HTTP assets.
    for (let i=0; i<16; i++) {
      const ms = await page.evaluate(async ({address,force}) => {
        const start = performance.now();
        const t = rows.find(t => t.Address === address);
        if (!t) throw Error('Expected a test terminal');
        if (force) evict(id(t));
        openTab(t);
        while (!active?.active() && performance.now()-start < 8000)
          await new Promise(resolve => requestAnimationFrame(resolve));
        if (!active?.active() || current !== id(t)) throw Error(get('notice').textContent);
        return Math.round(performance.now()-start);
      }, {address:'t'+(i%4+1),force:i>=12});
      if(zstd)await page.waitForFunction(()=>active?.output?.active());
      await page.waitForTimeout(120);
      if (i===0)firstBytes=bytes;
      if (i>=12)cold.push(ms);
      else if(i>=4)times.push(ms);
      if (!baseline&&i===11)assert.equal(connects,4,'switching back must reuse the original attachment');
    }
    const sorted=[...times].sort((a,b)=>a-b);
    console.log({firstBytes,repeatBytes:bytes-firstBytes,times,medianMs:(sorted[3]+sorted[4])/2,cold,connects});
    assert.ok(firstBytes>0);
    if (!baseline){
      assert.equal(bytes,firstBytes);assert.equal(connects,8);
      assert.equal(engines.length,1);assert.ok(engines[0],'must use the versioned VT module');
    }
  } finally {await browser.close()}
})();
