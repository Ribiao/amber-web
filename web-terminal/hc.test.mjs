import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const asset = name => readFileSync(new URL('../tunnel/internal/desktop/ui/' + name, import.meta.url), 'utf8');
const script = asset('screen.js');
const wasm = readFileSync(new URL('../tunnel/internal/desktop/ui/ghostty-vt.wasm', import.meta.url));
test('recycled screen pages clear links and combining characters during sustained redraws', () => {
    const check = fileURLToPath(new URL('./ghostty/page-reuse.cjs', import.meta.url));
    execFileSync(process.execPath, [check], {timeout:10000, killSignal:'SIGKILL'});
});
const fetchLocalVT = async url => {
    assert.equal(url, 'https://hc.amber.invalid/ghostty-vt.wasm');
    return new Response(wasm, {headers:{'Content-Type':'application/wasm'}});
};

test('packaged Ghostty WASM loads offline and preserves split UTF-8, ANSI, and alternate screen state', async () => {
    const context = {
        self: { location: 'https://hc.amber.invalid/index.html' }, URL, Uint8Array,
        TextDecoder, TextEncoder, WebAssembly, fetch: fetchLocalVT
    };
    vm.runInNewContext(asset('ghostty-web.js'), context);
    const ghostty = context.GhosttyWeb;
    await ghostty.init();
    const vt = ghostty.getGhostty().createTerminal(40, 10);
    try {
        const bytes = new TextEncoder().encode('甲乙');
        vt.write(bytes.slice(0, 2));
        vt.write(bytes.slice(2));
        assert.equal(vt.getCursor().x, 4);
        assert.equal(vt.getLine(0)[2].codepoint, '乙'.codePointAt(0));
        vt.write('\x1b[?1049h\x1b[H\x1b[38;2;18;34;56mA');
        assert.ok(vt.isAlternateScreen());
        assert.equal(vt.getLine(0)[0].fg_r, 18);
        vt.write('\x1b[?1049l');
        assert.equal(vt.getLine(0)[0].codepoint, '甲'.codePointAt(0));
    } finally {
        vt.free();
    }
});

// Drive toolbar presses through the packaged encoder, including its actual
// WASM key names and modifier bits, rather than duplicating the key table.
const encoderContext = {
    self:{location:'https://hc.amber.invalid/index.html'}, URL, Uint8Array,
    TextDecoder, TextEncoder, WebAssembly, fetch: fetchLocalVT
};
vm.runInNewContext(asset('ghostty-web.js'), encoderContext);
const ghostty = encoderContext.GhosttyWeb;
await ghostty.init();

test('one compiled Ghostty program creates independent terminal memory and state', async () => {
    const program = await WebAssembly.compile(wasm);
    assert.deepEqual(WebAssembly.Module.imports(program),[{module:'env',name:'log',kind:'function'}]);
    for (const key of ['name','.debug_str','.debug_info','.debug_line'])
        assert.equal(WebAssembly.Module.customSections(program,key).length,0);
    const make = async () => new ghostty.Ghostty(await WebAssembly.instantiate(program,{env:{log(){}}}));
    const left = await make(), right = await make();
    assert.notEqual(left.memory.buffer,right.memory.buffer);
    const a = left.createTerminal(40,10), b = right.createTerminal(32,8);
    try {
        a.write('first\x1b[?1049h');
        b.write('second');
        assert.ok(a.isAlternateScreen());
        assert.ok(!b.isAlternateScreen());
        assert.equal(b.getLine(0)[0].codepoint, 's'.charCodeAt(0));
        a.write('\x1b[?1049l');
        assert.equal(a.getLine(0)[0].codepoint, 'f'.charCodeAt(0));
    } finally { a.free(); b.free(); }
});

async function boot(init = async () => {}, scale = 1, hash = "", animated = false) {
    const msgs = [], elements = {}, handlers = {};
    const document = {
        addEventListener(type, fn) { handlers[type] = fn; },
        createElement: () => ({dataset:{}, setPointerCapture() {}}),
        getElementById: id => elements[id] ??= {
            id, replaceChildren(...nodes) {
                this.children = nodes;
                nodes.forEach((node, i) => { node.getBoundingClientRect = () => ({
                    left:i*40, right:i*40+38, top:30, bottom:70
                }); });
            }, setAttribute(k,v){this[k]=v;}, style: {setProperty(k,v){this[k]=v;}, removeProperty(k){delete this[k];}}, hidden:true, dataset:{key:id}, setPointerCapture() {},
            getBoundingClientRect(){
                if (id === 'dock') return {bottom:Math.min(parseFloat(this.style['--anchor']),elements.term.clientHeight-4),height:46};
                return {left:0,top:0,width:320,right:320,bottom:150};
            }, focus() {}, blur() {}, clientWidth: 320, clientHeight: 480,
            removeAttribute() {}, addEventListener(type, fn) { handlers[type] = fn; }
        },
        querySelector: id => document.getElementById(id),
        querySelectorAll: () => Array.from(asset('surface.html').matchAll(/data-key="(\w+)"/g), m => m[1]).map(id => document.getElementById(id))
    };
    let terminal;
    class Terminal {
        constructor(options) {
            terminal = this;
            this.inputHandler = new ghostty.InputHandler(ghostty.getGhostty(),
                {addEventListener(){}, removeEventListener(){}}, () => {});
            this.options = options;
            this.buffer = {active:{type:'normal'}};
            this.offset = 0;
            this.history = 200;
            this.textarea = {
                setSelectionRange() {}, setAttribute(k,v) {this[k] = v;},
                addEventListener(k,fn) {this[k + 'Hook'] = fn;},
                blur() {document.activeElement = null; terminal.focused = false; this.blurHook?.();},
                focus() {document.activeElement = this; terminal.focused = true;}
            };
            this.renderer = {devicePixelRatio:scale, resize(){this.rebuilt=true;}, getMetrics: () => ({height: 16})};
        }
        resize(cols, rows) { this.cols = cols; this.rows = rows; }
        open() {
            if (!animated) return;
            this.passes = 0;
            this.shifts = [];
            this.drawn = [];
            this.scrollbarOpacity = 0;
            this.showScrollbar = () => { this.scrollbarOpacity = 1; };
            this.full = 0;
            this.renderer.render = () => this.full++;
            this.renderer.metrics = {width:8, height:14, baseline:10};
            this.wasmTerm = {getLine: i => 'live:' + i};
            this.getScrollbackLine = i => 'history:' + i;
            this.hasSelection = () => !!this.selected;
            this.onSelectionChange = fn => { this.selectionChange = fn; };
            const ctx = {
                save() {}, restore() {}, resetTransform() {}, scale() {}, beginPath() {}, rect() {}, clip() {},
                measureText: () => ({actualBoundingBoxAscent:12, actualBoundingBoxDescent:4}),
                drawImage: (_, x, y) => { this.shifts.push(y); }
            };
            const canvas = {width:320*scale, height:480*scale, getContext:()=>ctx, addEventListener() {}};
            this.renderer.getCanvas = () => canvas;
            this.renderer.getMetrics = () => ({width:8, height:16});
            this.renderer.renderLine = (row, y) => this.drawn.push([row, y]);
            this.renderer.renderScrollbar = () => {};
            this.startRenderLoop = () => {
                this.passes++;
                this.animationFrameId = raf(this.startRenderLoop);
            };
            this.startRenderLoop();
        }
        loadAddon() {}
        onData(callback) { this.input = callback; }
        paste(text) { this.input(text); }
        getViewportY() { return this.offset; }
        getScrollbackLength() { return this.history; }
        hasBracketedPaste() { return !!this.bracketed; }
        hasMouseTracking() { return !!this.tracking; }
        attachCustomWheelEventHandler(fn) {this.wheel = fn;}
        getMode(n) { return n === 25 ? !this.hiddenCursor : n === 1006 ? this.sgr : this.modes?.includes(n); }
        onScroll(fn) { this.scrolled = fn; }
        scrollLines(lines) {
            this.lines = lines;
            this.offset = Math.min(this.history,Math.max(0,this.offset - lines));
            this.scrolled();
        }
        scrollToLine(offset) { this.offset = Math.min(offset, this.history); this.scrolled(); }
        scrollToBottom() { this.offset = 0; this.scrolled(); }
        write(bytes, done) {
            this.bytes = bytes;
            this.done = done;
            this.history += bytes.filter(b => b === 10).length;
            if (this.offset) this.scrollToBottom();
        }
        dispose() { this.disposed = true; this.inputHandler.dispose(); }
    }
    class FitAddon {
        proposeDimensions() { return {cols: 40, rows: terminal.testRows ?? (terminal.options.fontSize === 14 ? 28 : 30)}; }
    }
    const window = {
        location: {hash},
        amberTerminal: {postMessage: m => msgs.push(JSON.parse(m))},
        GhosttyWeb: {init, Terminal, FitAddon, KeyEncoderOption: ghostty.KeyEncoderOption},
        addEventListener(type, fn) {handlers[type] = fn;}
    };
    const frames = new Map();
    let sequence = 0;
    const raf = fn => { frames.set(++sequence, fn); return sequence; };
    function step(ms) {
        for (const [id, fn] of [...frames]) if (frames.delete(id)) fn(ms);
    }
    const idleTimers = new Map();
    function schedule(fn, delay) {
        if (delay === 330) {handlers.hold = fn;return Symbol()}
        if (delay < 3000) return setTimeout(fn, delay);
        const timer = Symbol();
        idleTimers.set(timer, fn);
        return timer;
    }
    function cancel(timer) {
        if (typeof timer === 'symbol') idleTimers.delete(timer);
        else clearTimeout(timer);
    }
    const context = vm.createContext({
        window, document, TextDecoder, performance:{now:()=>0},
        requestAnimationFrame:raf, cancelAnimationFrame:id=>frames.delete(id),
        ResizeObserver: class {constructor(fn) {handlers.layout = fn;} observe() {} disconnect() {}}, atob, clearTimeout:cancel, setTimeout:schedule
    });
    const starting = vm.runInContext(script, context);
    assert.equal(msgs.length, 0);
    await starting;
    if (terminal) assert.deepEqual(msgs.shift(), {op:'size', cols:40, rows:30});
    return {window, terminal, msgs, handlers, elements, step, frames, idleTimers, installFrameCache: context.installFrameCache,
        installCodexContrast: context.installCodexContrast};
}

