'use strict';
// Keep the live terminal running under a read-only snapshot. Only explicit
// confirmation writes to the clipboard. No terminal input or HTML is used.
function openTerminalCopy(text,hit,grid){
  if(pageActivity.hidden||document.querySelector('dialog[open]'))return;
  if(!grid)return warn('请重新加载网页以使用复制功能');
  const {canvas,cols,rows,glyphs,row,col}=grid;
  text=text.trimEnd();
  while(glyphs.length&&glyphs.at(-1).from>=text.length)glyphs.pop();
  if(!text||!glyphs.length)return warn('当前屏幕没有可复制的文字');
  const frame=active.frame.getBoundingClientRect(),rect=canvas.getBoundingClientRect();
  const sheet=node('dialog','','terminalCopy'),bar=node('div','','copyBar');
  sheet.setAttribute('aria-label','复制终端文字');
  const status=node('span','','clip');
  status.setAttribute('role','status');
  const box=node('div','','copyGrid'),snapshot=node('canvas'),marks=node('div','','copyMarks');
  snapshot.width=canvas.width;snapshot.height=canvas.height;
  snapshot.getContext('2d').drawImage(canvas,0,0);
  // Match the original cells under the finger even if the IME then hides.
  const px=n=>n+'px',pct=n=>100*n+'%';
  box.style.left=px(frame.left+rect.left);
  box.style.top=px(frame.top+rect.top);
  box.style.width=px(rect.width);
  box.style.height=px(rect.height);
  const left=node('div','','copyHandle start'),right=node('div','','copyHandle end');
  const lens=node('canvas','','copyLens');
  lens.hidden=true;
  box.append(snapshot,marks,left,right,lens);
  const last=glyphs.length-1;
  let a=0,b=last;
  function select(i,j){
    a=Math.min(i,j);b=Math.max(i,j);
    const start=glyphs[a],end=glyphs[b];
    marks.replaceChildren();
    for(let k=a;k<=b;k++){
      const first=glyphs[k];
      while(k<b&&glyphs[k+1].y===first.y)k++;
      const tail=glyphs[k],band=node('div');
      band.style.left=pct(first.x/cols);
      band.style.top=pct(first.y/rows);
      band.style.width=pct((tail.x+tail.w-first.x)/cols);
      band.style.height=pct(1/rows);
      marks.append(band);
    }
    const flipStart=start.y*rect.height/rows<16,flipEnd=(rows-end.y-1)*rect.height/rows<16;
    left.classList.toggle('flip',flipStart);right.classList.toggle('flip',flipEnd);
    left.style.left=pct(start.x/cols);left.style.top=pct((start.y+Number(flipStart))/rows);
    right.style.left=pct((end.x+end.w)/cols);right.style.top=pct((end.y+Number(!flipEnd))/rows);
    status.textContent=a===0&&b===last?'已选整屏':start.y===end.y?'已选 '+(b-a+1)+' 字':'已选 '+(end.y-start.y+1)+' 行';
  }
  function line(index){
    if(index<0)return select(0,last);
    let i=index,j=index;
    while(i>0&&glyphs[i-1].to===glyphs[i].from)i--;
    while(j<last&&glyphs[j+1].from===glyphs[j].to)j++;
    while(i<j&&!text.slice(glyphs[i].from,glyphs[i].to).trim())i++;
    select(i,j);
  }
  function nearest(x,y){
    const cell=Math.max(0,Math.min(rows-1,Math.floor(y)));
    let best=0,score=Infinity;
    for(let i=0;i<=last;i++){
      const g=glyphs[i];
      const distance=Math.abs(g.y-cell)*(cols+1)+Math.abs(g.x+g.w/2-x);
      if(distance<score){best=i;score=distance}
      if((g.y-cell)*(cols+1)>score)break;
    }
    return best;
  }
  function adjust(anchor,x,y){
    const r=box.getBoundingClientRect();
    const index=nearest((x-r.left)*cols/r.width,(y-r.top)*rows/r.height);
    select(anchor,index);
    const g=glyphs[index],w=snapshot.width/cols,h=snapshot.height/rows;
    const sx=(g.x+g.w/2)*w,sy=(g.y+.5)*h;
    lens.hidden=false;
    lens.style.left=px(Math.max(0,Math.min(r.width-132,x-r.left-66)));
    lens.style.top=px((y<146?y+36:y-92)-r.top);
    lens.width=15*w;lens.height=2.5*h;
    const ctx=lens.getContext('2d');
    ctx.drawImage(snapshot,lens.width/2-sx,lens.height/2-sy);
    ctx.fillStyle='#ffc07870';
    ctx.fillRect((lens.width-g.w*w)/2,(lens.height-h)/2,g.w*w,h);
  }
  let gesture;
  box.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return;
    e.preventDefault();
    box.setPointerCapture(e.pointerId);
    const r=box.getBoundingClientRect();
    const start=e.target===left,end=e.target===right;
    const index=start?a:end?b:nearest((e.clientX-r.left)*cols/r.width,(e.clientY-r.top)*rows/r.height);
    const g=glyphs[index];
    gesture={id:e.pointerId,x:e.clientX,y:e.clientY,index,handle:start||end,
      anchor:start?b:end?a:index,px:r.left+(g.x+g.w/2)*r.width/cols,py:r.top+(g.y+.5)*r.height/rows};
  };
  box.onpointermove=e=>{
    const d=gesture;
    if(!d||e.pointerId!==d.id)return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(!d.moved&&Math.hypot(dx,dy)<5)return;
    d.moved=true;
    adjust(d.anchor,d.px+dx,d.py+dy);
  };
  box.onpointerup=e=>{
    if(gesture?.id!==e.pointerId)return;
    if(!gesture.moved&&!gesture.handle)line(gesture.index);
    gesture=null;lens.hidden=true;
  };
  box.onlostpointercapture=box.onpointercancel=()=>{gesture=null;lens.hidden=true};
  box.oncontextmenu=e=>e.preventDefault();
  const cancel=btn('取消',()=>sheet.close()),all=btn('全选',()=>select(0,last));
  cancel.textContent='取消';all.textContent='全选';
  const copy=btn('复制选区',async()=>{
    const value=text.slice(glyphs[a].from,glyphs[b].to);
    if(!value.trim()){status.textContent='请选择文字';return}
    try{
      await copyPath(value);
      if(sheet.open){sheet.close();warn('已复制')}
    }catch{status.textContent='复制受限，请重试'}
  },'copy');
  copy.className='primary';copy.append('复制');
  bar.append(cancel,status,all,copy);
  sheet.append(box,bar);
  sheet.onclose=()=>{snapshot.width=0;sheet.remove();focus()};
  const index=hit==null?-1:glyphs.findIndex(g=>g.from===hit);
  const anchor=row==null?-1:index<0?nearest(col+.5,row+.5):index;
  line(anchor);
  document.body.append(sheet);
  sheet.showModal();
  if(row==null)return;
  let moved=false;
  return t=>{
    if(!sheet.open)return;
    if(!t){lens.hidden=true;return}
    const x=t.clientX-rect.left,y=t.clientY-rect.top;
    if(!moved&&Math.hypot(x-(col+.5)*rect.width/cols,y-(row+.5)*rect.height/rows)<12)return;
    moved=true;
    adjust(anchor,frame.left+t.clientX,frame.top+t.clientY);
  };
}
