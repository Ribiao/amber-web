'use strict';
// Pure configuration controls. The only model passed to this editor is
// the settings draft. Live terminal input stays in keys.js.
function createKeyEditor(catalog,changed){
  const {basic,actions,fn,modifiers,defaults}=catalog;
  const preview=get('keyPreview'),customList=get('customList'),groups=get('keyGroups');
  const labels={...basic,...actions,...fn};
  const name=k=>labels[k]||model.custom.find(c=>c.id===k)?.label.trim()||'新按键';
  const codes=[...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ',x=>'Key'+x),...Array.from('0123456789',x=>'Digit'+x),
    'Space','esc','tab','enter','back','up','down','left','right',...Object.keys(fn)];
  let model,selection,serial=0;
  const undo=[],redo=[];

  function chip(k,run){
    const b=btn(name(k),run);
    b.textContent=name(k);b.dataset.code=k;
    return b;
  }
  function toggle(k){
    modify(model.keys.includes(k)?model.keys.filter(x=>x!==k):[...model.keys,k]);
  }
  function group(id,title,items){
    const box=node('div','','prefBlock');box.id=id;
    const area=node('div','','keyGrid');
    for(const k of Object.keys(items))area.append(chip(k,()=>toggle(k)));
    box.append(node('h3',title),area);groups.append(box);
  }
  group('basicRow','基本键',basic);
  group('actionsRow','快捷操作',actions);
  group('functionRow','导航与功能键',fn);
  function select(k){
    selection=k;
    const index=model.keys.indexOf(k);
    for(const b of preview.children)b.setAttribute('aria-pressed',String(b.dataset.code===k));
    get('pinActions').hidden=index<0;
    set('selectedKey',index<0?'':name(k));
    get('pinLeft').disabled=index<=0;
    get('pinRight').disabled=index>=model.keys.length-1;
  }
  function drawPins(){
    set('pinCount',model.keys.length);
    preview.replaceChildren(...model.keys.map(sortable));
    if(!model.keys.length)preview.append(node('small','从下方选择常用按键'));
    for(const b of get('keyPanel').querySelectorAll('.keyGrid button[data-code]')){
      b.setAttribute('aria-pressed',String(model.keys.includes(b.dataset.code)));
    }
    get('undoKey').disabled=!undo.length;
    get('redoKey').disabled=!redo.length;
    select(model.keys.includes(selection)?selection:null);
  }
  function apply(keys){
    model.keys=keys;drawPins();changed();
  }
  function modify(keys){
    if(keys.every((k,i)=>k===model.keys[i])&&keys.length===model.keys.length)return;
    undo.push(model.keys);if(undo.length>60)undo.shift();
    redo.length=0;apply(keys);
  }
  function move(k,index){
    if(index<0||index>=model.keys.length)return;
    const next=model.keys.filter(x=>x!==k);
    next.splice(index,0,k);
    modify(next);
  }
  function sortable(k){
    const button=chip(k,()=>select(selection===k?null:k));
    button.title=name(k)+' · 拖动排序，或点按后移动';
    button.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();
      select(k);move(k,model.keys.indexOf(k)+(e.key==='ArrowLeft'?-1:1));
      preview.children[model.keys.indexOf(k)].focus({preventScroll:true});
    };
    let drag;
    const hit=e=>{
      const item=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-code]');
      return item?.parentElement===preview?item:null;
    };
    const reset=()=>{
      drag=null;button.classList.remove('dragging');
      preview.querySelector('.dropTarget')?.classList.remove('dropTarget');
    };
    button.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      drag={x:e.clientX,y:e.clientY};
      button.setPointerCapture(e.pointerId);
    };
    button.onpointermove=e=>{
      if(!drag||!e.isPrimary)return;
      if(!drag.moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6)return;
      drag.moved=true;
      button.classList.add('dragging');
      const target=hit(e);
      for(const item of preview.children)item.classList.toggle('dropTarget',item===target&&item!==button);
    };
    button.onpointercancel=button.onlostpointercapture=reset;
    button.onpointerup=e=>{
      if(!drag?.moved)return reset();
      const target=hit(e);
      reset();
      // Suppress the compatibility click following a drag, including a
      // release over the original chip or outside the rail.
      const click=button.onclick;
      button.onclick=null;setTimeout(()=>button.onclick=click,0);
      if(target)move(k,model.keys.indexOf(target.dataset.code));
    };
    return button;
  }
  get('pinRight').append(icon('right'));
  get('pinLeft').onclick=()=>move(selection,model.keys.indexOf(selection)-1);
  get('pinRight').onclick=()=>move(selection,model.keys.indexOf(selection)+1);
  get('unpin').onclick=()=>toggle(selection);
  get('undoKey').onclick=()=>{redo.push(model.keys);apply(undo.pop())};
  get('redoKey').onclick=()=>{undo.push(model.keys);apply(redo.pop())};

  // Custom entries are inline rows, including their edit fields. Switching
  // categories leaves unfinished text and the expanded state intact.
  function customRow(item,expanded=false){
    const row=node('div','','customRow'),head=node('div','','prefLine');
    const pin=chip(item.id,()=>toggle(item.id));
    const grid=node('div','','keyGrid');grid.append(pin);
    const detail=node('span','','clip');
    const fields=node('div','','customFields');
    const edit=btn('编辑按键',()=>expand(fields.hidden),'rename');
    head.append(grid,detail,edit);
    function field(labelText,input){
      const label=node('label',labelText);
      label.append(input);fields.append(label);return input;
    }
    const title=field('按键名称',node('input'));title.maxLength=12;title.value=item.label;
    title.placeholder='如「中断」';title.required=true;
    const code=field('按键或文本',node('select'));
    code.add(new Option('文字模板',''));
    for(const k of codes)code.add(new Option(labels[k]||k.replace(/^(Key|Digit)/,''),k));
    code.value=item.code;
    const text=field('模板内容',node('textarea'));
    text.value=item.text;text.placeholder='使用时填入输入框';text.maxLength=4096;text.rows=3;
    const flags=node('div','','keyGrid');
    const modGroup=node('div','','modifierOptions');modGroup.append(node('span','组合键'),flags);
    modifiers.forEach((k,i)=>{
      const b=btn(basic[k],()=>{item.mods[i]=!item.mods[i];update()});
      b.textContent=basic[k];flags.append(b);
    });
    const remove=btn('删除按键',()=>{
      model.custom=model.custom.filter(c=>c!==item);
      model.keys=model.keys.filter(k=>k!==item.id);
      // A pin history entry cannot resurrect a deleted definition.
      undo.length=redo.length=0;
      row.remove();drawPins();changed();
    },'trash');
    remove.append('删除按键');remove.className='danger';
    fields.append(modGroup,remove);
    function update(){
      const label=name(item.id);
      pin.textContent=pin.title=label;pin.setAttribute('aria-label',label);
      edit.title='编辑 '+label;edit.setAttribute('aria-label',edit.title);
      const mods=modifiers.filter((_,i)=>item.mods[i]).map(k=>basic[k]);
      detail.textContent=item.code?[...mods,code.selectedOptions[0].textContent].join(' + '):'文字模板';
      for(const [i,b] of [...flags.children].entries())b.setAttribute('aria-pressed',String(!!item.mods[i]));
      text.parentElement.hidden=!!item.code;text.required=!item.code;modGroup.hidden=!item.code;
      const pinned=preview.children[model.keys.indexOf(item.id)];
      if(pinned){
        pinned.textContent=label;pinned.setAttribute('aria-label',label);
        pinned.title=label+' · 拖动排序，或点按后移动';
        if(selection===item.id)set('selectedKey',label);
      }
    }
    function expand(show){
      fields.hidden=!show;edit.setAttribute('aria-expanded',String(show));
      if(show&&row.isConnected)title.focus();
    }
    title.oninput=()=>{item.label=title.value;title.setCustomValidity('');update()};
    code.onchange=()=>{item.code=code.value;update()};
    text.oninput=()=>{item.text=text.value};
    row.append(head,fields);customList.append(row);
    update();expand(expanded);
  }
  get('addCustom').onclick=()=>{
    const item={id:'user-'+Date.now()+'-'+(++serial),label:'',code:'',text:'',mods:[false,false,false]};
    model.custom.push(item);modify([...model.keys,item.id]);
    customRow(item,true);drawPins();
  };
  return {
    load(next){
      model=next;undo.length=redo.length=0;selection=null;
      customList.replaceChildren();
      for(const item of model.custom)customRow(item);
      drawPins();
    },
    reset(){modify([...defaults])},
    validate(){
      for(const [i,item] of model.custom.entries()){
        if(item.label.trim()&&(item.code||item.text))continue;
        const row=customList.children[i];
        if(row.querySelector('.customFields').hidden)row.querySelector('[aria-expanded]').click();
        const input=row.querySelector(!item.label.trim()?'input':'textarea');
        if(!item.label.trim())input.setCustomValidity('请填写按键名称');
        input.focus();input.reportValidity();return false;
      }
      return true;
    }
  };
}