test('CJK measurement fits both glyph bounds, with exact native pixels when possible', async () => {
    const {terminal:t, step, frames} = await boot(undefined, 2.625, '', true);
    assert.deepEqual(t.renderer.metrics, {width:8, height:16, baseline:12});
    assert.equal(t.renderer.devicePixelRatio, 2.625);
    step(16);
    assert.equal(t.full, 1);
    assert.equal(frames.size, 0);
});

test('scrollbar uses the gutter and cursor visibility changes repaint once', async () => {
    const {window, terminal:t, step, elements} = await boot(undefined, 2, '', true);
    step(16);
    t.scrollLines(-10);
    step(32);
    assert.equal(elements.term.style['--thumb-pos'], '95%');
    assert.ok(elements.term.style['--thumb-size']);
    t.scrollToBottom();
    step(48);
    assert.equal(elements.term.style['--thumb-size'], undefined);
    const before = t.full;
    t.hiddenCursor = true;
    window.receive('G1s/MjVs');
    step(64);
    assert.equal(t.full, before + 1);
    window.receive('QQ==');
    step(80);
    assert.equal(t.full, before + 1);
});

test('idle terminal sleeps, coalesces work and cancels pending frames on release', async () => {
    const {window, terminal, frames, step, handlers} = await boot(undefined, 2, '', true);
    step(16);
    const passes = terminal.passes;
    assert.equal(frames.size, 0);
    window.receive('QQ==');
    window.receive('QQ==');
    terminal.selectionChange();
    handlers.visibilitychange();
    assert.equal(frames.size, 1);
    step(32);
    assert.equal(terminal.passes, passes + 1);
    assert.equal(frames.size, 0);
    terminal.scrollLines(-4);
    assert.equal(frames.size, 1);
    handlers.pagehide();
    assert.equal(frames.size, 0);
});

test('scrolling moves only an unchanged grid and paints only exposed rows', async () => {
    const {window, terminal:t, step, frames} = await boot(undefined, 2, '', true);
    step(16);
    t.scrollLines(-10);
    step(32);
    const passes = t.passes;
    t.scrollLines(-1);
    t.scrollLines(-1);
    step(48);
    assert.deepEqual(t.shifts, [64]);
    assert.deepEqual(t.drawn, [['history:188',0],['history:189',1]]);
    t.scrollLines(1);
    step(64);
    assert.deepEqual(t.shifts, [64,-32]);
    assert.deepEqual(t.drawn.at(-1), ['live:18',29]);
    assert.equal(t.passes, passes);
    t.selected = true;
    t.scrollLines(1);
    step(80);
    t.selected = false;
    t.scrollLines(1);
    window.receive('QQ==');
    step(96);
    t.scrollToBottom();
    step(112);
    assert.deepEqual(t.shifts, [64,-32]);
    assert.equal(t.passes, passes + 3);
    assert.equal(frames.size, 0);
});

test('a failed canvas copy disables reuse and keeps the normal renderer responsive', async () => {
    const {terminal:t, step, frames} = await boot(undefined, 2, '', true);
    t.scrollLines(-4);
    step(16);
    const passes = t.passes;
    const ctx = t.renderer.getCanvas().getContext('2d');
    let copies = 0, restores = 0;
    ctx.drawImage = () => { copies++; throw Error('copy unavailable'); };
    ctx.restore = () => restores++;
    t.scrollLines(-1);
    step(32);
    t.scrollLines(-1);
    step(48);
    assert.deepEqual([copies, restores], [1, 1]);
    assert.equal(t.passes, passes + 2);
    assert.equal(frames.size, 0);
});

test('terminal font size is restored before attach and resizes the existing grid', async () => {
    const {window, terminal, msgs, handlers} = await boot();
    assert.equal(terminal.options.fontSize, 10);
    window.enableInput();
    window.setTerminalFontSize(14);
    window.setTerminalFontSize(14);
    for (const invalid of [9, 19, 13.5, null]) window.setTerminalFontSize(invalid);
    assert.equal(terminal.options.fontSize, 14);
    assert.equal(terminal.options.disableStdin, false);
    assert.deepEqual(msgs, [{op:'size', cols:40, rows:28}]);
    handlers.pagehide();
    window.setTerminalFontSize(13);
    assert.equal(msgs.length, 1);
    assert.equal((await boot(undefined, 2, '#12')).terminal.options.fontSize, 12);
    assert.equal((await boot(undefined, 2, '#99')).terminal.options.fontSize, 10);
    const saved = await boot(undefined, 2, '#13');
    assert.equal(saved.terminal.options.fontSize, 13);
    saved.window.setTerminalFontSize(10);
    assert.equal(saved.terminal.options.fontSize, 10);
});

test('failed WASM startup reports the error without opening an HC stream', async () => {
    const {msgs, terminal} = await boot(async () => { throw Error('no WASM'); });
    assert.equal(terminal, undefined);
    assert.deepEqual(msgs, [{op:'error'}]);
});

test('credit follows write completion and uses byte counts, never stale callbacks', async () => {
    const {window, terminal, msgs, handlers} = await boot();
    window.receive(Buffer.from('中文').toString('base64'));
    assert.equal(msgs.length, 0);
    assert.equal(Buffer.from(terminal.bytes).toString(), '中文');
    terminal.done();
    window.receive('QQ==');
    handlers.pagehide();
    terminal.done();
    assert.ok(terminal.disposed);
    assert.deepEqual(msgs, [{op:'credit', count:6}]);
});

test('rapid hardware input, composition commit and backspace stay ordered', async () => {
    const {window, terminal, handlers, msgs, elements} = await boot();
    terminal.input('ignored before attach');
    window.enableInput();
    const ev = {stopPropagation() {}, preventDefault() {}, target: {}};
    for (const key of 'hello') handlers.keydown({...ev, key});
    elements.direct.onclick();
    handlers.keydown({...ev, keyCode:229});
    handlers.compositionstart(ev);
    handlers.input({...ev, isComposing:true, data:'zhong'});
    handlers.compositionend({...ev, data:'中文'});
    handlers.keydown({...ev, key:'Backspace'});
    handlers.beforeinput({...ev, target:terminal.textarea, cancelable:true, inputType:'deleteContentBackward'});
    handlers.input({...ev, inputType:'deleteContentBackward'});
    pointerTap(elements.back);
    assert.equal(msgs.map(m => m.text).join(''), 'hello中文'+'\x7f'.repeat(4));
    pointerTap(elements.enter);
    assert.equal(msgs.at(-1).text, '\r');
    window.closeTerminalEditor();
    assert.equal(terminal.textarea.readOnly, true);
});

function touch(y, timeStamp=0) {
    return {touches:[{clientY:y,clientX:40}], timeStamp, preventDefault(){}, stopPropagation(){this.stopped=true;}};
}

test('holding the terminal never selects or taps after interrupting a fling or dismissing modifiers', async () => {
    const {window, terminal:t, elements:e, handlers:h, msgs} = await boot();
    window.enableInput();
    window.amberTerminal.copyAt=()=>assert.fail('hold opened selection');
    window.amberTerminal.tap=()=>assert.fail('hold triggered keyboard or paste');
    t.renderer.getCanvas=()=>({getBoundingClientRect:()=>({left:10,top:8,width:280,height:450})});
    const end=ms=>h.touchend({...touch(100,ms),changedTouches:touch(100).touches});
    h.touchstart(touch(50));
    h.touchmove(touch(100,25));
    end(40);
    h.touchstart(touch(100));
    end(600);
    e.ctrl.onclick();
    h.touchstart(touch(100));
    h.touchmove(touch(110,30));
    end(600);
    h.touchstart(touch(100));
    h.touchmove(touch(126,35));
    end(600);
    h.touchstart(touch(100));
    h.touchcancel();
    end(600);
    assert.deepEqual(msgs.map(m=>m.op),['keyPanel','keyPanel']);
    h.pagehide();
});

test('slow drag accumulates pixels, fling stops at latest, no keystrokes', async () => {
    const {window, terminal, handlers, msgs, elements, step} = await boot();
    window.enableInput();
    handlers.touchstart(touch(100));
    for (let i=1;i<=8;i++) handlers.touchmove(touch(100+8*i,10*i));
    const end = touch(164,85);
    handlers.touchend(end);
    assert.equal(terminal.offset, 5);
    assert.equal(end.stopped, true);
    step(30);
    assert.ok(terminal.offset > 5);
    assert.equal(elements.latest.hidden, false);
    assert.match(elements.latest.textContent, /回到底部/);
    elements.latest.onclick();
    step(65);
    assert.equal(terminal.offset, 0);
    assert.equal(elements.latest.hidden, true);
    assert.deepEqual(msgs, []);
});

