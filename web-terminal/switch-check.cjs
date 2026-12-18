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
    cdp.on('Network.responseReceived', e => {
      if (['Script','Image','Document','Stylesheet'].includes(e.type)||new URL(e.response.url).pathname==='/zstd.wasm') resources.add(e.requestId);
    });
    cdp.on('Network.loadingFinished', e => {
      if (resources.delete(e.requestId)) bytes += e.encodedDataLength;
    });
    const zstd=process.argv.includes('--zstd');
    await page.goto('http://127.0.0.1:'+port+'/'+(zstd?'?zstd=1':''));
    await page.waitForFunction(() => rows?.length === 4 && rows.every(t => t.Program === 'cat'));
    let firstBytes;
    const times = [];
    // The fourth tab evicts the oldest renderer. Every iteration below
    // creates a new frame and attachment, even with the warm-tab pool.
    for (let i=0; i<10; i++) {
      const ms = await page.evaluate(async address => {
        const start = performance.now();
        const t = rows.find(t => t.Address === address);
        if (!t || warm.has(id(t))) throw Error('Expected a cold HC renderer');
        openTab(t);
        while (!active?.active() && performance.now()-start < 8000)
          await new Promise(resolve => requestAnimationFrame(resolve));
        if (!active?.active() || current !== id(t)) throw Error(get('notice').textContent);
        return Math.round(performance.now()-start);
      }, 't'+(i%4+1));
      if(zstd)await page.waitForFunction(()=>active?.output?.active());
      await page.waitForTimeout(120);
      if (i) times.push(ms);
      else firstBytes = bytes;
    }
    console.log({firstBytes, repeatBytes:bytes-firstBytes, times, medianMs:[...times].sort((a,b)=>a-b)[4]});
    assert.ok(firstBytes>0);
    if (!process.argv.includes('--baseline')) assert.equal(bytes,firstBytes);
  } finally {await browser.close()}
})();
