'use strict';
// Ensure the dashboard always uses the exact admin.css theme/layout even if an
// older running server instance injects ui-theme.css or admin-session.js.
function stripInjectedDemoChrome(){
  document.querySelectorAll('link[href="/ui-theme.css"],link[href="/admin-session.css"],script[src="/admin-session.js"],.admin-workspace-link').forEach(node=>node.remove());
}
stripInjectedDemoChrome();
const injectedChromeObserver=new MutationObserver(stripInjectedDemoChrome);
injectedChromeObserver.observe(document.documentElement,{childList:true,subtree:true});
document.addEventListener('DOMContentLoaded',stripInjectedDemoChrome,{once:true});
window.addEventListener('load',()=>{stripInjectedDemoChrome();injectedChromeObserver.disconnect();},{once:true});

const $=id=>document.getElementById(id);
let accountUsername='Admin',accountEmail='',accountRole='admin';
let csrf='',data={readers:[],keys:[],orders:[],billing:{}};
const titles={
  overview:['Overview','Dashboard','Connect your clients’ EPUB readers. Manage their keys. Make room for everyone.'],
  websites:['EPUB Reader Accessibility','EPUB Reader Accessibility','Register and manage the EPUB readers connected to your accessibility toolkit.'],
  keys:['API keys','API keys','Generate, install and manage domain-restricted EPUB Reader Accessibility keys.'],
  billing:['Billing & payments','Billing & payments','Activate EPUB Reader Accessibility access through a verified Razorpay payment.'],
  integration:['Installation','Installation','Bring pluga11y to an EPUB reader with a single embed code.'],
};
function notice(message,error=false){$('notice').textContent=message;$('notice').classList.toggle('error',error);$('notice').hidden=false;}
function view(name){
  if(!titles[name])name='overview';
  document.querySelectorAll('[data-page]').forEach(section=>section.hidden=section.dataset.page!==name);
  document.querySelectorAll('.nav-item').forEach(button=>{button.classList.toggle('active',button.dataset.view===name);if(button.dataset.view===name)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});
  document.body.dataset.adminView=name;
  $('current-view').textContent=titles[name][0];
  if(name==='overview')$('page-title').textContent=`Welcome back, ${accountUsername}!`;else $('page-title').textContent=titles[name][1];
  $('page-description').textContent=titles[name][2];
  history.replaceState(null,'','#'+(name==='websites'?'pdf-epub':name));
}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>view(button.dataset.view)));
$('new-reader').addEventListener('click',()=>{view('websites');$('reader-name').focus();});
async function api(route,input){
  const response=await fetch('/api/platform/pdf-epub/'+route,{method:input?'POST':'GET',credentials:'same-origin',headers:input?{'Content-Type':'application/json','X-CSRF-Token':csrf}:{},body:input?JSON.stringify(input):undefined});
  if(response.status===401){location.replace('/login');throw Error('Sign in to continue.');}
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Request failed.');
  return result;
}
const date=value=>value?new Date(value).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}):'—';
const money=value=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2}).format(value/100);
const readerById=id=>data.readers.find(item=>item.id===id);
function el(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}
function badge(text,kind=''){return el('span',text,'chip '+kind);}
function empty(container,title,description){const block=el('div',undefined,'empty');block.append(el('span','◎'),el('strong',title),el('p',description));container.replaceChildren(block);}
function table(container,headings,rows){const wrap=el('div',undefined,'table-wrap'),tbl=el('table'),thead=el('thead'),tr=el('tr');headings.forEach(text=>tr.append(el('th',text)));thead.append(tr);const tbody=el('tbody');rows.forEach(cells=>{const row=el('tr');cells.forEach(content=>{const cell=el('td');cell.append(typeof content==='string'?document.createTextNode(content):content);row.append(cell);});tbody.append(row);});tbl.append(thead,tbody);wrap.append(tbl);container.replaceChildren(wrap);}
function action(text,fn,className='secondary'){const button=el('button',text,'button '+className);button.type='button';button.addEventListener('click',fn);return button;}
function nameCell(reader){const node=el('div');node.append(el('strong',reader?.name||'EPUB Reader Accessibility'),el('small',reader?.origin||''));return node;}
function overviewIcon(type){
  const shapes={
    doc:['M12 7v14','M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3Z'],
    key:['M15.5 3a5.5 5.5 0 0 0-5.1 7.6L3 18v3h3v-3h3v-3l3.4-3.4A5.5 5.5 0 1 0 15.5 3Z','M16 7h.01'],
    card:['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','M3 9h18M7 15h4'],
    spark:['m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z'],
  };
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.9','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);
  shapes[type].forEach(d=>{const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',d);svg.append(path);});return svg;
}
document.querySelectorAll('[data-page="overview"] .stats article').forEach((card,index)=>{const icon=el('span',undefined,'overview-stat-icon');icon.append(overviewIcon(['doc','key','card','spark'][index]));card.prepend(icon);});
function readersTable(container,overview=false){
  if(!data.readers.length)return empty(container,'Your first connection starts here.','Add an EPUB reader, generate its key, then install the widget.');
  const rows=data.readers.slice(0,overview?4:undefined).map(reader=>{
    const name=nameCell(reader);
    if(overview){name.className='overview-site-name';const icon=el('span',undefined,'site-link-icon');icon.append(overviewIcon('doc'));name.prepend(icon);}
    const cells=[name,badge(reader.active?'Active':'Not activated',reader.active?'good':''),date(reader.paidUntil)];
    if(overview)cells.push(el('span',reader.active?'Active':'Inactive','site-status '+(reader.active?'is-active':'')));
    cells.push(action(reader.active?'Generate key':'Activate',()=>{view(reader.active?'keys':'billing');$(reader.active?'key-reader':'payment-reader').value=reader.id;}));
    return cells;
  });
  table(container,overview?['EPUB Reader Accessibility','Access','Paid until','Status','Actions']:['EPUB Reader Accessibility','Access','Paid until','Actions'],rows);
}
function render(){
  $('stat-readers').textContent=data.readers.length;
  $('stat-keys').textContent=data.keys.filter(key=>!key.revokedAt&&(key.mode==='test'||readerById(key.readerId)?.active)).length;
  $('stat-paid').textContent=data.readers.filter(reader=>reader.paidUntil>Date.now()).length;
  $('reader-count').textContent=`${data.readers.length} ${data.readers.length===1?'reader':'readers'}`;
  readersTable($('overview-readers'),true);
  readersTable($('reader-list'));
  for(const name of ['key-reader','payment-reader']){
    const select=$(name),previous=select.value;select.replaceChildren();
    if(!data.readers.length){const option=el('option','Register a EPUB reader first');option.value='';select.append(option);}
    data.readers.forEach(reader=>{const option=el('option',`${reader.name} · ${reader.origin}`);option.value=reader.id;select.append(option);});
    if(data.readers.some(reader=>reader.id===previous))select.value=previous;
  }
  if(!data.keys.length)empty($('key-list'),'No EPUB keys yet.','Register an EPUB reader and generate a live key without payment, or a localhost test key.');
  else table($('key-list'),['EPUB Reader Accessibility','Key','Environment','Status','Actions'],data.keys.map((key,index)=>({key,index,state:key.revokedAt?'Revoked':key.mode==='live'&&!readerById(key.readerId)?.active?'Inactive':'Active'})).sort((a,b)=>({Active:0,Inactive:1,Revoked:2}[a.state]-{Active:0,Inactive:1,Revoked:2}[b.state])||Number(b.key.createdAt||0)-Number(a.key.createdAt||0)||a.index-b.index).map(({key,state})=>{const keyCell=el('div');keyCell.append(el('code',key.prefix),el('small',`Created ${new Date(key.createdAt).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}`));return [nameCell(readerById(key.readerId)),keyCell,badge(key.mode),badge(state,state==='Active'?'good':''),key.revokedAt?el('span','—'):action('Revoke',event=>revoke(key,event.currentTarget),'secondary revoke')];}));
  const bill=data.billing;
  $('plan-price').textContent=bill.amount?money(bill.amount):'Price not set';
  $('plan-duration').textContent=`per reader · ${bill.days||30} days · one-time payment`;
  $('price-amount').value=bill.amount?bill.amount/100:'';
  $('price-days').value=bill.days||30;
  $('billing-status').textContent=bill.configured?(bill.mode==='live'?'Live connected':'Test mode'):'Setup required';
  $('billing-status').className='chip '+(bill.configured?'good':'');
  $('pay-button').disabled=true;
  $('pay-button').textContent=bill.mode==='live'?'Pay with Razorpay ↗':'Open Razorpay test checkout ↗';
  $('checkout-hint').textContent='Live and localhost test EPUB keys can be generated without payment in testing mode.';
  $('webhook-url').textContent=location.origin+'/api/razorpay/webhook';
  if(!data.orders.length)empty($('payment-list'),'No payments yet.','Verified payment details will appear here after checkout.');
  else table($('payment-list'),['#','EPUB Reader Accessibility','Amount','Duration','Payment ID','Status','Date','Actions'],[...data.orders].reverse().map((order,index)=>[String(index+1),nameCell(readerById(order.readerId)),money(order.amount),`${order.days} days`,el('code',order.paymentId||order.id),badge(order.status==='paid'?'Successful':order.status==='test-paid'?'Test verified':`${order.mode} · ${order.status}`,order.status==='paid'||order.status==='test-paid'?'good':''),new Date(order.paidAt||order.createdAt).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}),action('View',()=>showPaymentDetails(order))]));
}
async function refresh(){data=await api('overview');render();updateTestReader();}
async function submitting(form,operation){const button=form.querySelector('[type=submit]');button.disabled=true;try{await operation();}catch(error){notice(error.message,true);}finally{button.disabled=false;}}
$('site-form').addEventListener('submit',event=>{
  event.preventDefault();
  submitting(event.currentTarget,async()=>{
    const result=await api('readers',{name:$('reader-name').value,origin:$('reader-origin').value});
    $('site-form').reset();await refresh();
    $('key-reader').value=result.reader.id;$('payment-reader').value=result.reader.id;
    notice('EPUB Reader Accessibility registered. Generate a live key without payment, or a localhost test key.');
  });
});
function snippet(key){return `<script src="${location.origin}/embed.js" data-key="${key}" data-target="epub" async></script>`;}
function updateSnippet(){const key=$('embed-key').value.trim();$('embed-code').value=snippet(key||'YOUR_EPUB_KEY');updateTestReader();}
function updateTestReader(){
  const key=$('embed-key').value.trim(),valid=/^ae_(live|test)_[a-f0-9]{64}$/.test(key);
  const matches=valid?data.keys.filter(item=>!item.revokedAt&&key.startsWith(item.prefix.replace('…',''))):[];
  const reader=matches.length===1?readerById(matches[0].readerId):null,link=$('open-test-reader');
  link.setAttribute('aria-disabled',String(!reader));link.href=reader?reader.origin:'#';
  $('test-reader-hint').textContent=reader?reader.origin:'Enter a saved EPUB key to open its registered reader.';
}
$('open-test-reader').addEventListener('click',event=>{if(event.currentTarget.getAttribute('aria-disabled')==='true')event.preventDefault();});
async function copy(value){try{await navigator.clipboard.writeText(value);return true;}catch{return false;}}
$('copy-key').addEventListener('click',async()=>{const key=$('embed-key').value.trim();if(!/^ae_(live|test)_[a-f0-9]{64}$/.test(key))return notice('Paste a valid EPUB key first.',true);notice(await copy(key)?'EPUB key copied.':'Clipboard unavailable. Select and copy the key manually.');});
$('embed-key').addEventListener('input',updateSnippet);
$('copy-embed').addEventListener('click',async()=>{if(!/^ae_(live|test)_[a-f0-9]{64}$/.test($('embed-key').value.trim()))return notice('Paste a valid EPUB key first.',true);notice(await copy($('embed-code').value)?'Embed code copied.':'Clipboard unavailable. Select and copy the snippet manually.');});
$('key-form').addEventListener('submit',event=>{
  event.preventDefault();
  submitting(event.currentTarget,async()=>{
    const readerId=$('key-reader').value;
    if(!readerId)throw Error('No EPUB reader registered yet. Click "+ Add EPUB" to register one first.');
    const result=await api('keys',{readerId,mode:$('key-mode').value});
    $('generated-key').value=result.key.token;$('generated-snippet').value=snippet(result.key.token);$('embed-key').value=result.key.token;updateSnippet();$('key-copy-status').textContent='';
    await refresh();$('new-key-dialog').showModal();
  });
});
$('close-key').addEventListener('click',()=>$('new-key-dialog').close());
$('new-key-dialog').addEventListener('close',()=>{$('generated-key').value='';$('generated-snippet').value='';});
$('copy-generated').addEventListener('click',async()=>{$('key-copy-status').textContent=await copy($('generated-snippet').value)?'Copied. Save the snippet in your reader source.':'Select and copy the snippet manually.';});
let pendingRevoke=null,revokeInFlight=false,revokeOpener=null;
const revokeDialog=$('revoke-key-dialog');
function revoke(key,opener){
  if(revokeInFlight||revokeDialog.open)return;
  pendingRevoke=key;revokeOpener=opener||document.activeElement;
  $('revoke-key-reader').textContent=readerById(key.readerId)?.name||'EPUB Reader Accessibility';
  $('revoke-key-prefix').textContent=key.prefix;
  $('revoke-key-error').textContent='';$('revoke-key-error').hidden=true;
  revokeDialog.showModal();
}
function revokeBusy(busy){
  revokeInFlight=busy;revokeDialog.setAttribute('aria-busy',String(busy));
  for(const id of ['revoke-key-yes','revoke-key-no','revoke-key-close'])$(id).disabled=busy;
  $('revoke-key-yes').textContent=busy?'Revoking…':'Yes, revoke';
}
for(const id of ['revoke-key-no','revoke-key-close'])$(id).addEventListener('click',()=>{if(!revokeInFlight)revokeDialog.close();});
revokeDialog.addEventListener('cancel',event=>{if(revokeInFlight)event.preventDefault();});
revokeDialog.addEventListener('close',()=>{
  pendingRevoke=null;$('revoke-key-error').hidden=true;
  if(revokeOpener?.isConnected)revokeOpener.focus({preventScroll:true});revokeOpener=null;
});
$('revoke-key-form').addEventListener('submit',async event=>{
  event.preventDefault();if(!pendingRevoke||revokeInFlight)return;
  const key=pendingRevoke;let revoked=false;revokeBusy(true);$('revoke-key-error').hidden=true;
  try{
    await api('keys/revoke',{id:key.id});revoked=true;revokeDialog.close();
    await refresh();notice('Key revoked. It will no longer load the widget on new page loads.');
  }catch(error){
    if(revoked)notice('Key revoked, but the list could not refresh. Reload the workspace to see the updated status.',true);
    else{$('revoke-key-error').textContent=error.message;$('revoke-key-error').hidden=false;}
  }finally{revokeBusy(false);}
});
$('price-form').addEventListener('submit',event=>{
  event.preventDefault();
  submitting(event.currentTarget,async()=>{
    await api('config',{amount:Math.round(Number($('price-amount').value)*100),days:Number($('price-days').value)});
    await refresh();notice('EPUB Reader Accessibility access pricing saved.');
  });
});
function showPaymentDetails(order){
  const details=$('payment-details');details.replaceChildren();
  const fields={'EPUB Reader Accessibility':readerById(order.readerId)?.origin||'EPUB Reader Accessibility','Order ID':order.id,'Payment ID':order.paymentId||'Pending','Amount':money(order.amount),'Access duration':order.days+' days','Environment':order.mode,'Status':order.status,'Created':new Date(order.createdAt).toLocaleString(),'Verified':order.paidAt?new Date(order.paidAt).toLocaleString():'Not verified'};
  for(const [name,value] of Object.entries(fields))details.append(el('dt',name),el('dd',value));
  $('payment-details-dialog').showModal();
}
$('close-payment-details').addEventListener('click',()=>$('payment-details-dialog').close());
$('logout').addEventListener('click',async()=>{try{const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',headers:{'X-CSRF-Token':csrf}});if(!response.ok)throw Error('Logout failed. Retry.');location.replace('/login');}catch(error){notice(error.message,true);}});
async function start(){
  try{
    const response=await fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'});
    if(!response.ok){location.replace('/login');return;}
    const account=await response.json();
    csrf=account.csrf;accountRole=account.role||'admin';accountEmail=account.email||'';accountUsername=account.email||account.username;
    document.body.dataset.accountRole=accountRole;
    document.querySelectorAll('[data-admin-only]').forEach(node=>node.hidden=accountRole!=='admin');
    $('account-name').replaceChildren(document.createTextNode(accountUsername),el('small',accountRole==='admin'?'Platform administrator':'Client workspace'));
    await refresh();updateSnippet();
    const initial=location.hash.slice(1);
    view(initial==='pdf-epub'?'websites':initial||'overview');
  }catch(error){notice('Workspace could not load. '+error.message,true);}
}
start();