test('alternate screen needs explicit SGR mouse tracking', async () => {
    const {window, terminal, handlers, msgs, elements} = await boot();
    window.enableInput();
    terminal.buffer.active.type='alternate';
    handlers.touchstart(touch(100));
    handlers.touchmove(touch(116,20));
    assert.equal(elements.hint.hidden, false);
    terminal.tracking=true;
    handlers.touchmove(touch(132,40));
    assert.deepEqual(msgs, []);
    terminal.sgr=true;
    handlers.touchmove(touch(148,60));
    assert.deepEqual(msgs, [{op:'input',text:'\x1b[<64;6;10M'}]);
    handlers.pagehide();
});

test('new output preserves history position and reports bracketed paste changes', async () => {
    const {window, terminal, msgs} = await boot();
    terminal.scrollLines(-10);
    window.receive('QQ==');
    const first = terminal.done;
    assert.equal(terminal.offset, 10);
    window.receive(Uint8Array.of(10, 10));
    assert.equal(terminal.offset, 12);
    terminal.scrollLines(4);
    terminal.bracketed = true;
    first();
    terminal.done();
    assert.equal(terminal.offset, 8);
    assert.deepEqual(msgs,[{op:'pasteMode',enabled:true},{op:'credit',count:1},{op:'credit',count:2}]);
    terminal.buffer.active.type = 'alternate';
    window.receive('QQ==');
    assert.equal(terminal.offset, 0);
});

test('pasting across a Unicode boundary keeps both halves of a character together', async () => {
    const {window, terminal, msgs} = await boot();
    window.enableInput();
    const text = 'x'.repeat(15999) + '📱';
    terminal.input(text);
    assert.equal(msgs.map(m => Buffer.from(m.text).toString()).join(''), text);
});

test('binary bridge passes arbitrary bytes to Ghostty and credits only once consumed', async () => {
    const {window, terminal, msgs} = await boot();
    const bytes = Uint8Array.of(0, 0xff, 27, 91, 109, 0xe7);
    window.amberTerminal.onmessage({data:bytes.buffer});
    assert.deepEqual(Array.from(terminal.bytes), Array.from(bytes));
    assert.equal(msgs.length, 0);
    terminal.done();
    assert.deepEqual(msgs, [{op:'credit', count:bytes.length}]);
});


test('fractional density uses an integral backing store without changing HC dimensions', async () => {
    const {terminal} = await boot(undefined, 2.625);
    assert.equal(terminal.renderer.devicePixelRatio, 2);
    assert.equal(terminal.renderer.rebuilt, true);
    assert.equal(terminal.cols, 40);
    assert.equal(terminal.rows, 30);
    assert.equal((await boot(undefined, 2)).terminal.renderer.rebuilt, undefined);
});

test('shortcut layer changes locally, arrows fire once per tap and Shift Tab is CSI Z', async () => {
    const {window, elements, msgs, terminal, handlers} = await boot();
    window.enableInput();
    elements.layer.onclick();
    assert.equal(elements.edit.hidden, false);
    assert.deepEqual(msgs.splice(0), [{op:'keyPanel',open:true}]);
    for (const key of ['reverse','home','end','word','line','clear','del','eof']) pointerTap(elements[key]);
    elements.layer.onclick();
    elements.up.onpointerdown({preventDefault(){}, isPrimary:true, button:0});
    elements.up.onpointercancel();
    elements.up.onclick({detail:1});
    pointerTap(elements.up);
    assert.equal(msgs.filter(m => m.op === 'input').map(m => m.text).join(''), '\x1b[Z\x01\x05\x17\x15\x0c\x1b[3~\x04\x1b[A');
    handlers.touchstart(touch(100));
    handlers.touchmove(touch(150, 35));
    handlers.touchend(touch(150, 500));
    assert.ok(!terminal.focused);
});

test('taps, long presses, cancelled drags and clicks cannot focus the terminal editor', async () => {
    const {window, terminal, handlers, msgs, elements} = await boot();
    elements.direct.onclick();
    window.enableInput();
    for (const ms of [35, 390, 650]) {
        handlers.touchstart(touch(100));
        const end = touch(100, ms);
        handlers.touchend(end);
        assert.equal(end.stopped, true);
    }
    terminal.scrollLines(-10);
    handlers.touchstart(touch(90));
    handlers.touchcancel();
    const end = touch(105, 40);
    handlers.touchend(end);
    assert.equal(end.stopped, true);
    const mouse = touch(90);
    handlers.mousedown(mouse);
    assert.equal(mouse.stopped, true);
    assert.equal(terminal.offset, 10);
    assert.equal(terminal.textarea.inputmode, 'none');
    assert.ok(!terminal.focused);
    assert.deepEqual(msgs, []);
});

test('explicit editor opens once, hides on dismissal or background, and shortcut keys do not reopen it', async () => {
    const {window, terminal, handlers, msgs, elements} = await boot();
    window.enableInput();
    for (const close of [window.closeTerminalEditor, handlers.blur]) {
        elements.layer.onclick();
        elements.direct.onclick();
        assert.equal(elements.edit.hidden, true);
        assert.equal(terminal.textarea.inputmode, 'text');
        assert.ok(terminal.focused && !terminal.textarea.readOnly);
        assert.deepEqual(msgs.splice(0), [{op:'keyPanel',open:true},{op:'keyboard'}]);
        close();
        window.dismissKeyPanel();
        assert.deepEqual(msgs.splice(0), [{op:'keyPanel',open:false}]);
        pointerTap(elements.enter);
        assert.deepEqual(msgs.splice(0), [{op:'input', text:'\r'}]);
        assert.ok(!terminal.focused && terminal.textarea.readOnly);
    }
    handlers.pagehide();
    elements.direct.onclick();
    assert.deepEqual(msgs, []);
});

test('IME height changes preserve the top history row while live output follows the cursor', async () => {
    const {terminal:t, handlers} = await boot();
    const original = t.resize.bind(t);
    t.resize = (cols, rows) => {
        t.history += t.rows - rows;
        original(cols, rows);
    };
    const layout = async rows => {
        t.testRows = rows;
        handlers.layout();
        await new Promise(resolve => setTimeout(resolve, 110));
    };
    t.scrollLines(-19);
    const anchor = t.history - t.offset;
    await layout(14);
    assert.equal(t.history - t.offset, anchor);
    await layout(30);
    assert.equal(t.history - t.offset, anchor);
    t.scrollToBottom();
    await layout(14);
    assert.equal(t.offset, 0);
});

// Use a mutable pool like the pinned Ghostty renderer. A saved reference to
// these cell objects would silently miss changes on the very next paint.
async function paintFixture(rows = 6) {
    const {installFrameCache} = await boot();
    const cells = Array.from({length:2*rows}, (_, i) => ({
        codepoint: 65+i, fg_r:230, fg_g:230, fg_b:230, bg_r:0, bg_g:0, bg_b:0,
        width:1, flags:0, hyperlink_id:0, grapheme_len:0
    }));
    const grid = {
        decodes:0, full:true, update() {}, needsFullRedraw() {return this.full;},
        getViewport() {this.decodes++; return cells;},
        getLine(y) {return this.getViewport().slice(2*y,2*y+2);}
    };
    const term = {
        cols:2, rows, history:5, wasmTerm:grid, buffer:{active:{type:'normal'}},
        getScrollbackLength() {return this.history;}
    };
    const lines=[], copies=[];
    const renderer = {
        devicePixelRatio:2, getMetrics:()=>({width:6,height:12}),
        getCanvas:()=>({width:24,height:24*rows}), resize(){},
        ctx:{save(){},restore(){},resetTransform(){},drawImage(_,x,y){copies.push(y);}},
        renderLine(row,y) {lines.push(y);}, renderCursor(){},
        render(view) {
            for (let i=0;i<term.rows;i++) this.renderLine(view.getLine(i),i,term.cols);
            if (this.cursor != null) this.renderCursor(0,this.cursor);
        }
    };
    const reset = installFrameCache(term, renderer, true);
    function paint(force=false) {
        renderer.render(grid,force,0);
        return lines.splice(0);
    }
    return {term, grid, renderer, copies, cells, paint, reset};
}

test('live frame reads the grid once and invalidates on force, resize and scrolling', async () => {
    const {grid,renderer,paint,reset} = await paintFixture();
    assert.deepEqual(paint(), [0,1,2,3,4,5]);
    assert.equal(grid.decodes,1);
    assert.deepEqual(paint(), []);
    assert.equal(grid.decodes,2);
    assert.equal(renderer.currentBuffer,grid);
    grid.getLine(0);
    assert.equal(grid.decodes,3);
    assert.equal(paint(true).length,6);
    renderer.resize();
    assert.equal(paint().length,6);
    reset();
    assert.equal(paint().length,6);
    grid.full=false;
    assert.equal(paint().length,6);
});

