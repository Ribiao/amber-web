const fs = require('node:fs'),
  path = require('node:path');
const { chromium } = require('playwright');
const base = path.resolve(__dirname, '../tunnel/internal/desktop/ui');
(async () => {
  const b = await chromium.launch({
    executablePath: process.env.BROWSER_PATH,
    headless: true,
    args: ['--disable-background-networking', '--no-first-run'],
  });
  try {
    // Repeated getImageData can switch just one canvas to software
    // rasterization mid-comparison. Fix the hint for both, test both paths.
    for (const readback of [true,false]) for (const [dpr, font, width, height] of [
      [1, 14, 740, 520],
      [2.625, 10, 396, 554],
      [2, 15, 812, 548],
    ]) {
      const p = await b.newPage({
        viewport: { width: width * 2 + 32, height: height + 24 },
        deviceScaleFactor: dpr,
      });
      p.on('pageerror', (e) => {
        process.exitCode = 1;
        console.error(e.message);
      });
      await p.route('http://localhost/**', (r) => {
        const name = new URL(r.request().url()).pathname.slice(1);
        if (!name)
          return r.fulfill({
            contentType: 'text/html',
            body:
              '<iframe src="/surface.html#' +
              font +
              '" width="' +
              width +
              '" height="' +
              height +
              '"></iframe><iframe src="/surface.html#' +
              font +
              '" width="' +
              width +
              '" height="' +
              height +
              '"></iframe>',
          });
        // The harness supplies its own bridge to compare the two canvases.
        if(name==='surface.js')return r.fulfill({contentType:'text/javascript',body:''});
        if(name==='ghostty-vt.wasm')return r.fulfill({contentType:'application/wasm',path:path.join(base,name)});
        let data = fs.readFileSync(
          name === 'screen.js' && process.argv[2] ? process.argv[2] : path.join(base, name),
        );
        if (name === 'screen.js')
          // Keep a scalar reference. Comparing two batched canvases would
          // miss even a one-pixel error in the spacing of a long run.
          data = `
            window.amberTerminal={
              engine:window===parent.frames[0]?WebAssembly.compileStreaming(fetch('/ghostty-vt.wasm')):undefined,
              postMessage(){},bindDesktop(t){window.term=t}};
            const canvas=HTMLCanvasElement.prototype,context=canvas.getContext;
            canvas.getContext=function(type,options){
              return context.call(this,type,type==='2d'?{...options,willReadFrequently:${readback}}:options);
            };
            const proto=CanvasRenderingContext2D.prototype,fill=proto.fillText;
            if(window===parent.frames[1])delete proto.letterSpacing;
            window.runs=0;
            proto.fillText=function(text,...args){
              if(/^[ -~]{4,}$/.test(text))window.runs++;
              return fill.call(this,text,...args);
            };
          ` + data;
        return r.fulfill({
          body: data,
          contentType: name === 'surface.html' ? 'text/html' : 'text/javascript',
        });
      });
      await p.goto('http://localhost/');
      await p.waitForFunction(() => [frames[0], frames[1]].every((w) => w.term && w.receive));
      const results = await p.evaluate(async () => {
        const [a, b] = [frames[0], frames[1]],
          t = a.term,
          { cols, rows } = t;
        const { width: cw, height: ch } = t.renderer.getMetrics();
        const pixels = (w) => {
          const c = w.term.renderer.getCanvas();
          return new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer);
        };
        const out = { cols, rows, cw, ch, steps: 0, count: 0, err: {}, max: 0 };
        // A parent document's animation callback can run before its children.
        // Sample only after both terminal paint callbacks for that frame.
        const raf = () => Promise.all([a, b].map((w) => new Promise((r) => w.requestAnimationFrame(r))));
        const seq = (s) => new TextEncoder().encode(s);
        const frame = async (label, action) => {
          for (const w of [a, b])
            if (typeof action === 'function') action(w);
            else for (const chunk of [action].flat()) await w.receive(seq(chunk));
          await raf();
          let ref = b.term,
            ctx = ref.renderer.ctx;
          ctx.save();
          ctx.resetTransform();
          ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
          ctx.restore();
          ref.renderer.render(
            ref.wasmTerm,
            true,
            Math.floor(ref.getViewportY()),
            ref,
            ref.scrollbarOpacity,
          );
          const one = pixels(a),
            two = pixels(b);
          let changed = 0,
            lines = new Set();
          for (let i = 0; i < one.length; i++)
            if (one[i] !== two[i]) {
              changed++;
              lines.add(Math.floor(i / ctx.canvas.width / ch / t.renderer.devicePixelRatio));
            }
          out.steps++;
          if (changed) {
            out.count++;
            out.err[label] ??= {
              n: 0,
              first: out.steps,
              rows: [...lines].slice(0, 10),
              pixels: changed,
            };
            out.err[label].n++;
            if (changed > out.max) {
              out.max = changed;
              out.maxLabel = label;
              window.shots = [a, b].map((w) => w.term.renderer.getCanvas().toDataURL());
            }
          }
        };
        const lines = (n, prefix) =>
          Array.from(
            { length: n },
            (_, i) =>
              prefix +
              (i + 1) +
              ' 测试 ╭────╮ ' +
              (i % 3 === 1 ? '😀 😀' : 'WwwWwwW') +
              ' \x1b[32mGREEN\x1b[0m',
          ).join('\r\n');
        const wipe = '\x1b[H\x1b[2J';
        await raf();
        const ascii = 'iM <=> == ffi !...|' + '0123456789abcdef'.repeat(8);
        await frame('mono', wipe + ascii + '\r\n\x1b[32mINFO\x1b[0m build task=' + ascii);
        await frame('mixed', wipe + 'abc─x ▌世界 ' + ascii + ' e\u0301🙂𝄞\r\n' +
          '\x1b[1;31mERROR\x1b[0m normal \x1b[4munderlined\x1b[0m ' +
          '\x1b[7minverse\x1b[0m\x1b]8;;https://example.com\x07link text\x1b]8;;\x07');
        await frame('palette', w => w.setCodexContrast(true));
        await frame('contrast', wipe + '\x1b[48;2;246;246;246m\x1b[38;2;22;22;22mab A12 abcd ABC 2026\x1b[0m ' + ascii);
        await frame('palette-off', w => w.setCodexContrast(false));
        await frame('selection', w => w.term.select(2, 0, 14));
        await frame('deselect', w => w.term.clearSelection());
        await frame('fills', wipe + '\x1b[48;2;11;32;93mOne  two 🚀 三 \x1b[7m FLIP \x1b[27m normal' +
          '\x1b[48;5;155m foreground \x1b[9mstrike\x1b[29m\x1b[2m faint\x1b[0m   ' + ascii);
        const printable = Array.from({length:95},(_,i)=>String.fromCharCode(32+i)).join('');
        const initial = t.options.fontSize;
        for (let size = 10; size <= 18; size++) {
          await frame('font-' + size, w => w.setTerminalFontSize(size));
          await frame('ascii-' + size, wipe + printable.repeat(2) + '\r\n' + ascii + '中🙂');
        }
        await frame('font-reset', w => w.setTerminalFontSize(initial));
        out.runs = [a.runs,b.runs];
        await frame('seed', wipe + lines(rows - 1, 'row '));
        // Keep the reference visible while the other surface misses multiple
        // frames. The first paint after closing chat must have all the damage.
        a.amberTerminal.covered = () => true;
        const original = pixels(a);
        for (const update of ['\x1b[1;1H第一行', '\x1b[4;3H\x1b[K', '\x1b[7;5Hlast ✨']) {
          for (const w of [a,b]) await w.receive(seq(update));
          await raf();
        }
        if (pixels(a).some((v,i) => v !== original[i])) throw Error('painted behind chat');
        a.amberTerminal.covered = () => false;
        await frame('reveal', w => w.revealTerminal());
        await frame('erase', '\x1b[2;2H\x1b[K');
        await frame('clear', wipe);
        await frame('seed', lines(rows, 'after '));
        await frame('cursor', '\x1b[5;13H');
        await frame('hide', '\x1b[?25l');
        await frame('clear-end', '\x1b[J');
        await frame('split', ['\x1b[1;1Hstart line\x1b[K', '\x1b[14;4H\x1b[Kupdate', '\x1b[3;2Hnew']);
        await frame('clear', wipe);
        for (let i = 0; i < 8; i++)
          await frame('tui', ['\x1b[?2026h\x1b[H', lines(rows - 3, 'T' + i + ' '), '\x1b[J\x1b[?2026l']);
        await frame('alternate', '\x1b[?1049h' + wipe + lines(rows, 'alt '));
        await frame('alternate-clear', wipe);
        await frame('alternate-back', '\x1b[?1049l');
        await frame('seed', wipe + lines(rows, 'w '));
        for (let i = 0; i < 9; i++) await frame('scroll', '\r\nnext ' + i + ' \x1b[1m正在执行\x1b[0m');
        await frame('scroll-multi', lines(rows, 'list '));
        await frame('scrollback', (w) => w.term.scrollToLine(4));
        await frame('scrollback', (w) => w.term.scrollToLine(9));
        await frame('scrollback', (w) => w.term.scrollToLine(3));
        await frame('write-in-history', '\r\nmore text');
        await frame('back-to-live', (w) => w.term.scrollToBottom());
        await frame('cursor-on', '\x1b[?25h');
        await frame('scroll-region', '\x1b[3;12r\x1b[12;1H\nnew');
        await frame('erase-region', '\x1b[r\x1b[H\x1b[0J');
        await frame('styles', '\x1b[4;1H\x1b[3;1;4m████下划线🧭e\u0301\x1b[0m');
        await frame('erase-style', '\x1b[4;1H\x1b[2K');
        await frame('redraw', wipe + lines(rows, 'new'));
        await frame('font', (w) => w.setTerminalFontSize(13));
        await frame('redraw', wipe);

        await frame('seed2', wipe + lines(t.rows, 'ABC '));
        const old = pixels(a);
        for (const w of [a, b]) await w.receive(seq('\x1b[?2026h\x1b[H\x1b[2JHALF'));
        await raf();
        await new Promise((resolve) => setTimeout(resolve, 70));
        const next = pixels(a);
        out.half = old.reduce((n, x, i) => n + (x !== next[i]), 0);
        await frame('finish', '\x1b[?2026l');
        const completed = pixels(a);
        out.committed = completed.some((x, i) => old[i] !== x);
        for (const w of [a, b]) await w.receive(seq('\x1b[?2026h\x1b[H\x1b[2JTIMEOUT'));
        await new Promise((resolve) => setTimeout(resolve, 240));
        await raf();
        out.timeout = pixels(a).some((x, i) => x !== completed[i]);
        await frame('timeout-end', '\x1b[?2026l');
        await frame('scrollseed', wipe + lines(t.rows * 3, 'row '));
        for (const amount of [0.25, 0.86, 1.4, 2.7, 5.95, 8.55, 9.05, 11.47, 22.72, 3.4, 1.7, 0.4, 0]) {
          await frame('trackpad', (w) => w.term.scrollToLine(amount));
        }
        await frame('final', wipe);
        return out;
      });
      console.log(JSON.stringify({ readback, dpr, ...results }));
      if (results.count || results.half || !results.committed || !results.timeout ||
          !results.runs[0] || results.runs[1]) process.exitCode = 1;
      const imgs = process.env.DIFF_DIR && (await p.evaluate(() => window.shots));
      if (imgs)
        imgs.forEach((data, i) =>
          fs.writeFileSync(
            path.join(process.env.DIFF_DIR, 'delta' + dpr + '-' + i + '.png'),
            Buffer.from(data.split(',')[1], 'base64'),
          ),
        );
      await p.close();
    }
  } finally {
    await b.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
