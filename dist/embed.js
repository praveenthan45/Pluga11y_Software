(() => {
  'use strict';
  const script=document.currentScript;
  const key=script?.dataset.key;
  const requestedTarget=script?.dataset.target||'';
  const contentRoot=script?.dataset.contentRoot||'';
  if(!script?.src||!key||window.__accessEaseEmbedLoading||document.getElementById('accessease-widget'))return;
  const base=new URL('.',script.src);
  window.__accessEaseEmbedLoading=true;
  // Download public assets during validation; execute the widget only after approval.
  const hints=[];
  for(const [file,as] of [['widget.js','script'],['accessibility-badge.png?v=20261106-compact','image']]){
    const hint=document.createElement('link');hint.rel='preload';hint.as=as;
    hint.href=new URL(file,base).href;hint.fetchPriority='low';document.head.append(hint);hints.push(hint);
  }
  const cleanup=()=>hints.forEach(hint=>hint.remove());
  function validateKey(){
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
    return fetch(new URL('api/widget/validate',base),{mode:'cors',credentials:'omit',signal:controller.signal,headers:{'X-AccessEase-Key':key}}).then(async response=>{
      if(!response.ok)throw Error('Website key is invalid or revoked.');
      const result=await response.json();if(!result.ok)throw Error('Website validation failed.');
      return result;
    }).finally(()=>clearTimeout(timeout));
  }
  function configureContext({target:serverTarget,runtimeToken,expiresIn}){
    const isPdfEpub=serverTarget==='epub'||serverTarget==='pdf-epub'||requestedTarget==='pdf-epub'||requestedTarget==='pdf'||requestedTarget==='epub';
    if(!isPdfEpub)return;
    const context='epub';
    const existing=window.AccessEaseConfig||{};
    const next={...existing,context};
    if(contentRoot&&!next.contentRootSelector){
      next.contentRootSelector=contentRoot;
      next.assist={...(existing.assist||{}),contentRoot,visualTarget:'contentRoot',visualAffectsToolbar:false};
    }
    if(!next.altTextProxy){
      const proxy={
        endpoint:new URL('api/alt-text/generate',base).href,
        runtimeToken:runtimeToken||'',
        apiKey:runtimeToken?'':key,
        expiresAt:runtimeToken&&expiresIn?Date.now()+expiresIn*1000:0,
      };
      let renewal;
      if(runtimeToken)proxy.refreshRuntimeToken=()=>{
        renewal??=validateKey().then(result=>{
          if(!result.runtimeToken)throw Error('EPUB reader authorization was not renewed.');
          proxy.runtimeToken=result.runtimeToken;
          proxy.expiresAt=result.expiresIn?Date.now()+result.expiresIn*1000:0;
        }).finally(()=>{renewal=undefined;});
        return renewal;
      };
      next.altTextProxy=proxy;
    }
    window.AccessEaseConfig=next;
  }
  function load(validation){
    configureContext(validation);
    const widget=document.createElement('script');widget.src=new URL('widget.js',base).href;widget.async=true;
    widget.onload=cleanup;
    widget.onerror=()=>{cleanup();window.__accessEaseEmbedLoading=false;console.warn('pluga11y: widget could not load.');};
    document.head.append(widget);
  }
  validateKey().then(result=>{
    if(document.body)load(result);else document.addEventListener('DOMContentLoaded',()=>load(result),{once:true});
  }).catch(()=>{cleanup();window.__accessEaseEmbedLoading=false;console.warn('pluga11y: check the registered website origin and website key.');});
})();