test('changes in place, colors, glyph width, links and styles cannot reuse stale pixels', async () => {
    const {paint,cells,renderer} = await paintFixture();
    paint();
    for (const field of ['codepoint','fg_g','bg_r','width','hyperlink_id','flags']) {
        cells[4][field]++;
        assert.deepEqual(paint(),[2,3]);
        assert.deepEqual(paint(),[]);
    }
    cells[4].grapheme_len=2;
    paint();
    assert.deepEqual(paint(),[2,3]);
    cells[4].grapheme_len=0;
    assert.deepEqual(paint(),[2,3]);
    renderer.cursor=1;
    paint();
    renderer.cursor=4;
    assert.deepEqual(paint(),[1,2]);
    renderer.cursor=null;
    assert.deepEqual(paint(),[4,5]);
    renderer.currentSelectionCoords={};
    assert.equal(paint().length,6);
    renderer.currentSelectionCoords=null;
    assert.equal(paint().length,6);
    renderer.hoveredLinkRange={};
    assert.equal(paint().length,6);
});

test('scrollback growth shifts whole pixels and still verifies the overlapping cells', async () => {
    const {paint,term,copies,cells} = await paintFixture();
    paint();
    cells.copyWithin(0,2);
    cells[2].codepoint=111;
    term.history++;
    assert.deepEqual(paint(),[1,2,5]);
    assert.deepEqual(copies,[-24]);
    term.buffer.active.type='alternate';
    term.history++;
    paint();
    assert.equal(copies.length,1);
});

test('sparse damage repaints normally, dense TUI updates can reuse unchanged rows', async () => {
    const {grid, paint, cells} = await paintFixture(12);
    grid.full=false;
    grid.isRowDirty = y => y < 7;
    assert.equal(paint().length,12);
    assert.equal(paint().length,12);
    grid.isRowDirty = y => y < 8;
    assert.equal(paint().length,12);
    assert.equal(paint().length,0);
    cells[6].fg_b++;
    assert.deepEqual(paint(),[3,4]);
    grid.isRowDirty = () => false;
    assert.equal(paint().length,12);
});

test('Ctrl shortcut dismisses after one chord, persistent panel composes real Ghostty keys', async () => {
    const {window, elements:e, msgs, handlers, terminal} = await boot();
    window.enableInput();
    const tap = (...ids) => ids.forEach(id => e[id].onclick({detail:0}));
    const bytes = () => msgs.splice(0).filter(m => m.op === 'input').map(m => m.text);
    tap('ctrl', 'KeyR');
    assert.ok(e.edit.hidden);
    assert.deepEqual(bytes(), ['\x12']);
    tap('layer','alt','KeyB','KeyB','ctrl','shift','left','shift','tab','ctrl','Space');
    assert.equal(e.edit.hidden,false);
    assert.deepEqual(bytes(), ['\x1bb','b','\x1b[1;6D','\x1b[Z','\x00']);
    tap('ctrl','alt','KeyV','shift','KeyZ','numbers','shift','Digit5','Slash','functions','F1','F5','F12','PgUp','Home','End','Delete','Ins');
    assert.deepEqual(bytes(), ['\x1b\x16','Z','%','/','\x1bOP','\x1b[15~','\x1b[24~','\x1b[5~','\x1b[H','\x1b[F','\x1b[3~','\x1b[2~']);
    terminal.modes=[1];
    tap('up','shift','enter','alt','enter');
    assert.deepEqual(bytes(), ['\x1bOA','\x1b[27;2;13~','\x1b\r']);
    tap('ctrl');
    assert.ok(window.dismissKeyPanel());
    assert.ok(!window.dismissKeyPanel());
    tap('layer','KeyZ');
    assert.deepEqual(bytes(), ['z']);
    tap('alt','ctrl');
    handlers.blur();
    assert.ok(e.edit.hidden);
    tap('layer','KeyB');
    assert.deepEqual(bytes(), ['b']);
    assert.ok(!terminal.focused);
    handlers.pagehide();
});

test('every visible key maps to a non-empty Ghostty sequence', async () => {
    const {window,elements,msgs,handlers} = await boot();
    window.enableInput();
    elements.layer.onclick();
    const names = Array.from(asset('surface.html').matchAll(/data-key="(\w+)"/g), m => m[1]);
    assert.ok(names.length > 65);
    for (const name of names) {
        msgs.length = 0;
        elements[name].onclick({detail:0});
        assert.ok(msgs.length === 1 && msgs[0].op === 'input' && msgs[0].text.length, name);
    }
    handlers.pagehide();
});

test('modified repeat keeps its chord and stops on cancel, next key is plain', async () => {
    const {window, elements:e, msgs, handlers} = await boot();
    window.enableInput();
    e.ctrl.onclick();
    e.left.onpointerdown({preventDefault(){}, isPrimary:true, button:0, pointerId:4});
    await new Promise(resolve => setTimeout(resolve, 555));
    e.left.onpointercancel();
    e.left.onclick({detail:1});
    const presses = msgs.splice(0).filter(m => m.op === 'input');
    assert.ok(presses.length >= 2 && presses.every(m => m.text === '\x1b[1;5D'));
    e.left.onclick({detail:0});
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(msgs, [{op:'input',text:'\x1b[D'}]);
    handlers.pagehide();
});

test('mouse needs local opt-in and live SGR tracking, never clicks on scroll or cancellation', async () => {
    const {window, terminal:t, elements:e, handlers:h, msgs} = await boot();
    window.enableInput();
    const input = () => msgs.splice(0).filter(m => m.op === 'input').map(m => m.text);
    const end = (ms=60) => h.touchend({...touch(100,ms),changedTouches:touch(100).touches});
    const tap = () => {h.touchstart(touch(100)); end();};
    t.renderer.getCanvas = () => ({getBoundingClientRect:()=>({left:10,top:8,width:280,height:450})});
    assert.equal(e.dock.dataset.parked,'true');
    e.mouse.onclick();
    assert.notEqual(e.mouse['aria-pressed'],'true');
    assert.ok(!t.focused);
    tap();
    t.tracking=t.sgr=true;
    t.modes=[1002];
    tap();
    assert.deepEqual(input(),[]);
    e.mouse.onclick();
    assert.equal(e.mouse['aria-pressed'],'true');
    e.mouse.onclick();
    tap();
    assert.deepEqual(input(),[]);
    e.mouse.onclick();
    tap();
    assert.deepEqual(input(),['\x1b[<0;5;7M\x1b[<0;5;7m']);
    h.touchstart(touch(100)); end(650);
    h.touchstart(touch(100)); h.touchmove(touch(108,25)); end();
    h.touchstart(touch(100)); h.touchcancel(); end();
    h.touchstart(touch(100)); h.touchstart({...touch(100),touches:[{},{}]}); end();
    h.touchstart(touch(100)); t.sgr=false; end(); t.sgr=true; tap();
    assert.deepEqual(input(),[]);
    assert.equal(e.mouse['aria-pressed'],'false');
    e.layer.onclick(); e.mouse.onclick(); t.offset=6; t.scrolled(); tap();
    assert.equal(e.mouseButtons.dataset.paused,'true');
    assert.deepEqual(input(),[]);
    t.offset=0; t.scrolled(); tap();
    assert.equal(e.mouseButtons.dataset.paused,'false');
    assert.deepEqual(input(),['\x1b[<0;5;7M\x1b[<0;5;7m']);
    h.blur(); tap();
    assert.deepEqual(input(),[]);
    assert.ok(!t.focused);
    h.pagehide();
});

test('touch mouse has one-shot right click, keeps history local, and never crosses a mode transition', async () => {
    const {window,terminal:t,elements:e,handlers:h,msgs,idleTimers}=await boot();
    t.renderer.getCanvas=()=>({getBoundingClientRect:()=>({left:10,top:8,width:280,height:450})});
    window.enableInput();
    t.tracking=t.sgr=true;
    t.modes=[1003];
    const actions=[];
    window.amberTerminal.tap=()=>actions.push('tap');
    window.amberTerminal.activateAt=()=>{actions.push('local');return true};
    const input=()=>msgs.splice(0).filter(m=>m.op==='input').map(m=>m.text);
    const down=()=>h.touchstart(touch(100));
    const up=()=>h.touchend({...touch(100,60),changedTouches:touch(100).touches});
    const tap=()=>{down();up()};
    const enter=()=>{pointerTap(e.grip);pointerTap(e.mouse)};
    const right=()=>pointerTap(e.mouseRight);
    const leftReport='\x1b[<0;5;7M\x1b[<0;5;7m';
    enter();
    assert.equal(e.mouseButtons.hidden,false);
    assert.equal(e.mouseLeft['aria-pressed'],'true');
    assert.equal(idleTimers.size,0);
    right();
    assert.equal(e.mouseRight['aria-pressed'],'true');
    tap();
    assert.deepEqual(input(),['\x1b[<2;5;7M\x1b[<2;5;7m']);
    assert.equal(e.mouseLeft['aria-pressed'],'true');
    assert.deepEqual(actions,[]);
    tap();
    assert.deepEqual(actions.splice(0),['local']);
    delete window.amberTerminal.activateAt;
    right(); right(); tap();
    right(); pointerTap(e.mouseLeft); tap();
    right(); down(); h.touchcancel(); up(); tap();
    assert.deepEqual(input(),[leftReport,leftReport,leftReport]);
    right(); down(); t.scrollToLine(5); up(); tap();
    window.receive('QQ==');
    assert.equal(e.mouseButtons.dataset.paused,'true');
    assert.deepEqual(input(),[]);
    assert.deepEqual(actions,[]);
    t.scrollToBottom(); tap();
    assert.deepEqual(input(),[leftReport]);
    // Even a rapid switch back to the same coordinates cannot commit.
    right(); down(); pointerTap(e.grip); enter(); up();
    right(); down(); t.buffer.active.type='alternate'; window.receive('QQ=='); up();
    assert.equal(e.mouseButtons.hidden,true);
    enter(); right(); down(); window.suspendTerminal(); up();
    assert.equal(e.mouseButtons.hidden,true);
    assert.deepEqual(input(),[]);
    assert.deepEqual(actions,[]);
    enter();
    assert.equal(window.dismissKeyPanel(),true);
    assert.equal(window.dismissKeyPanel(),false);
    tap();
    assert.deepEqual(actions,['tap']);
    t.modes=[1000,1016]; enter();
    assert.equal(e.mouseButtons.hidden,true);
    assert.deepEqual(input(),[]);
    h.pagehide();
});

