'use strict';
// One binary tree per grouped tab. A leaf is a full HC generation key.
// Singletons remain ordinary tabs, including layouts saved by older clients.
const terminalPanes=(()=>{
  const max=4,gap=5;
  const branch=(axis,a,b,ratio=.5)=>a&&b?{axis,a,b,ratio}:a||b;
  const keys=t=>typeof t==='string'?[t]:[...keys(t.a),...keys(t.b)];
  function map(t,fn){
    return typeof t==='string'?fn(t):branch(t.axis,map(t.a,fn),map(t.b,fn),t.ratio);
  }
  function forest(saved){
    const index=new Map();
    const root=k=>index.get(k)||k;
    const members=k=>keys(root(k));
    function commit(trees){
      index.clear();
      saved.panes=trees.filter(t=>t&&typeof t!=='string');
      for(const tree of saved.panes)for(const k of keys(tree))index.set(k,tree);
    }
    // Treat browser storage as untrusted. Never resurrect a terminal using
    // only its short address or group different workspaces after a move.
    function reconcile(space){
      const open=new Set(saved.open),seen=new Set(),trees=[];
      if(Array.isArray(saved.panes))for(const tree of saved.panes){
        let name;
        const local=new Set();
        function read(t,depth){
          if(typeof t==='string'){
            if(!open.has(t)||seen.has(t)||local.has(t)||local.size>=max)return;
            const s=space(t);
            if(!s||name&&name!==s)return;
            name=s;local.add(t);return t;
          }
          if(!t||depth>=max-1||!['x','y'].includes(t.axis))return;
          const ratio=Number.isFinite(t.ratio)&&t.ratio>0&&t.ratio<1?t.ratio:.5;
          const a=read(t.a,depth+1),b=read(t.b,depth+1);
          // An unchanged HC list does not re-render the UI. Preserve the
          // nodes held by live separators, including an in-progress drag.
          if(a&&b&&a===t.a&&b===t.b&&ratio===t.ratio)return t;
          return branch(t.axis,a,b,ratio);
        }
        const clean=read(tree,0);
        if(local.size>=2){
          trees.push(clean);
          for(const k of local)seen.add(k);
        }
      }
      commit(trees);
    }
    function detach(k){
      if(!index.has(k))return;
      commit(saved.panes.map(t=>map(t,id=>id===k?null:id)));
    }
    function order(k){
      const group=members(k);
      const at=saved.open.findIndex(x=>group.includes(x));
      saved.open=saved.open.filter(x=>!group.includes(x));
      saved.open.splice(at,0,...group);
    }
    function join(k,target,side,whole=false,accept=()=>true){
      if(!k||!target||k===target||!saved.open.includes(target)||!['left','right','top','bottom','swap'].includes(side))return false;
      const dest=root(target),source=whole?root(k):k;
      const same=root(k)===dest;
      if(same&&whole||!same&&keys(dest).length+keys(source).length>max)return false;
      const other=saved.panes.filter(t=>t!==dest&&t!==root(k));
      if(!whole&&!same&&index.has(k))other.push(map(root(k),v=>v===k?null:v));
      let merged;
      if(side==='swap'){
        if(!same)return false;
        merged=map(dest,v=>v===k?target:v===target?k:v);
      }else{
        const base=same?map(dest,v=>v===k?null:v):dest;
        const axis=side==='left'||side==='right'?'x':'y';
        const pair=side==='left'||side==='top'?branch(axis,source,target):branch(axis,target,source);
        merged=map(base,v=>v===target?pair:v);
      }
      if(!accept(merged))return false;
      // Keep the destination tab in place, even when the source tab was first.
      if(!same){
        const moving=keys(source);
        saved.open=saved.open.filter(v=>!moving.includes(v));
      }
      commit([...other,merged]);
      order(target);
      return true;
    }
    // The server shares only membership and reading order. Keep ratios,
    // axes, focus and closed tabs local. Build a balanced initial tree on
    // a second device without sending or applying somebody else's size.
    function follow(groups,space){
      const open=new Set(saved.open),used=new Set(),trees=[];
      function balanced(ids,axis='x'){
        if(ids.length===1)return ids[0];
        const mid=Math.floor(ids.length/2),next=axis==='x'?'y':'x';
        return branch(axis,balanced(ids.slice(0,mid),next),balanced(ids.slice(mid),next));
      }
      for(const group of groups){
        if(!Array.isArray(group)||group.length>max)continue;
        const byName=new Map();
        for(const k of group){
          if(used.has(k)||!open.has(k))continue;
          const name=space(k);
          if(!name)continue;
          used.add(k);
          if(!byName.has(name))byName.set(name,[]);
          byName.get(name).push(k);
        }
        for(const ids of byName.values()){
          if(ids.length<2)continue;
          const local=members(ids[0]);
          trees.push(local.length===ids.length&&ids.every((v,i)=>v===local[i])?root(ids[0]):balanced(ids));
        }
      }
      commit(trees);
    }
    return {root,members,reconcile,detach,join,follow,groups:()=>saved.panes.map(keys)};
  }
  // Limit the tree by subtree dimensions, not independent percentages.
  // Shrinking a window clamps only the projection, never the saved ratio.
  function minimum(t,axis){
    if(typeof t==='string')return axis==='x'?198:116;
    const a=minimum(t.a,axis),b=minimum(t.b,axis);
    return t.axis===axis?a+b+gap:Math.max(a,b);
  }
  function fits(t,w,h){return w>=minimum(t,'x')&&h>=minimum(t,'y')}
  function project(t,w,h){
    const leaves=new Map(),bars=[];
    function place(tree,x,y,width,height){
      if(typeof tree==='string'){leaves.set(tree,{x,y,width,height});return}
      const across=tree.axis==='x',span=(across?width:height)-gap;
      const min=minimum(tree.a,tree.axis),max=span-minimum(tree.b,tree.axis);
      const size=Math.max(min,Math.min(max,Math.round(tree.ratio*span)));
      const next=size+gap;
      const box=across?{x:x+size,y,width:gap,height}:{x,y:y+size,width,height:gap};
      bars.push({tree,box,across,span,min,max,size});
      if(across){
        place(tree.a,x,y,size,height);place(tree.b,x+next,y,width-next,height);
      }else{
        place(tree.a,x,y,width,size);place(tree.b,x,y+next,width,height-next);
      }
    }
    place(t,0,0,w,h);
    return {leaves,bars};
  }
  function canSplit(tree,k,side,fits){
    return keys(tree).length<max&&fits(map(tree,id=>id===k?branch(side==='right'?'x':'y',id,id):id));
  }
  return {forest,keys,max,fits,project,canSplit};
})();
