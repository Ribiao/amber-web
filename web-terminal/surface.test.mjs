import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createFrameRenderer} from './frame.mjs';

const script = readFileSync(new URL('./fixtures/legacy-host.js', import.meta.url), 'utf8');
function page(type, broken = false) {
    const window = new EventTarget(), document = new EventTarget();
    let tick = 0, probes = 0;
    const frames = new Map(), styles = new Map(), attrs = new Map();
    let observe = () => {};
    const root = {
        setAttribute: (k,v) => attrs.set(k,v),
        getAttribute: k => attrs.get(k),
        hasAttribute: k => attrs.has(k),
        style: {
            getPropertyValue: k => styles.get(k),
            setProperty(k,v) { styles.set(k,v); observe(); },
        },
    };
    const visualViewport = Object.assign(new EventTarget(), {width:360, height:700});
    Object.assign(document, {
        hidden:false, documentElement:root, body:{append(){}},
        querySelector: selector => type && selector.includes(type),
        createElement: () => ({style:{},remove(){},getBoundingClientRect(){
            probes++;
            return {height:broken ? 0 : 700};
        }}),
    });
    Object.assign(window, {
        document, visualViewport, innerHeight:700, innerWidth:360, window, CustomEvent,
        requestAnimationFrame(cb) {frames.set(++tick,cb);return tick;},
        cancelAnimationFrame(id) {frames.delete(id);},
        MutationObserver:class { constructor(fn){observe=fn;} observe(){} },
    });
    const install = () => vm.runInNewContext(script, window);
    function frame() {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(cb=>cb(tick));
    }
    install();
    return {window,document,root,styles,visualViewport,frame,frames,install,probes:()=>probes};
}

test('unmarked pages have no handlers or DOM mutations', () => {
    const p=page(null);
    assert.equal(p.window.__amberSurfaceV1, undefined);
    assert.equal(p.frames.size,0);
    assert.equal(p.styles.size,0);
});

test('legacy pages only repair broken dvh and never schedule a write loop', () => {
    for(const broken of [true,false]) {
        const p=page('ovis-dictionaries',broken);
        p.frame(); p.install(); p.frame();
        assert.equal(p.probes(),1);
        assert.equal(p.frames.size,0);
        assert.equal(p.styles.get('--app-height'), broken ? '700.00px' : undefined);
        if(broken) {
            p.root.style.setProperty('--app-height','0px');
            p.frame();
            assert.equal(p.styles.get('--app-height'),'700.00px');
            assert.equal(p.frames.size,0);
        }
    }
});

test('one viewport change per frame, no updates when dimensions are unchanged', () => {
    const p=page('amber-surface');
    let count=0;
    p.window.addEventListener('amber:viewport',()=>count++);
    p.frame();
    for(let i=0;i<250;i++){
        p.visualViewport.height=700-i;
        p.visualViewport.dispatchEvent(new Event('resize'));
    }
    assert.equal(p.frames.size,1);
    p.frame();
    assert.equal(p.styles.get('--amber-height'),'451px');
    p.window.dispatchEvent(new Event('resize'));
    p.frame();
    assert.equal(count,2);
    assert.equal(p.probes(),0);
});

test('background holds no pending frame and resume draws the latest state once', () => {
    const p=page('amber-surface');
    p.frame();
    let draws=0, model=0, last;
    const renderer=createFrameRenderer(()=>{draws++;last=model;},p.window);
    p.window.__amberSurfaceV1(false);
    for(let i=0;i<10000;i++){model++;renderer.invalidate();}
    assert.equal(p.frames.size,0);
    p.document.hidden=true;
    p.window.__amberSurfaceV1(true);
    p.frame();
    assert.equal(draws,0);
    p.document.hidden=false;
    p.document.dispatchEvent(new Event('visibilitychange'));
    p.frame();
    assert.equal(draws,1);
    assert.equal(last,10000);
    for(let i=0;i<10000;i++){model++;renderer.invalidate();}
    p.frame();
    assert.equal(draws,2);
    assert.equal(last,20000);
    renderer.invalidate();
    renderer.dispose();
    p.frame();
    assert.equal(draws,2);
});
