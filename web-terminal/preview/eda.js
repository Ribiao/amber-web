// Amber entry for easyeda-viewer. No network or access to Amber's origin.
import {createViewer} from './embed';

window.addEventListener('message',async e=>{
  if(e.source!==parent||!e.ports[0])return;
  const {name,bytes,dark}=e.data,port=e.ports[0];
  try{
    const theme=dark?'dark':'light';
    document.documentElement.dataset.theme=theme;
    // The document tree floats over the board. Collapse it before the
    // property inspector when narrowing the drawer. Only change defaults
    // at breakpoints so a manual toggle survives ordinary resizes.
    const tree=matchMedia('(min-width: 1280px)');
    const inspector=matchMedia('(min-width: 1050px)');
    const viewer=createViewer(document.getElementById('app'),{
      theme,lang:'zh',chrome:{logo:false,open:false,right:inspector.matches,left:tree.matches},
      onError:error=>port.postMessage({error:error.message})
    });
    await viewer.loadMap(new Map([[name,new Uint8Array(bytes)]]));
    const docs=viewer.listDocuments();
    if(!docs.length)throw Error('没有可显示的图纸，请检查工程是否完整');
    // Keep sheets accessible with the tree collapsed.
    const pick=document.createElement('select');
    pick.setAttribute('aria-label','选择图纸');
    pick.style.cssText='position:fixed;left:8px;bottom:25px;z-index:30;max-width:75%;font:13px system-ui;padding:6px;border-radius:6px';
    for(const d of docs)pick.add(new Option(d.title||d.nodeId,d.nodeId));
    pick.onchange=()=>viewer.open(pick.value);
    const pcb=docs.find(d=>d.docType==='PCB');
    if(pcb){pick.value=pcb.nodeId;viewer.open(pcb.nodeId)}
    document.body.append(pick);
    function layout(){
      pick.hidden=tree.matches;
      viewer.setChrome({left:tree.matches,right:inspector.matches});
    }
    tree.addEventListener('change',layout);
    inspector.addEventListener('change',layout);
    layout();
    port.postMessage({ready:true});
  }catch(err){port.postMessage({error:err.message})}
},{once:true});
