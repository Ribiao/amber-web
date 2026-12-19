import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const src=readFileSync(new URL('../tunnel/internal/desktop/ui/panes.js',import.meta.url),'utf8');
const panes=vm.runInNewContext(src+'\nterminalPanes');
const plain=value=>JSON.parse(JSON.stringify(value));
const space=()=> 'main';
function model(count=8){
  const saved={open:'abcdefgh'.slice(0,count).split('')};
  const forest=panes.forest(saved);
  forest.reconcile(space);
  return {saved,forest};
}

test('group drag, swap, move, detach, four-pane limit and stable tab order',()=>{
  const {saved,forest:f}=model();
  assert.deepEqual(plain(f.groups()),[]);
  assert.ok(f.join('a','c','right'));
  assert.equal(saved.open.join(''),'bcadefgh');
  assert.ok(f.join('e','d','top'));
  assert.ok(f.join('d','a','bottom',true));
  assert.equal(f.members('c').join(''),'caed');
  const before=JSON.stringify(saved);
  for(const args of [['e','a','right',true],['d','d','left'],['b','d','bottom'],['e','b','swap'],['d','missing','left']]){
    assert.equal(f.join(...args),false);
    assert.equal(JSON.stringify(saved),before);
  }
  assert.ok(f.join('c','e','swap'));
  assert.equal(f.members('a').join(''),'eacd');
  assert.ok(f.join('d','e','left'));
  assert.equal(f.members('c').join(''),'deac');
  assert.ok(f.join('e','f','right'));
  assert.deepEqual(plain(f.groups()),[['d','a','c'],['f','e']]);
  f.detach('f');
  assert.equal(f.root('e'),'e');
  assert.ok(f.join('a','b','left'));
  assert.deepEqual(plain(f.groups()),[['d','c'],['a','b']]);
  assert.equal([...saved.open].sort().join(''),'abcdefgh');
});

test('reconcile prunes missing generations, invalid geometry and cross-workspace groups',()=>{
  const saved={open:['a#2','b','c','d'],panes:[
    {axis:'y',a:'a#1',b:'b'},
    {axis:'x',a:'b',b:{axis:'y',a:'a#2',b:'c'},ratio:999},
    {axis:'x',a:'b',b:'d'}, {axis:'bad',a:'c',b:'d'},null
  ]};
  const f=panes.forest(saved);
  f.reconcile(k=>k==='c'?'other':'main');
  assert.deepEqual(plain(f.groups()),[['b','a#2']]);
  assert.equal(f.root('b').ratio,.5);
  const held=f.root('b');
  f.reconcile(space);f.follow([['b','a#2']],space);
  assert.equal(f.root('b'),held,'a metadata-only refresh keeps divider bindings live');
  saved.open.splice(saved.open.indexOf('b'),1);
  f.reconcile(space);
  assert.deepEqual(plain(f.groups()),[]);
  assert.equal(f.root('a#2'),'a#2');
});

test('shared groups keep local ratios and filter hidden, repeated and incompatible leaves',()=>{
  const {saved,forest:f}=model(6);
  f.join('b','a','bottom');f.root('a').ratio=.42;
  f.follow([['a','b'],['a','f','c','e'],['missing','d']],k=>k==='e'?'other':'main');
  assert.deepEqual(plain(f.groups()),[['a','b'],['f','c']]);
  assert.equal(f.root('b').axis,'y');
  assert.equal(f.root('b').ratio,.42);
  const persisted=plain(saved);
  const again=panes.forest(persisted);
  again.reconcile(space);
  assert.deepEqual(plain(saved),plain(persisted));
  assert.equal(again.members('b').join(''),'ab');
});

test('every nested geometry covers the stage exactly without overlap or writing back clamped ratios',()=>{
  const {saved,forest:f}=model(5);
  f.join('b','a','right');f.join('c','b','right');f.join('d','a','bottom');
  const t=f.root('c');
  t.ratio=.95;t.b.ratio=.001;
  const before=JSON.stringify(saved);
  assert.equal(panes.fits(t,500,500),false);
  for(const w of [608,720,1601])for(const h of [250,412,901]){
    assert.ok(panes.fits(t,w,h));
    const {leaves,bars}=panes.project(t,w,h);
    assert.equal(leaves.size,4);assert.equal(bars.length,3);
    const boxes=[...leaves.values(),...bars.map(b=>b.box)];
    let area=0;
    for(const [i,b] of boxes.entries()){
      assert.ok(b.x>=0&&b.y>=0&&b.width+b.x<=w&&b.height+b.y<=h);
      if(i<4)assert.ok(b.width>=198&&b.height>=116);
      for(const a of boxes.slice(i+1))assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y);
      area+=b.width*b.height;
    }
    assert.equal(area,w*h);
  }
  assert.equal(JSON.stringify(saved),before);
  assert.equal(f.join('c','b','bottom',false,()=>false),false);
  assert.equal(JSON.stringify(saved),before);
});

test('many moves preserve identities and survive a save and reload',()=>{
  const {saved,forest:f}=model();
  let state=2215;
  const pick=a=>a[(state=state*16807%2147483647)%a.length];
  for(let i=0;i<1200;i++){
    const k=pick(saved.open);
    if(i%11===0)f.detach(k);
    else f.join(k,pick(saved.open),pick(['top','bottom','right','left','swap']),i%3===0);
    const grouped=f.groups().flat();
    assert.equal(grouped.length,new Set(grouped).size);
    assert.equal(saved.open.slice().sort().join(''),'abcdefgh');
    for(const g of f.groups()){
      assert.ok(g.length>=2&&g.length<=4);
      for(const x of g)assert.equal(f.members(x).join(),g.join());
    }
    const serialized=plain(saved);
    const reloaded=panes.forest(serialized);reloaded.reconcile(space);
    assert.deepEqual(plain(f.groups()),plain(reloaded.groups()));
  }
});