test('primary keyboard toggles without a panel, and a second visit accepts committed text', async () => {
    const html = asset('surface.html');
    assert.ok(html.indexOf('id="direct"') > html.indexOf('<nav'));
    const {window, terminal, handlers, msgs, elements} = await boot();
    elements.direct.onclick();
    assert.deepEqual(msgs, []);
    window.enableInput();
    const key = elements.direct;
    key.onclick();
    assert.equal(key['aria-pressed'], 'true');
    assert.equal(terminal.textarea.autocorrect, 'off');
    assert.equal(terminal.textarea.autocapitalize, 'none');
    assert.deepEqual(msgs.splice(0), [{op:'keyboard'}]);
    const event = {target:terminal.textarea, stopPropagation(){}, preventDefault(){}, cancelable:true};
    handlers.input({...event,inputType:'insertText',data:'a'});
    handlers.input({...event,inputType:'insertReplacementText',data:'中文'});
    handlers.beforeinput({...event,inputType:'deleteContentBackward'});
    handlers.input({...event,inputType:'insertLineBreak'});
    assert.equal(msgs.splice(0).map(m => m.text).join(''),'a中文\x7f\r');
    key.onclick();
    assert.deepEqual(msgs.splice(0), [{op:'hideKeyboard'}]);
    assert.equal(key['aria-pressed'], 'false');
    assert.ok(terminal.textarea.readOnly);
    key.onclick();
    handlers.input({...event,inputType:'insertText',data:'b'});
    assert.deepEqual(msgs.splice(0), [{op:'keyboard'},{op:'input',text:'b'}]);
    handlers.blur();
    assert.equal(key['aria-pressed'],'false');
    handlers.pagehide();
});

test('suspending during IME composition cancels the candidate, and accepts value-only commits after reopening', async () => {
    const {window, terminal, handlers, msgs, elements} = await boot();
    window.enableInput();
    const editor = terminal.textarea;
    const ev = {target:editor, stopPropagation(){}, preventDefault(){}};
    elements.direct.onclick();
    handlers.compositionstart(ev);
    handlers.input({...ev,inputType:'insertCompositionText',isComposing:true,data:'stale'});
    handlers.blur();
    handlers.input({...ev,inputType:'insertText',data:'stale'});
    handlers.compositionend({...ev,data:'stale'});
    elements.direct.onclick();
    editor.value = '\u200b测试';
    handlers.input({...ev,inputType:'insertReplacementText',data:null});
    assert.equal(editor.value,'\u200b');
    handlers.compositionstart(ev);
    handlers.blur();
    elements.direct.onclick();
    handlers.input({...ev,inputType:'insertText',data:'x'});
    assert.deepEqual(msgs.filter(m => m.op === 'input').map(m => m.text), ['测试','x']);
    handlers.pagehide();
});

function point(x=110, y=100) {
    return {clientX:x,clientY:y,button:0,isPrimary:true,pointerId:15,preventDefault(){}};
}
function pointerTap(key) {
    key.onpointerdown(point());
    key.onpointerup(point());
    key.onclick({detail:1, pointerType:'touch'});
}

test('Shift tap modifies one arrow, combines with Ctrl, and cancels cleanly', async () => {
    const {window,elements:e,msgs,handlers:h,terminal:t}=await boot();
    window.enableInput();
    pointerTap(e.grip);
    const bytes=()=>msgs.splice(0).filter(m=>m.op==='input').map(m=>m.text);
    for(const [key,suffix] of Object.entries({left:'D',up:'A',down:'B',right:'C'})){
        pointerTap(e.shift);
        assert.equal(e.shift['aria-pressed'],'true');
        assert.equal(e.edit.hidden,false);
        pointerTap(e[key]);
        assert.equal(e.shift['aria-pressed'],'false');
        assert.equal(e.edit.hidden,true);
        pointerTap(e[key]);
        assert.deepEqual(bytes(),['\x1b[1;2'+suffix,'\x1b['+suffix]);
    }
    pointerTap(e.shift);pointerTap(e.shift);
    assert.ok(e.edit.hidden);
    pointerTap(e.shift);pointerTap(e.ctrl);pointerTap(e.left);
    pointerTap(e.shift);pointerTap(e.grip);pointerTap(e.grip);pointerTap(e.tab);
    assert.deepEqual(bytes(),['\x1b[1;6D','\t']);
    e.direct.onclick();
    if(e.dock.dataset.parked==='true')pointerTap(e.grip);
    t.modes=[1];
    pointerTap(e.shift);
    assert.ok(e.edit.hidden);
    pointerTap(e.right);pointerTap(e.right);
    assert.deepEqual(bytes(),['\x1b[1;2C','\x1bOC']);
    h.pagehide();
});

test('Shift slide sends only the chosen chord and holding an arrow repeats that chord until release',async()=>{
    const {window,elements:e,msgs,handlers:h}=await boot();
    window.enableInput();
    pointerTap(e.grip);
    e.shift.onpointerdown(point());
    e.shift.onpointermove(point(50,45));
    e.shift.onpointerup(point(50,45));
    e.shift.onclick({detail:1,pointerType:'touch'});
    e.shift.onpointerdown(point());
    e.shift.onpointermove(point(90,45));
    e.shift.onpointercancel(point());
    e.shift.onpointerup(point(90,45));
    const inputs=()=>msgs.filter(m=>m.op==='input').map(m=>m.text);
    assert.deepEqual(inputs(),['\x1b[1;2A']);
    assert.ok(e.variants.hidden);
    pointerTap(e.shift);
    e.down.onpointerdown(point());
    await new Promise(resolve=>setTimeout(resolve,590));
    e.down.onpointerup(point());
    const seq=inputs();
    assert.ok(seq.length>=3 && seq.slice(1).every(s=>s==='\x1b[1;2B'));
    await new Promise(resolve=>setTimeout(resolve,115));
    assert.deepEqual(inputs(),seq);
    pointerTap(e.down);
    assert.equal(inputs().at(-1),'\x1b[B');
    h.pagehide();
});

test('direct Ctrl never opens another alphabet, IME and hardware send a single encoded chord', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    e.direct.onclick();
    if(e.dock.dataset.parked==='true')pointerTap(e.grip);
    pointerTap(e.ctrl);
    assert.equal(e.edit.hidden,true);
    assert.equal(e.ctrl['aria-pressed'],'true');
    h.input({inputType:'insertText',data:'r',stopPropagation(){}});
    h.input({inputType:'insertText',data:'a',stopPropagation(){}});
    assert.equal(e.ctrl['aria-pressed'],'false');
    e.layer.onclick();
    assert.ok(e.alpha.hidden && e.quick.hidden && e.letters.hidden);
    e.alt.onclick();
    h.keydown({key:'b',preventDefault(){},stopPropagation(){}});
    assert.ok(e.edit.hidden);
    pointerTap(e.ctrl);
    h.keydown({key:'Enter',preventDefault(){},stopPropagation(){}});
    pointerTap(e.ctrl);
    h.input({inputType:'insertText',data:'中文',stopPropagation(){}});
    assert.equal(e.ctrl['aria-pressed'],'false');
    assert.deepEqual(msgs.filter(m=>m.op==='input').map(m=>m.text),['\x12','a','\x1bb','\x1b[27;5;13~']);
    window.closeTerminalEditor();
    pointerTap(e.ctrl);
    assert.ok(!e.alpha.hidden && !e.edit.hidden);
    h.pagehide();
});

test('slide sends exactly the highlighted chord, cancelled or out-of-bounds gestures never press Enter', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    e.ctrl.onpointerdown(point());
    e.ctrl.onpointermove(point(128,45));
    assert.equal(e.choices.children[3].dataset.picked,'true');
    e.ctrl.onpointerup(point(128,45));
    e.ctrl.onclick({detail:1,pointerType:'touch'});
    assert.ok(e.variants.hidden);
    e.enter.onpointerdown(point());
    e.enter.onpointermove(point(18,45));
    e.enter.onpointerup(point(18,5));
    e.enter.onclick({detail:1,pointerType:'touch'});
    e.enter.onpointerdown(point());
    e.enter.onpointermove(point(18,45));
    e.enter.onpointercancel(point());
    e.enter.onpointerup(point(18,45));
    e.tab.onpointerdown(point());
    e.tab.onpointerup(point(18,45));
    pointerTap(e.enter);
    assert.deepEqual(msgs.filter(m=>m.op==='input').map(m=>m.text),['\x12','\x1b[Z','\r']);
    h.pagehide();
});

