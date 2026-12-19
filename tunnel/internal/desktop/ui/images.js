'use strict';
// Scoped to this page and HC identity. Keep paths and small canvas
// thumbnails only. No transcript access, output polling or hover reads.
window.amberImages=(()=>{
  const dialog=get('imageView'),body=get('imageBody');
  const title=get('imageTitle'),fit=get('imageFit'),save=get('imageSave');
  const pixels=get('imagePixels');
  const entries=[],limit=fileTransfer.limits.image;
  let selected,selectedContext,request,blobURL,decode=Promise.resolve();
  const recent=k=>entries.filter(e=>e.key===k&&sameFileContext(k,e.context));
  function release(){
    request?.abort();request=null;
    body.replaceChildren();body.classList.remove('original');
    if(blobURL)URL.revokeObjectURL(blobURL);
    get('imageSize').textContent='';
    dialog.style.removeProperty('--preview-width');
    blobURL=null;save.hidden=fit.hidden=pixels.hidden=true;fit.textContent='原图';
    pixels.setAttribute('aria-pressed','false');
    save.removeAttribute('href');
  }
  function sync(k){
    let changed=selected!==k||!!(k&&selectedContext&&!sameFileContext(k,selectedContext));
    for(let i=entries.length-1;i>=0;i--){
      if(!sameFileContext(entries[i].key,entries[i].context)){entries.splice(i,1);changed=true}
    }
    if(!changed)return;
    if(dialog.open)dialog.close();
    selected=k;selectedContext=k?fileContext(k):null;
  }
  function thumb(entry){
    const button=btn('预览 '+entry.name,()=>preview(entry.path),'image');
    if(entry.thumb)button.replaceChildren(entry.thumb);
    return button;
  }
  function remember(key,path,file,context=fileContext(key),place){
    if(!/\.(png|jpe?g|webp|gif|avif)$/i.test(path)||!find(key))return;
    const item={key,context,place,path,name:hostPath.leaf(path)};
    entries.push(item);
    if(entries.length>24)entries.shift();
    if(file.size>limit||!window.createImageBitmap)return;
    // Serial decode, no second network transfer. Discard the bitmap as
    // soon as the bounded thumbnail has been drawn.
    decode=decode.then(async()=>{
      if(!entries.includes(item)||selected!==key||pageActivity.hidden)return;
      const bitmap=await createImageBitmap(file,{resizeWidth:96,resizeQuality:'high'});
      try{
        if(!entries.includes(item))return;
        const c=node('canvas');c.width=c.height=96;
        const scale=96/Math.max(bitmap.width,bitmap.height);
        const w=bitmap.width*scale,h=bitmap.height*scale;
        c.getContext('2d').drawImage(bitmap,(96-w)/2,(96-h)/2,w,h);
        item.rect=[(96-w)/2,(96-h)/2,w,h];
        item.thumb=c;
      }finally{bitmap.close()}
    }).catch(()=>{});
  }
  // A graphics id is not an attachment number. Compare a tiny sample only
  // on an explicit click, only against this live terminal's own uploads.
  // Allow for an aspect-fitted thumbnail, with or without a frame.
  function candidates(bitmap,items) {
    const side=8;
    const c=node('canvas');
    c.width=bitmap.width;c.height=bitmap.height;
    const ctx=c.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    const tile=ctx.getImageData(0,0,c.width,c.height);
    // Average the exact content rectangle. Browser resize filters can
    // otherwise blend a bright one-pixel frame into the whole signature.
    function sample(source,x,y,w,h){
      const out=new Float32Array(side*side*4);
      const dx=w/side,dy=h/side;
      for(let j=0;j<side;j++)for(let i=0;i<side;i++){
        const l=x+i*dx,t=y+j*dy,r=Math.min(l+dx,source.width),b=Math.min(t+dy,source.height);
        const at=(j*side+i)*4;
        for(let py=Math.floor(t);py<b;py++){
          const rows=Math.min(py+1,b)-Math.max(py,t);
          for(let px=Math.floor(l);px<r;px++){
            const weight=rows*(Math.min(px+1,r)-Math.max(px,l))/(dx*dy);
            const from=(py*source.width+px)*4;
            for(let k=0;k<4;k++)out[at+k]+=source.data[from+k]*weight;
          }
        }
      }
      return out;
    }
    function distance(a,b) {
      const sums=[0,0,0];
      let squares=0,diff=0,count=0;
      for(let i=0;i<a.length;i+=4){
        if(a[i+3]<230||b[i+3]<230)continue;
        for(let k=0;k<3;k++){
          const value=a[i+k];
          sums[k]+=value;squares+=value*value;
          diff+=(value-b[i+k])**2;
          count++;
        }
      }
      if(count<side*side)return Infinity;
      const meanSquare=sums.reduce((n,v)=>n+v*v,0)*3/(count*count);
      const deviation=Math.sqrt(Math.max(0,squares/count-meanSquare));
      const rms=Math.sqrt(diff/count);
      // Flat swatches and tiny icons have too little distinguishing detail.
      if(deviation<6 || rms>32)return Infinity;
      return rms/deviation;
    }
    const scores=[];
    for(const item of items){
      if(!item.rect)continue;
      const [x,y,w,h]=item.rect;
      const orig=item.signature??=sample(item.thumb.getContext('2d').getImageData(0,0,96,96),x,y,w,h);
      let score=Infinity;
      for(const edge of [0,1]){
        const scale=Math.min((bitmap.width-2*edge)/w,(bitmap.height-2*edge)/h);
        const width=Math.round(w*scale),height=Math.round(h*scale);
        if(Math.min(width,height)<6)continue;
        const left=Math.floor((bitmap.width-width)/2),top=Math.floor((bitmap.height-height)/2);
        score=Math.min(score,distance(orig,sample(tile,left,top,width,height)));
      }
      if(score<0.8)scores.push({item,score});
    }
    return scores.sort((a,b)=>a.score-b.score);
  }
  function fromTerminal(key,bitmap){
    if(key!==selected||key!==current||bitmap.width<12||bitmap.height<12||
       Math.max(bitmap.width,bitmap.height)>512)return false;
    const items=recent(key);
    if(!items.length)return false;
    let matches;
    try{matches=candidates(bitmap,items)}catch{return false}
    if(!matches.length)return false;
    const best=matches[0];
    if(best.score>0.55 && !matches[1])return false;
    if(best.score>0.55 || (matches[1] && matches[1].score-best.score<0.15)){
      gallery(matches.map(m=>m.item));
    }else preview(best.item.path);
    return true;
  }
  function gallery(choices){
    release();
    const pick=!!choices;
    title.textContent=pick?'请选择要查看的原图':'本终端最近上传的图片';
    const grid=node('div','','imageGrid');
    for(const item of pick?choices:recent(selected).reverse()){
      const b=thumb(item);b.append(node('span',item.name,'clip'));grid.append(b);
    }
    body.append(grid);
    if(!dialog.open)dialog.showModal();
  }
  async function original(path,signal){
    const item=recent(selected).find(entry=>entry.path===path);
    let place=item?.place;
    const name=hostPath.leaf(path);
    if(!place&&selectedContext?.path&&
       path===hostPath.join(selectedContext.path,projectFiles.screenshots+'/'+name)){
      const {client}=await projectFiles.bind(selectedContext.path,signal);
      place={client,folder:projectFiles.screenshots};
    }
    if(!place)return fileTransfer.sharedImage(path,signal);
    const {client,folder}=place;
    return {url:client.download(folder,name),name,blob:await client.preview(folder,name,'image',signal)};
  }
  async function preview(path){
    release();
    const req=request=new AbortController();
    title.textContent=hostPath.leaf(path);
    body.textContent='正在读取图片…';
    if(!dialog.open)dialog.showModal();
    try{
      const {url,name,blob}=await original(path,req.signal);
      if(request!==req)return;
      save.href=url;save.download=name;save.hidden=false;
      if(blob===null){body.textContent='图片过大，请下载后查看';return}
      const img=node('img');img.alt=name;img.decoding='async';
      img.onload=()=>{
        if(request!==req)return;
        get('imageSize').textContent=img.naturalWidth+' × '+img.naturalHeight;
        dialog.style.setProperty('--preview-width',Math.max(480,img.naturalWidth+32)+'px');
        pixels.hidden=devicePixelRatio===1;
        fit.hidden=img.naturalWidth<=body.clientWidth && img.naturalHeight<=body.clientHeight;
      };
      img.onerror=()=>{if(request===req)body.textContent='图片无法预览，请下载查看'};
      img.onclick=()=>{if(!fit.hidden)fit.click();else if(!pixels.hidden)pixels.click()};
      img.src=blobURL=URL.createObjectURL(blob);body.replaceChildren(img);
    }catch(e){if(request===req)body.textContent=e.message}
  }
  function open(k,ref){
    if(k!==current)return false;
    if(ref.startsWith('[')){
      if(!recent(k).length)return false;
      gallery();
    }else preview(ref);
    return true;
  }
  function scale(mode){
    const img=body.querySelector('img');
    if(!img)return;
    body.classList.toggle('original',mode!=='fit');
    img.style.width=mode==='pixel'?img.naturalWidth/devicePixelRatio+'px':'';
    pixels.setAttribute('aria-pressed',String(mode==='pixel'));
    fit.textContent=mode==='fit'?'原图':'适应';
  }
  fit.onclick=()=>scale(body.classList.contains('original')?'fit':'original');
  pixels.onclick=()=>scale(pixels.getAttribute('aria-pressed')==='true'?'fit':'pixel');
  get('imageClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{if(!dialog.open){release();focus()}};
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
  return {remember,open,fromTerminal,sync};
})();
