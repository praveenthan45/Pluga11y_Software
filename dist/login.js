const $=id=>document.getElementById(id);
const login=$('admin-login'),password=$('admin-password'),passwordToggle=$('password-toggle'),widgetTarget=$('widget-target'),widgetField=$('widget-target-field');
passwordToggle.addEventListener('click',()=>{const visible=password.type==='password';password.type=visible?'text':'password';passwordToggle.textContent=visible?'Hide':'Show';passwordToggle.setAttribute('aria-label',visible?'Hide password':'Show password');passwordToggle.setAttribute('aria-pressed',String(visible));});
if(widgetTarget&&widgetField){
  const options=[...widgetTarget.options];
  const trigger=document.createElement('button');
  trigger.type='button';
  trigger.className='custom-select-trigger';
  trigger.setAttribute('role','combobox');
  trigger.setAttribute('aria-haspopup','listbox');
  trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-controls','widget-target-menu');
  trigger.setAttribute('aria-labelledby','widget-target-label widget-target-value');
  const valueSpan=document.createElement('span');
  valueSpan.id='widget-target-value';
  valueSpan.className='custom-select-value';
  valueSpan.textContent=options[widgetTarget.selectedIndex]?.textContent||'';
  const chevron=document.createElementNS('http://www.w3.org/2000/svg','svg');
  chevron.setAttribute('class','select-chevron');
  chevron.setAttribute('aria-hidden','true');
  chevron.setAttribute('viewBox','0 0 24 24');
  chevron.setAttribute('fill','none');
  chevron.setAttribute('stroke','currentColor');
  chevron.setAttribute('stroke-width','2');
  chevron.setAttribute('stroke-linecap','round');
  chevron.setAttribute('stroke-linejoin','round');
  const chevronPath=document.createElementNS(chevron.namespaceURI,'path');
  chevronPath.setAttribute('d','m6 9 6 6 6-6');
  chevron.append(chevronPath);
  trigger.append(valueSpan,chevron);

  const menu=document.createElement('div');
  menu.id='widget-target-menu';
  menu.className='custom-select-menu';
  menu.setAttribute('role','listbox');
  menu.setAttribute('aria-labelledby','widget-target-label');

  const items=options.map((opt,index)=>{
    const item=document.createElement('button');
    item.type='button';
    item.className='custom-select-option';
    item.setAttribute('role','option');
    item.dataset.value=opt.value;
    item.tabIndex=-1;
    item.setAttribute('aria-selected',String(index===widgetTarget.selectedIndex));
    const text=document.createElement('span');
    text.textContent=opt.textContent;
    const check=document.createElementNS('http://www.w3.org/2000/svg','svg');
    check.setAttribute('class','custom-select-check');
    check.setAttribute('aria-hidden','true');
    check.setAttribute('viewBox','0 0 24 24');
    check.setAttribute('fill','none');
    check.setAttribute('stroke','currentColor');
    check.setAttribute('stroke-width','2.5');
    check.setAttribute('stroke-linecap','round');
    check.setAttribute('stroke-linejoin','round');
    const checkPath=document.createElementNS(check.namespaceURI,'path');
    checkPath.setAttribute('d','m5 12 4.5 4.5L19 7');
    check.append(checkPath);
    item.append(text,check);
    item.addEventListener('click',()=>{selectValue(opt.value);closeMenu();trigger.focus();});
    menu.append(item);
    return item;
  });

  function syncSelection(){
    const selected=widgetTarget.value;
    const match=options.find(opt=>opt.value===selected)||options[0];
    valueSpan.textContent=match.textContent;
    items.forEach(item=>item.setAttribute('aria-selected',String(item.dataset.value===match.value)));
  }
  function selectValue(value){
    if(widgetTarget.value===value)return;
    widgetTarget.value=value;
    widgetTarget.dispatchEvent(new Event('change',{bubbles:true}));
    syncSelection();
  }
  function openMenu(){
    menu.classList.add('is-open');
    trigger.setAttribute('aria-expanded','true');
    const active=items.find(item=>item.dataset.value===widgetTarget.value)||items[0];
    active?.focus({preventScroll:true});
  }
  function closeMenu(){
    menu.classList.remove('is-open');
    trigger.setAttribute('aria-expanded','false');
  }
  trigger.addEventListener('click',()=>menu.classList.contains('is-open')?closeMenu():openMenu());
  trigger.addEventListener('keydown',event=>{
    if(['ArrowDown','ArrowUp','Enter',' '].includes(event.key)){event.preventDefault();openMenu();}
  });
  menu.addEventListener('keydown',event=>{
    const currentIndex=items.indexOf(document.activeElement);
    if(event.key==='Escape'){event.preventDefault();closeMenu();trigger.focus();return;}
    if(event.key==='Tab'){closeMenu();return;}
    let next=currentIndex;
    if(event.key==='ArrowDown')next=(currentIndex+1)%items.length;
    else if(event.key==='ArrowUp')next=(currentIndex-1+items.length)%items.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=items.length-1;
    else return;
    event.preventDefault();
    items[next]?.focus({preventScroll:true});
  });
  document.addEventListener('pointerdown',event=>{if(!widgetField.contains(event.target))closeMenu();});
  widgetField.addEventListener('focusout',event=>{if(event.relatedTarget&&!widgetField.contains(event.relatedTarget))closeMenu();});
  widgetTarget.addEventListener('change',syncSelection);
  widgetTarget.hidden=true;
  widgetField.classList.add('is-enhanced');
  widgetField.append(trigger,menu);
}
login.addEventListener('submit',async event=>{
  event.preventDefault();if(!login.reportValidity())return;
  const submit=login.querySelector('[type=submit]');submit.disabled=true;$('login-error').hidden=true;$('login-status').textContent='Signing in…';
  try{const response=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:login.elements.identifier.value,password:password.value})});const result=await response.json();password.value='';if(!response.ok)throw new Error(result.error||'Unable to sign in.');const destination=widgetTarget?.value==='epub'?'/pdf-epub-admin.html':'/admin';$('login-status').textContent='Signed in. Opening your workspace…';location.replace(destination);}
  catch(failure){$('login-error').textContent=failure.message;$('login-error').hidden=false;$('login-status').textContent='';password.focus();}
  finally{submit.disabled=false;}
});