test('long press without a slide keeps variants tappable and does not commit the base key', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    e.enter.onpointerdown(point());
    await new Promise(resolve => setTimeout(resolve,415));
    e.enter.onpointerup(point());
    e.enter.onclick({detail:1,pointerType:'touch'});
    assert.equal(e.variants.hidden,false);
    assert.ok(!msgs.some(m => m.op==='input'));
    const option = e.choices.children[3];
    option.onpointerdown(point(128,45));
    option.onpointermove(point(90,45));
    option.onpointerup(point(128,45));
    option.onclick({detail:1,pointerType:'touch'});
    assert.ok(!msgs.some(m => m.op==='input'));
    option.onpointerdown(point(128,45));
    option.onpointerup(point(128,45));
    option.onclick({detail:1,pointerType:'touch'});
    assert.deepEqual(msgs.filter(m=>m.op==='input').map(m=>m.text),['\n']);
    assert.ok(e.variants.hidden);
    h.pagehide();
});

test('idle, scrolling, dragging, hiding and reopening dock do not resize or send any input', async () => {
    const {window,elements:e,handlers:h,msgs,idleTimers,terminal} = await boot();
    window.enableInput();
    function idle() {
        assert.equal(idleTimers.size,1);
        [...idleTimers.values()][0]();
        assert.equal(idleTimers.size,0);
        assert.equal(e.dock.dataset.parked,'true');
    }
    assert.equal(idleTimers.size,0);
    assert.equal(e.dock.dataset.parked,'true');
    pointerTap(e.grip);
    idle();
    pointerTap(e.grip);
    assert.equal(e.dock.dataset.parked,'false');
    const before = e.dock.style['--anchor'];
    e.grip.onpointerdown(point());
    h.hold();
    e.grip.onpointermove(point(110,55));
    e.grip.onpointerup(point(110,55));
    assert.notEqual(e.dock.style['--anchor'],before);
    e.layer.onclick();
    idle();
    assert.ok(e.edit.hidden);
    pointerTap(e.grip);
    e.direct.onclick();
    if(e.dock.dataset.parked==='true')pointerTap(e.grip);
    pointerTap(e.ctrl);
    idle();
    assert.ok(terminal.focused && e.ctrl['aria-pressed']==='false');
    pointerTap(e.grip);
    h.touchstart(touch(75));
    assert.equal(e.dock.dataset.parked,'true');
    assert.equal(e.dock.dataset.parked,'true');
    pointerTap(e.grip);
    e.ctrl.onpointerdown(point());
    h.blur();
    e.ctrl.onpointerup(point(110,45));
    assert.equal(idleTimers.size,0);
    assert.ok(!msgs.some(m=>m.op==='input'||m.op==='size'));
    h.pagehide();
});

test('floating draft hands IME to Compose once, clears mouse and chord, retains only the pending flag', async () => {
    const html = asset('surface.html');
    const access = html.split('<div id="access">')[1].split('</div>')[0];
    for (const id of ['draft','mouse']) assert.ok(access.includes('id="'+id+'"'));
    const {window,terminal:t,elements:e,handlers:h,msgs,idleTimers} = await boot();
    e.draft.onclick();
    assert.deepEqual(msgs,[]);
    window.enableInput();
    window.setDraftState(false,false);
    t.tracking=t.sgr=true;
    t.modes=[1002];
    e.mouse.onclick();
    e.direct.onclick();
    if(e.dock.dataset.parked==='true')pointerTap(e.grip);
    pointerTap(e.ctrl);
    assert.equal(e.ctrl['aria-pressed'],'true');
    assert.ok(t.focused);
    e.draft.onclick();
    assert.deepEqual(msgs.splice(0),[{op:'keyboard'},{op:'keyPanel',open:true},{op:'keyPanel',open:false},{op:'draft'}]);
    // A blur here dismisses the new Compose IME. Drop late events even
    // if Chromium still believes the old textarea has input focus.
    assert.ok(t.focused);
    const event = {target:t.textarea,stopPropagation(){},preventDefault(){}};
    h.compositionend({...event,data:'候选'});
    h.input({...event,inputType:'insertText',data:'xy'});
    h.keydown({...event,key:'w'});
    h.beforeinput({...event,inputType:'deleteContentBackward',cancelable:true});
    assert.deepEqual(msgs,[]);
    assert.equal(e.mouse['aria-pressed'],'false');
    assert.equal(e.ctrl['aria-pressed'],'false');
    assert.equal(idleTimers.size,0);
    window.setDraftState(true,true);
    assert.ok(e.dock.hidden);
    window.closeTerminalEditor();
    window.setDraftState(false,true);
    assert.ok(t.textarea.readOnly);
    assert.ok(!e.dock.hidden);
    assert.equal(e.dock.dataset.parked,'true');
    assert.equal(e.draft.dataset.pending,'true');
    window.setDraftState(false,false);
    assert.equal(e.draft.dataset.pending,'false');
    e.draft.onclick();
    assert.deepEqual(msgs,[{op:'draft'}]);
    h.pagehide();
});

test('IME toggles keep the same key and anchor, including after a constrained drag', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    const y = () => parseFloat(e.dock.style['--anchor']);
    const layout = async height => {
        e.term.clientHeight = height;
        h.layout();
        await new Promise(resolve => setTimeout(resolve,105));
    };
    const move = delta => {
        e.grip.onpointerdown(point());
        h.hold();
        e.grip.onpointermove(point(110,100+delta));
        e.grip.onpointerup(point(110,100+delta));
    };
    const start = y();
    e.direct.onclick();
    assert.equal(e.dock.dataset.parked,'true');
    await layout(300);
    assert.equal(y(),start);
    e.direct.onclick();
    await layout(480);
    move(120);
    assert.equal(y(),start+120);
    await layout(300);
    assert.equal(y(),start+120);
    await layout(480);
    assert.equal(y(),start+120);
    await layout(300);
    move(-30);
    assert.equal(y(),266);
    await layout(480);
    assert.equal(y(),266);
    assert.deepEqual(msgs,[{op:'keyboard'},{op:'hideKeyboard'}]);
    h.pagehide();
});

test('fast swipe across history and live screen borrows a single viewport per paint', async () => {
    const {terminal:t, step, handlers:h} = await boot(undefined, 2, '', true);
    let reads=0, updates=0;
    t.wasmTerm.getViewport = () => {
        reads++;
        return Array.from({length:t.rows*t.cols}, (_,i)=>i);
    };
    t.wasmTerm.update = () => updates++;
    t.wasmTerm.getLine = () => assert.fail('individual line fetch');
    t.scrollLines(-33);
    step(16);
    t.scrollLines(10);
    step(32);
    assert.equal(reads,1);
    assert.equal(updates,1);
    assert.deepEqual(t.drawn.slice(0,3),[['history:197',20],['history:198',21],['history:199',22]]);
    assert.deepEqual(t.drawn.slice(3).map(([line,y])=>[line[0],line.length,y]),
        Array.from({length:7},(_,i)=>[i*40,40,23+i]));
    t.scrollLines(10);
    step(48);
    assert.equal(reads,2);
    assert.equal(t.drawn.at(-1)[0][0],16*40);
    h.pagehide();
});

test('one toggle exposes all common keys, folds every layer and supports Android Back', async () => {
    const {window,elements:e,msgs,handlers:h}=await boot();
    window.enableInput();
    const strip=asset('surface.html').split('<div id="access">')[1].split('</div>')[0];
    assert.ok(!strip.includes('unfold'));
    for (const id of ['grip','direct','draft','mouse','layer','enter','back','ctrl','shift']) assert.ok(strip.includes('id="'+id+'"'));
    for (const key of ['esc','tab','left','up','down','right']) assert.ok(strip.includes('data-key="'+key+'"'));
    const anchor=e.dock.style['--anchor'];
    for (let i=0;i<8;i++) {
        pointerTap(e.grip);
        assert.equal(e.grip['aria-expanded'],String(i%2===0));
        assert.equal(e.actions.inert,i%2!==0);
        assert.equal(e.main.inert,e.actions.inert);
        if (i%2===0) pointerTap(e.layer);
        assert.equal(e.dock.style['--anchor'],anchor);
    }
    assert.deepEqual(msgs.splice(0),Array.from({length:8},(_,i)=>({op:'keyPanel',open:i%2===0})));
    pointerTap(e.grip);
    assert.ok(window.dismissKeyPanel());
    assert.equal(e.grip['aria-expanded'],'false');
    assert.equal(window.dismissKeyPanel(),false);
    h.pagehide();
});

test('long holds move the dock without activating controls, taps and early slides never drag',async()=>{
    const {window,elements:e,msgs,handlers:h}=await boot();
    window.enableInput();
    const start=e.dock.style['--anchor'];
    e.grip.onpointerdown(point());
    e.grip.onpointermove(point(110,65));
    e.grip.onpointerup(point(110,65));
    assert.equal(e.dock.style['--anchor'],start);
    assert.deepEqual(msgs,[]);
    e.grip.onpointerdown(point(290,100));
    h.hold();
    e.grip.onpointermove(point(15,70));
    e.grip.onpointerup(point(15,70));
    assert.equal(e.dock.dataset.side,'left');
    assert.equal(e.dock.dataset.parked,'true');
    pointerTap(e.grip);
    for(const key of [e.grip,e.mouse,e.draft,e.direct,e.layer]){
        const before=e.dock.style['--anchor'];
        key.onpointerdown(point());
        h.hold();
        key.onpointermove(point(110,85));
        key.onpointerup(point(110,85));
        key.onclick({detail:1,pointerType:'touch'});
        assert.notEqual(e.dock.style['--anchor'],before);
        assert.equal(e.dock.dataset.moving,'false');
    }
    assert.deepEqual(msgs,[{op:'keyPanel',open:true}]);
    h.pagehide();
});

