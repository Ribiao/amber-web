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
  return {system,colors,palette};
})();
