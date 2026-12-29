'use strict';
// Resolve the saved palette before the first stylesheet paints. Never
// restore a tab here: only a fresh workspace list can verify its identity.
const amberAppearance=(()=>{
  const system=matchMedia('(prefers-color-scheme:dark)');
  const colors={amber:'琥珀',mint:'松石',sky:'海蓝',iris:'紫藤'};
  function palette(el,value){
    el.dataset.mode=value.theme==='dark'||(value.theme!=='light'&&system.matches)?'dark':'light';
    el.dataset.tone=Object.hasOwn(colors,value.tone)?value.tone:'amber';
  }
  let look;
  try{look=JSON.parse(localStorage.getItem('amber.layout'))}catch{}
  palette(document.documentElement,look||{});
  // Start the initial workspace list fetch in parallel with core.css/core.js
  // so cold starts overlap the API round-trip with script downloads.
  const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  if((location.pathname==='/'||location.pathname==='/index.html')&&
     !new URLSearchParams(location.search).has('files')&&
     !document.hidden&&document.documentElement.dataset.amberActive!=='false'&&
     (local||navigator.onLine!==false)&&typeof fetch==='function'){
    try{
      window.__amberBootList=fetch('/api',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:'{"op":"list","includePanes":true}',
        signal:globalThis.AbortSignal?.timeout?.(15000)
      }).then(res=>({res}),err=>({err}));
    }catch{}
  }
  return {system,colors,palette};
})();