test('sliding off a key or the toggle cancels it and cannot start repeating', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    pointerTap(e.grip);
    for (const key of [e.grip,e.enter,e.back,e.up,e.layer,e.direct,e.draft,e.mouse,e.KeyX]) {
        key.onpointerdown(point());
        key.onpointermove(point(350,100));
        key.onpointerup(point());
        key.onclick({detail:1,pointerType:'touch'});
    }
    e.back.onpointerdown(point());
    e.back.onpointercancel(point());
    await new Promise(resolve=>setTimeout(resolve,460));
    assert.deepEqual(msgs,[{op:'keyPanel',open:true}]);
    assert.equal(e.dock.dataset.parked,'false');
    assert.ok(e.edit.hidden);
    pointerTap(e.back);
    assert.equal(msgs.at(-1).text,'\x7f');
    h.pagehide();
});

test('dragging high flips the tray without toggling or sending a command', async () => {
    const {window,elements:e,handlers:h,msgs} = await boot();
    window.enableInput();
    e.grip.onpointerdown(point());
    h.hold();
    e.grip.onpointermove(point(110,-83));
    e.grip.onpointerup(point(110,-83));
    assert.equal(e.dock.dataset.below,'true');
    assert.equal(e.dock.dataset.parked,'true');
    assert.deepEqual(msgs,[]);
    pointerTap(e.grip);
    const anchor=e.dock.style['--anchor'];
    pointerTap(e.layer);
    pointerTap(e.shortcuts);
    assert.ok(!e.quick.hidden && e.alpha.hidden);
    assert.equal(e.dock.style['--anchor'],anchor);
    pointerTap(e.grip);
    assert.deepEqual(msgs,[{op:'keyPanel',open:true},{op:'keyPanel',open:false}]);
    h.pagehide();
});

test('only returned foreground output can paint early, credit still belongs to the write callback',async()=>{
    const {window,terminal:t,step,msgs,frames,handlers}=await boot(undefined,2,'',true);
    step(0);
    window.enableInput();
    const before=t.passes;
    t.input('k');
    assert.equal(t.passes,before);
    assert.equal(frames.size,0);
    window.receive('aw==',true);
    assert.equal(t.passes,before+1);
    assert.equal(frames.size,0);
    assert.deepEqual(msgs,[{op:'input',text:'k'}]);
    t.done();
    assert.deepEqual(msgs.at(-1),{op:'credit',count:1});
    window.receive('YQ==',true);
    window.receive('Yg==',true);
    assert.equal(t.passes,before+1);
    step(16);
    assert.equal(t.passes,before+2);
    await new Promise(r=>setTimeout(r,10));
    assert.equal(t.passes,before+2);
    assert.equal(frames.size,0);
    handlers.pagehide();
});

test('a cheap reply to another key can cancel the fragment timer without a second paint',async()=>{
    const {window,terminal:t,step,frames,handlers}=await boot(undefined,2,'',true);
    step(0);
    const before=t.passes;
    window.receive('YQ==',true,true);
    window.receive('Yg==',true,false);
    assert.equal(t.passes,before+1);
    window.receive('Yw==',true,true);
    assert.equal(t.passes,before+2);
    assert.equal(frames.size,0);
    step(16);
    await new Promise(r=>setTimeout(r,10));
    assert.equal(t.passes,before+2);
    handlers.pagehide();
});

test('parked tabs, scrollback and large writes skip early paint',async()=>{
    for(const kind of ['parked','history','large']){
        const {window,terminal:t,step,frames,handlers}=await boot(undefined,2,'',true);
        step(0);
        const before=t.passes;
        window.amberTerminal.active=()=>kind!=='parked';
        if(kind==='history')t.offset=10;
        window.receive(new Uint8Array(kind==='large'?4097:1),true);
        assert.equal(t.passes,before);
        assert.equal(frames.size,1);
        if(kind==='history')assert.equal(t.offset,10);
        handlers.pagehide();
    }
});

test('synchronized display holds partial redraws without withholding input or credit', async () => {
    const {window,terminal:t,step,msgs,frames,handlers} = await boot(undefined,2,'',true);
    step(0);
    window.enableInput();
    const before=t.passes;
    t.modes=[2026];
    window.receive('QQ==',true);
    assert.equal(t.passes,before);
    step(16);
    t.done();
    t.input('k');
    window.receive('Qg==',true);
    step(32);
    assert.equal(t.passes,before);
    assert.equal(frames.size,0);
    assert.ok(msgs.some(m=>m.op==='credit'&&m.count===1));
    assert.ok(msgs.some(m=>m.op==='input'&&m.text==='k'));
    t.modes=[];
    window.receive('Qw==');
    step(48);
    assert.equal(t.passes,before+1);
    handlers.pagehide();
});

test('missing synchronized update end has a bounded fallback, not a permanent freeze', async () => {
    const {window,terminal:t,step,handlers,frames}=await boot(undefined,2,'',true);
    step(0);
    const before=t.passes;
    t.modes=[2026];
    window.receive('QQ==');
    step(16);
    await new Promise(r=>setTimeout(r,225));
    step(245);
    assert.equal(t.passes,before+1);
    window.receive('Qg==');
    step(261);
    assert.equal(t.passes,before+2);
    t.modes=[];
    window.receive('Qw==');
    step(278);
    t.modes=[2026];
    window.receive('RA==');
    step(300);
    assert.equal(t.passes,before+3);
    handlers.pagehide();
    assert.equal(frames.size,0);
});

test('small queued tail drains before a scheduled frame without scheduling a second paint',async()=>{
    const {window,terminal:t,step,frames,handlers}=await boot(undefined,2,'',true);
    step(0);
    const before=t.passes;
    window.receive('QQ==');
    window.amberTerminal.beforePaint=()=>window.receive('Qg==');
    step(16);
    assert.equal(t.bytes[0],66);
    assert.equal(t.passes,before+1);
    assert.equal(frames.size,0);
    handlers.pagehide();
});

test('trackpad accumulates sub-row motion and returns to an integral live viewport', async()=>{
    const {terminal:t,handlers}=await boot(undefined,2,'',true);
    const tick=(deltaY,timeStamp)=>t.wheel({deltaY,timeStamp,deltaMode:0});
    assert.ok(tick(-4,0));assert.equal(t.offset,0);
    tick(-6,12);tick(-8,24);
    assert.equal(t.offset,1);
    tick(16,40);
    assert.equal(t.offset,0);
    tick(-15,60);tick(-4,400);
    assert.equal(t.offset,0);
    t.buffer.active.type='alternate';
    assert.equal(tick(-16,420),true);
    handlers.pagehide();
});

test('wheel preference scales pixels, lines and pages without carrying a previous speed across a change', async()=>{
    const {window,terminal:t,handlers,msgs}=await boot();
    t.history=1000;
    let speed=.25, time=0;
    window.amberTerminal.wheelSpeed=()=>speed;
    const tick=(deltaY,deltaMode=0,extra={})=>t.wheel({deltaY,deltaMode,timeStamp:time+=8,...extra});
    tick(-48);assert.equal(t.offset,0);
    tick(-16);assert.equal(t.offset,1);
    tick(-3,1);assert.equal(t.offset,1);
    speed=.5;tick(-1,1);assert.equal(t.offset,1);
    tick(-1,1);assert.equal(t.offset,2);
    speed=2;tick(-24);assert.equal(t.offset,5);
    tick(-1,2);assert.equal(t.offset,5+2*t.rows);
    tick(1,2);assert.equal(t.offset,5);
    speed=4;tick(1,1);assert.equal(t.offset,1);
    tick(1,1,{metaKey:true});tick(1,1,{ctrlKey:true});
    assert.equal(t.offset,1);
    assert.deepEqual(msgs,[]);
    handlers.pagehide();
});

test('quarter speed keeps isolated mouse notches even with a pause between them', async()=>{
    const {window,terminal:t,handlers}=await boot();
    window.amberTerminal.wheelSpeed=()=>.25;
    for(let i=1;i<=4;i++){
        t.wheel({deltaY:-1,deltaMode:1,timeStamp:i*500});
        assert.equal(t.offset,Math.floor(i/4));
    }
    for(let i=1;i<=4;i++)t.wheel({deltaY:16,deltaMode:0,timeStamp:2000+i*500});
    assert.equal(t.offset,0);
    handlers.pagehide();
});

test('wheel speed scales full-screen SGR steps in one bounded input without synthetic keys', async()=>{
    const {window,terminal:t,handlers,msgs}=await boot();
    window.enableInput();
    t.buffer.active.type='alternate';t.tracking=true;t.sgr=true;
    const tick=()=>t.wheel({deltaY:-120,deltaMode:0,timeStamp:0,clientX:41,clientY:35});
    for(const speed of [.25,.5,1,2,4]){
        window.amberTerminal.wheelSpeed=()=>speed;
        tick();
        assert.deepEqual(msgs.splice(0),[{op:'input',text:'\x1b[<64;6;3M'.repeat(4*speed)}]);
    }
    t.tracking=false;tick();assert.deepEqual(msgs,[]);
    handlers.pagehide();
});

