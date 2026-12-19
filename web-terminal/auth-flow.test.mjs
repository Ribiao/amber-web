import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../tunnel/internal/desktop/ui/auth-flow.js',import.meta.url),'utf8');

function fixture(poll){
    const window=new EventTarget(), document=new EventTarget(), timers=new Map();
    const events=[];
    let now=0;
    const set=fn=>{timers.set(fn,fn);return fn};
    const clear=fn=>timers.delete(fn);
    const api=vm.runInNewContext(source+'\namberAuth',{window,document,AbortController,
        Date:{now:()=>now},setTimeout:set,setInterval:set,clearTimeout:clear,clearInterval:clear});
    const stop=api.watch({end:120000,time:()=>{},poll,state:s=>events.push(s),done:s=>events.push(s)});
    return {document,events,timers,stop,
        check:async()=>{window.dispatchEvent(new Event('online'));await new Promise(resolve=>setImmediate(resolve))},
        expire(){now=120001;for(const fn of timers.values())fn()}};
}

test('failed connection and scan do not approve a ticket; declined ticket stops polling',async()=>{
    const replies=[null,{waiting:true,scanned:true},{declined:true}];
    const f=fixture(async()=>{const next=replies.shift();if(!next)throw Error();return next});
    f.document.hidden=true;await f.check();assert.deepEqual(f.events,[]);
    f.document.hidden=false;
    await f.check();await f.check();await f.check();await f.check();
    assert.deepEqual(f.events,['offline','scanned','declined']);
    assert.equal(f.timers.size,0);
});

test('expiry or dismissal ignores a pending response, and no overlapping checks run',async()=>{
    for(const expired of [true,false]){
        let resolve,count=0;
        const f=fixture(()=>new Promise(r=>{resolve=r;count++}));
        await f.check();await f.check();assert.equal(count,1);
        if(expired)f.expire();else f.stop();
        resolve({ok:true});await f.check();
        assert.deepEqual(f.events,expired?['expired']:[]);
        assert.equal(f.timers.size,0);
    }
});

test('only an approved live ticket proceeds, once',async()=>{
    const f=fixture(async()=>({ok:true}));
    await f.check();await f.check();
    assert.deepEqual(f.events,['approved']);
    assert.equal(f.timers.size,0);
});