test('alternate screen wheel never falls back to arrow keys and only reports negotiated SGR cells', async()=>{
    const {window,terminal:t,handlers,msgs}=await boot();
    window.enableInput();
    const tick=(deltaY,timeStamp,extra={})=>t.wheel({deltaY,timeStamp,deltaMode:0,clientX:41,clientY:35,...extra});
    tick(-14,0);
    t.buffer.active.type='alternate';
    assert.equal(tick(-16,5),true);
    t.tracking=true;
    assert.equal(tick(-16,10),true);
    t.sgr=true;
    assert.ok(tick(-16,20,{ctrlKey:true}));
    assert.ok(tick(16,25,{metaKey:true}));
    t.modes=[1016];
    assert.ok(tick(-16,30));
    t.modes=[];
    tick(-5,40);
    assert.deepEqual(msgs,[]);
    tick(-11,60);
    tick(1,70,{deltaMode:1});
    tick(-1000,80,{clientX:321,clientY:488});
    assert.deepEqual(msgs.splice(0),[
        {op:'input',text:'\x1b[<64;6;3M'},
        {op:'input',text:'\x1b[<65;6;3M'},
        {op:'input',text:'\x1b[<64;40;30M'.repeat(4)}
    ]);
    t.buffer.active.type='normal';
    tick(-15,90);assert.equal(t.offset,0);
    tick(-1,100);assert.equal(t.offset,1);
    assert.deepEqual(msgs,[]);
    handlers.pagehide();
});

test('Codex contrast is reversible and preserves source cells, inverse and colored surfaces', async () => {
    const {installCodexContrast} = await boot();
    const draws = [];
    const renderer = {renderLine: row => draws.push(Array.from(row, cell => ({...cell})))};
    const toggle = installCodexContrast(renderer);
    const c = Object.freeze({width:1, flags:0, codepoint:65, bg_r:249, bg_g:249, bg_b:249,
        fg_r:26, fg_g:28, fg_b:31});
    const row = [c, {...c, flags:16}, {...c, bg_r:140, bg_g:0, bg_b:0},
        {...c, bg_r:0, bg_g:0, bg_b:0}, {...c, width:0}];
    renderer.renderLine(row, 0, row.length);
    assert.equal(toggle(true), true);
    assert.equal(toggle(true), false);
    renderer.renderLine(row, 0, row.length);
    assert.equal(toggle(false), true);
    renderer.renderLine(row, 0, row.length);
    assert.deepEqual(draws[0], draws[2]);
    assert.deepEqual(draws[0], row);
    assert.ok(draws[1][0].bg_g < 55 && draws[1][0].fg_g > 190);
    assert.ok(draws[1][3].fg_g > 190);
    for (const index of [1, 2, 4]) assert.deepEqual(draws[1][index], row[index]);
});

test('parked grip only restores on tap and retains the anchor, pending draft and IME focus', async () => {
    const {window,elements:e,handlers:h,msgs,idleTimers,terminal:t} = await boot();
    window.enableInput();
    window.setDraftState(false,true);
    pointerTap(e.grip);
    pointerTap(e.direct);
    const park = () => {
        assert.equal(idleTimers.size,1);
        [...idleTimers.values()][0]();
        assert.equal(e.dock.dataset.parked,'true');
        assert.equal(idleTimers.size,0);
    };
    park();
    assert.equal(e.dock.dataset.pending,'true');
    assert.equal(e.dock.dataset.direct,'true');
    const before = e.dock.style['--anchor'];
    e.grip.onpointerdown(point());
    h.hold();
    e.grip.onpointermove(point(110,60));
    e.grip.onpointerup(point(110,60));
    const after = e.dock.style['--anchor'];
    assert.notEqual(before,after);
    assert.equal(e.dock.dataset.parked,'true');
    e.grip.onpointerdown(point());
    e.grip.onpointercancel(point());
    assert.equal(e.dock.dataset.parked,'true');
    pointerTap(e.grip);
    assert.equal(e.dock.dataset.parked,'false');
    assert.equal(e.dock.style['--anchor'],after);
    assert.equal(t.focused,true);
    e.grip.onpointerdown(point());
    assert.equal(idleTimers.size,0);
    e.grip.onpointerup(point());
    assert.equal(e.dock.dataset.parked,'true');
    assert.deepEqual(msgs.filter(m=>m.op!=='keyPanel'),[{op:'keyboard'}]);
    assert.equal(t.focused,true);
    h.pagehide();
});

test('parked grip indicates mouse mode until the terminal disables tracking', async () => {
    const {window,elements:e,handlers:h,terminal:t,idleTimers} = await boot();
    window.enableInput();
    t.tracking=t.sgr=true;
    t.modes=[1002];
    pointerTap(e.grip);
    pointerTap(e.mouse);
    assert.equal(e.dock.dataset.parked,'true');
    assert.equal(e.dock.dataset.mouse,'true');
    t.tracking=false;
    window.receive('QQ==');
    assert.equal(e.dock.dataset.mouse,'false');
    assert.equal(e.dock.dataset.parked,'true');
    assert.equal(idleTimers.size,0);
    h.pagehide();
});

test('touch speed scales history drag and inertia independently of TUI and mouse preferences',async()=>{
    const offsets=[];
    for(const historySpeed of [.5,1,2]){
        const {terminal:t,handlers:h,window,msgs,step}=await boot();
        window.enableInput();
        window.amberTerminal.wheelSpeed=()=>4;
        window.amberTerminal.touchScroll=()=>({historySpeed,tuiSpeed:.25,tuiImmediate:true});
        h.touchstart(touch(100));
        h.touchmove(touch(228,80));
        assert.equal(t.offset,10*historySpeed);
        h.touchend(touch(228,81));
        step(30);
        step(60);
        offsets.push(t.offset);
        assert.deepEqual(msgs,[]);
        h.pagehide();
    }
    assert.deepEqual(offsets,[6,13,26]);
});

test('touch TUI sensitivity and immediate response take effect on the next drag and stay bounded',async()=>{
    const {terminal:t,handlers:h,window,msgs,step}=await boot();
    window.enableInput();
    t.buffer.active.type='alternate';
    t.tracking=t.sgr=true;
    let prefs;
    window.amberTerminal.touchScroll=()=>prefs;
    window.amberTerminal.wheelSpeed=()=>4;
    let time=0;
    const drag=(tuiSpeed,tuiImmediate,dy,ms)=>{
        prefs={tuiSpeed,tuiImmediate,historySpeed:4};
        const before=msgs.length;
        h.touchstart(touch(50,time));
        prefs={tuiSpeed:.25};
        h.touchmove(touch(58,time+=10));
        for(let i=1;i<=8;i++)h.touchmove(touch(58+dy*i,time+=ms));
        h.touchend(touch(58+dy*8,time+=5));
        step(200);
        return msgs.length-before;
    };
    assert.equal(drag(.5,false,16,80),3);
    assert.equal(drag(1,false,16,80),5);
    assert.equal(drag(2,false,16,80),9);
    assert.equal(drag(1,false,32,10),3);
    assert.equal(drag(1,true,32,10),9);
    assert.equal(drag(4,true,48,5),9);
    for(const m of msgs)assert.match(m.text,/^\x1b\[<64;\d+;\d+M$/);
    h.pagehide();
});

test('phone TUI drag starts promptly, retains sub-step travel and ignores reversal jitter',async()=>{
    const {terminal:t,handlers:h,window,msgs}=await boot();
    window.enableInput();
    t.buffer.active.type='alternate';
    t.tracking=t.sgr=true;
    h.touchstart(touch(100));
    h.touchmove(touch(107,10));
    assert.equal(msgs.length,0);
    h.touchmove(touch(111,20));
    assert.equal(msgs.length,1);
    h.touchmove(touch(139,70));
    assert.equal(msgs.length,1);
    h.touchmove(touch(140,80));
    assert.equal(msgs.length,2);
    h.touchmove(touch(134,120));
    h.touchmove(touch(140,135));
    h.touchmove(touch(135,150));
    assert.equal(msgs.length,2);
    h.touchmove(touch(132,160));
    assert.equal(msgs.length,3);
    assert.match(msgs.at(-1).text,/^\x1b\[<65;/);
    h.pagehide();
});

test('phone TUI drag bounds SGR bursts, handles reversals and never replays on release',async()=>{
    for (const count of [6,12,24,48]) {
        const {terminal:t,handlers:h,window,msgs,step}=await boot();
        window.enableInput();
        t.buffer.active.type='alternate';
        t.tracking=t.sgr=true;
        h.touchstart(touch(50));
        for(let i=1;i<=count;i++)h.touchmove(touch(50+384*i/count,240*i/count));
        assert.ok(msgs.length>=6 && msgs.length<=8, String(msgs.length));
        for(const m of msgs)assert.match(m.text,/^\x1b\[<64;\d+;\d+M$/);
        h.touchmove(touch(410,245));
        assert.match(msgs.at(-1).text,/^\x1b\[<65;\d+;\d+M$/);
        const sent=msgs.length;
        h.touchend(touch(410,250));
        step(1000);
        assert.equal(msgs.length,sent);
        h.touchstart(touch(70,1100));
        h.touchmove(touch(400,1180));
        h.touchmove(touch(401,1260));
        assert.equal(msgs.length,sent+1);
        assert.match(msgs.at(-1).text,/^\x1b\[<64;\d+;\d+M$/);
        h.pagehide();
    }
});
