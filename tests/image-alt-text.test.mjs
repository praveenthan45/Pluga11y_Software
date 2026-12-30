import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {showImageAltText} from '../integration/imageAltText.js';
import {directEpubDescription} from '../server/epubDescription.mjs';

test('EPUB descriptions remove illustration titles and preserve meaningful image text',()=>{
  const examples=[
    ['Illustration titled “Brother and Sister,” depicting two children reading together.', 'Two children reading together.'],
    ["An illustration titled 'A Child's Book' shows two children by a fire.", 'Two children by a fire.'],
    ['Illustration titled Brother and Sister features a girl holding a book.', 'A girl holding a book.'],
    ['Alt text: This picture shows a red door beside a window.', 'A red door beside a window.'],
    ['Illustration titled "Brother and Sister"', ''],
    ['A blue sign reads “OPEN 9 AM – 5 PM”.', 'A blue sign reads “OPEN 9 AM – 5 PM”.'],
  ];
  for(const [input, expected] of examples) assert.equal(directEpubDescription(input),expected);
});

test('generated and cached descriptions display only the image description',async()=>{
  const dom=new JSDOM('<main><img src="data:image/png;base64,dGVzdC1kZXNjcmlwdGlvbg==" style="opacity:1"></main>',{pretendToBeVisual:true,url:'http://localhost'});
  const {window}=dom,doc=window.document;
  window.AccessEaseConfig={generateEpubAltText:true,altTextProxy:{endpoint:'/describe',apiKey:'test-key'}};
  let requests=0;
  window.fetch=async()=>{requests++;return {ok:true,status:200,json:async()=>({alt:'Illustration titled "The Toy" shows a woman holding a stuffed animal.'})};};
  window.HTMLElement.prototype.getClientRects=()=>[{}];
  window.HTMLElement.prototype.getBoundingClientRect=()=>({left:20,top:20,right:320,bottom:320,width:300,height:300});
  try{
    for(let run=0;run<2;run++){
      const stop=showImageAltText({document:doc,context:'epub',contentRoot:doc.querySelector('main')});
      try{
        for(let retry=0;retry<20&&!doc.querySelector('[data-alt-status="ai"]');retry++)await new Promise(resolve=>setTimeout(resolve,5));
        assert.equal(doc.querySelector('[data-alt-status="ai"]').textContent,'A woman holding a stuffed animal.');
      }finally{stop();}
    }
    assert.equal(requests,1,'second display uses the cached description');
  }finally{window.close();}
});

test('changing the image discards its previous description and ignores late responses',async()=>{
  const dom=new JSDOM('<main><img src="data:image/png;base64,Zmlyc3QtaWxsdXN0cmF0aW9u" style="opacity:1"></main>',{pretendToBeVisual:true,url:'http://localhost'});
  const {window}=dom,doc=window.document;
  window.AccessEaseConfig={generateEpubAltText:true,altTextProxy:{endpoint:'/describe',apiKey:'test-key'}};
  const jobs=[];
  window.fetch=async(url,options)=>new Promise(resolve=>jobs.push({data:JSON.parse(options.body).data,signal:options.signal,resolve}));
  window.HTMLElement.prototype.getClientRects=()=>[{}];
  window.HTMLElement.prototype.getBoundingClientRect=()=>({left:20,top:20,right:320,bottom:320,width:300,height:300});
  const stop=showImageAltText({document:doc,context:'epub',contentRoot:doc.querySelector('main')});
  const wait=async check=>{
    for(let retry=0;retry<50&&!check();retry++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.ok(check());
  };
  try{
    await wait(()=>jobs.length===1);
    doc.querySelector('img').src='data:image/png;base64,c2Vjb25kLWlsbHVzdHJhdGlvbg==';
    await wait(()=>jobs.length===2);
    assert.notEqual(jobs[0].data,jobs[1].data);
    assert.equal(jobs[0].signal.aborted, true);
    jobs[1].resolve({ok:true,status:200,json:async()=>({alt:'A seated woman and a standing child beside a fireplace.'})});
    await wait(()=>doc.querySelector('[data-alt-status="ai"]'));
    jobs[0].resolve({ok:true,status:200,json:async()=>({alt:'Description of the previous illustration.'})});
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(doc.querySelector('[data-alt-status="ai"]').textContent,'A seated woman and a standing child beside a fireplace.');
    assert.equal(doc.querySelector('img').getAttribute('aria-label'),'A seated woman and a standing child beside a fireplace.');
  }finally{stop();window.close();}
});

test('turning to a prepared EPUB image reuses its in-flight description', async () => {
  const dom = new JSDOM('<main><p>A page of text</p></main>', { pretendToBeVisual: true, url: 'http://localhost' });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  const next = doc.createElement('template');
  next.innerHTML = '<img alt="Figure illustrating Chapter 1 (page 12)" src="data:image/png;base64,cHJlcGFyZWQtaWxsdXN0cmF0aW9u">';
  const requests = [];
  let resolveCaption;
  let turn;
  window.Pluga11yReader = {
    getDocumentState: () => ({ kind: 'epub' }),
    getNextEpubPageContent: () => turn ? null : next.content,
  };
  window.fetch = async (url, options) => {
    if (url === '/api/auth/session') return { ok: true, json: async () => ({ csrf: 'test' }) };
    requests.push({ payload: JSON.parse(options.body), signal: options.signal });
    return new Promise(resolve => { resolveCaption = resolve; });
  };
  const waitFor = async predicate => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(predicate());
  };
  const stop = showImageAltText({ document: doc, contentRoot: main, context: 'epub' });
  try {
    await waitFor(() => requests.length === 1);
    assert.equal(requests[0].payload.prefetch, true);
    turn = true;
    main.replaceChildren(next.content.cloneNode(true));
    main.dispatchEvent(new window.Event('epubpagechange'));
    assert.equal(requests[0].signal.aborted, false);
    resolveCaption({ ok: true, status: 200, json: async () => ({ alt: 'Illustration titled “The Goose” depicts a goose on a path.' }) });
    await waitFor(() => doc.querySelector('[data-alt-status="ai"]'));
    assert.equal(requests.length, 1);
    assert.equal(main.querySelector('img').getAttribute('aria-label'), 'A goose on a path.');
  } finally {
    stop();
    window.close();
  }
});

test('EPUB can retry after a deployed caption endpoint returns a website page', async () => {
  const dom = new JSDOM('<div id="widget"></div><main><img src="data:image/png;base64,cHJveHktcm91dGluZw=="></main>', {
    pretendToBeVisual: true, url: 'https://reader.example',
  });
  const { window } = dom;
  const doc = window.document;
  const host = doc.getElementById('widget');
  const main = doc.querySelector('main');
  const calls = [];
  const messages = [];
  let repaired = false;
  window.fetch = async (url, options) => {
    calls.push(url);
    if (url === '/api/auth/session') {
      return repaired ? Response.json({ csrf: 'test' }) : new Response('<html>Home</html>', {
        headers: { 'Content-Type': 'text/html' },
      });
    }
    assert.equal(options.headers['X-CSRF-Token'], 'test');
    return Response.json({ alt: 'Two children walk beside a garden fence.' });
  };
  const stop = showImageAltText({ document: doc, context: 'epub', contentRoot: main, host, onStatus: text => messages.push(text) });
  const waitFor = async predicate => {
    for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(predicate());
  };
  try {
    await waitFor(() => messages.some(text => text.includes('API is missing')));
    assert.deepEqual(calls, ['/api/auth/session']);
    repaired = true;
    host.dispatchEvent(new window.Event('accessease:retry-image-descriptions'));
    await waitFor(() => main.querySelector('img').getAttribute('aria-label')?.includes('garden fence'));
    assert.deepEqual(calls, ['/api/auth/session', '/api/auth/session', '/api/alt-text/generate']);
  } finally {
    stop();
    window.close();
  }
});

test('the integrated EPUB reader preserves publisher descriptions and labels generated descriptions separately', async () => {
  const dom = new JSDOM(`<main lang="ta">
    <img id="authored" alt="தமிழ் விளக்கம். Illustration titled ‘Garden’." src="data:image/png;base64,cHVibGlzaGVk">
    <img id="decorative" alt="" src="data:image/png;base64,ZGVjb3JhdGl2ZQ==">
    <img id="missing" src="data:image/png;base64,dmVoaWNsZQ==">
  </main>`, { pretendToBeVisual: true, url: 'https://reader.example' });
  const { window } = dom;
  const doc = window.document;
  window.AccessEaseConfig = { preserveEpubAltText: true, altTextProxy: { endpoint: '/describe', apiKey: 'test-key' } };
  const requests = [];
  window.fetch = async (_url, { body }) => {
    requests.push(JSON.parse(body).data);
    return Response.json({ alt: 'A bus stops at the entrance.' });
  };
  const stop = showImageAltText({ document: doc, context: 'epub', contentRoot: doc.querySelector('main') });
  try {
    for (let attempt = 0; attempt < 100 && !doc.querySelector('[data-description-source="generated"]'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(requests, ['dmVoaWNsZQ==']);
    assert.equal(doc.querySelector('[data-description-source="alt"]').textContent, doc.getElementById('authored').alt);
    assert.equal(doc.getElementById('missing').getAttribute('aria-label'), 'Generated description: A bus stops at the entrance.');
    assert.equal(doc.getElementById('decorative').hasAttribute('aria-label'), false);
    stop();
    assert.equal(doc.getElementById('missing').hasAttribute('aria-label'), false);
    assert.equal(doc.getElementById('authored').alt, 'தமிழ் விளக்கம். Illustration titled ‘Garden’.');
  } finally { stop(); window.close(); }
});

test('the API-key widget skips offscreen EPUB images and cancels work when the visible page changes', async () => {
  const dom = new JSDOM('<main><img src="data:image/png;base64,cGFnZS0x"><img src="data:image/png;base64,cGFnZS0y"></main>', {
    pretendToBeVisual: true, url: 'https://reader.example',
  });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  const [first, second] = main.querySelectorAll('img');
  const requests = [];
  let reportVisibility;
  window.IntersectionObserver = class {
    constructor(callback) { reportVisibility = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.AccessEaseConfig = { generateEpubAltText: true, altTextProxy: { endpoint: 'https://widget.example/describe', apiKey: 'reader-key' } };
  window.fetch = async (_url, { headers, signal, body }) => new Promise(resolve => {
    requests.push({ headers, signal, payload: JSON.parse(body), resolve });
  });
  const waitFor = async predicate => {
    for (let i = 0; i < 50 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(predicate());
  };
  const stop = showImageAltText({ document: doc, contentRoot: main, context: 'epub' });
  try {
    assert.equal(requests.length, 0);
    reportVisibility([{ target: first, isIntersecting: true }, { target: second, isIntersecting: false }]);
    await waitFor(() => requests.length === 1);
    assert.equal(requests[0].payload.data, 'cGFnZS0x');
    assert.equal(requests[0].payload.documentType, 'epub');
    reportVisibility([{ target: first, isIntersecting: false }, { target: second, isIntersecting: true }]);
    await waitFor(() => requests.length === 2);
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(requests[1].headers['X-AccessEase-Key'], 'reader-key');
    assert.equal(requests[1].payload.data, 'cGFnZS0y');
    requests[1].resolve({ ok: true, status: 200, json: async () => ({ alt: 'A boat at a dock.' }) });
    await waitFor(() => second.getAttribute('aria-label') === 'A boat at a dock.');
  } finally {
    stop();
    window.close();
  }
});

test('EPUB illustrations with a shared title get distinct descriptions while retaining their authored alt text', async () => {
  const dom = new JSDOM(`<main>
    <p id="credit">Illustrated edition</p>
    <img id="road" alt="The Orphans" aria-describedby="credit" src="data:image/png;base64,dGh1bWJuYWls" data-epub-alt-src="data:image/png;base64,b3JwaGFucy1yb2Fk">
    <img id="hearth" alt="The Orphans" src="data:image/png;base64,b3JwaGFucy1oZWFydGg=">
    <img id="authored" alt="A girl in a red dress bows beside a seated woman near a fireplace." src="data:image/png;base64,YXV0aG9yZWQ=">
    <img alt="" role="presentation" src="data:image/png;base64,ZGVjb3JhdGlvbg==">
  </main>`, { pretendToBeVisual: true, url: 'http://localhost' });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  const road = doc.getElementById('road');
  const hearth = doc.getElementById('hearth');
  const descriptions = new Map([
    ['b3JwaGFucy1yb2Fk', 'Two children walk hand in hand, with a goose beside them.'],
    ['b3JwaGFucy1oZWFydGg=', 'A child bows to a woman seated by the fireplace.'],
    ['YXV0aG9yZWQ=', 'A girl in red bows to a seated woman beside a hearth.'],
  ]);
  const requested = [];
  window.AccessEaseConfig = { generateEpubAltText: true, altTextProxy: { endpoint: '/describe', apiKey: 'test-key' } };
  window.fetch = async (_url, options) => {
    const { data } = JSON.parse(options.body);
    requested.push(data);
    return { ok: true, status: 200, json: async () => ({ alt: descriptions.get(data) }) };
  };
  const stop = showImageAltText({ document: doc, context: 'epub', contentRoot: main });
  try {
    for (let retry = 0; retry < 50 && doc.querySelectorAll('[data-alt-status="ai"]').length < 3; retry++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(new Set(requested), new Set(descriptions.keys()));
    assert.equal(requested.length, 3);
    assert.equal(road.getAttribute('alt'), 'The Orphans');
    assert.equal(road.getAttribute('src'), 'data:image/png;base64,dGh1bWJuYWls');
    assert.equal(hearth.getAttribute('alt'), 'The Orphans');
    const [credit, roadDescription] = road.getAttribute('aria-describedby').split(' ');
    assert.equal(credit, 'credit');
    assert.equal(doc.getElementById(roadDescription).textContent, descriptions.get('b3JwaGFucy1yb2Fk'));
    assert.equal(doc.getElementById(hearth.getAttribute('aria-describedby')).textContent, descriptions.get('b3JwaGFucy1oZWFydGg='));
    const authored = doc.getElementById('authored');
    assert.equal(authored.getAttribute('alt'), 'A girl in a red dress bows beside a seated woman near a fireplace.');
    assert.equal(doc.getElementById(authored.getAttribute('aria-describedby')).textContent, descriptions.get('YXV0aG9yZWQ='));
  } finally {
    stop();
    assert.equal(road.getAttribute('aria-describedby'), 'credit');
    assert.equal(hearth.hasAttribute('aria-describedby'), false);
    window.close();
  }
});

test('EPUB metadata-only configuration reads authored descriptions without sending images to the API', async () => {
  const dom = new JSDOM(`<main>
    <img alt="Two children walking near a goose" src="illustration.jpg">
    <img aria-describedby="description" src="described.jpg">
    <p id="description">A seated woman beside a fireplace.</p>
    <img src="missing.jpg">
    <img role="presentation" alt="Border" src="border.jpg">
  </main>`, { pretendToBeVisual: true });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  window.AccessEaseConfig = { generateEpubAltText: false, altTextProxy: { endpoint: '/describe', apiKey: 'test-key' } };
  let requests = 0;
  window.fetch = async () => { requests++; throw new Error('Unexpected image request'); };
  window.Pluga11yReader = {
    getNextEpubPageContent: () => assert.fail('Instant lookup should not prefetch descriptions'),
  };
  const stop = showImageAltText({ document: doc, context: 'epub', contentRoot: main });
  const descriptions = () => [...doc.querySelectorAll('[data-alt-status]')].map(label => label.textContent);
  try {
    assert.deepEqual(descriptions(), [
      'Two children walking near a goose', 'A seated woman beside a fireplace.', 'No image description provided.',
    ]);
    doc.getElementById('description').firstChild.data = 'A woman and a child beside a fireplace.';
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(descriptions()[1], 'A woman and a child beside a fireplace.');
    main.innerHTML = '<div><a href="#figure"><img src="next.jpg"></a><p data-epub-caption>A girl with a sheep and a dog.</p></div>';
    main.dispatchEvent(new window.Event('epubpagechange'));
    assert.deepEqual(descriptions(), ['Caption: A girl with a sheep and a dog.']);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests, 0);
    assert.equal(doc.querySelector('[data-alt-status="loading"]'), null);
  } finally {
    stop();
    window.close();
  }
});

test('EPUB recovers from temporary failures and retries failed images without replacing good descriptions', async () => {
  const dom = new JSDOM('<div id="widget"></div><main><img src="data:image/png;base64,cmV0cnktdGVtcA=="><img src="data:image/png;base64,cmV0cnktbWFudWFs"></main>', {
    pretendToBeVisual: true, url: 'https://reader.example',
  });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  const host = doc.getElementById('widget');
  const [first, second] = main.querySelectorAll('img');
  const calls = new Map();
  let repaired = false;
  let renewals = 0;
  const proxy = { endpoint: '/describe', runtimeToken: 'expired', refreshRuntimeToken: async () => {
    renewals++;
    proxy.runtimeToken = 'renewed';
  } };
  window.AccessEaseConfig = { altTextProxy: proxy };
  window.fetch = async (_url, { headers, body }) => {
    if (headers.Authorization === 'Bearer expired') return Response.json({}, { status: 401 });
    const { data } = JSON.parse(body);
    const count = (calls.get(data) || 0) + 1;
    calls.set(data, count);
    if (data === 'cmV0cnktdGVtcA==') {
      if (count === 1) return Response.json({}, { status: 429, headers: { 'Retry-After': '0.05' } });
      if (count === 2) return Response.json({}, { status: 503 });
      return Response.json({ alt: 'Green leaves shade a narrow garden path.' });
    }
    return repaired ? Response.json({ alt: 'A watering can rests next to seedlings.' })
      : Response.json({ retryable: false }, { status: 502 });
  };
  const stop = showImageAltText({ document: doc, host, context: 'epub', contentRoot: main });
  const waitFor = async predicate => {
    for (let i = 0; i < 250 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(predicate());
  };
  try {
    await waitFor(() => first.getAttribute('aria-label')?.includes('garden path'));
    assert.ok(renewals >= 1);
    assert.equal(calls.get('cmV0cnktdGVtcA=='), 3);
    assert.equal(calls.get('cmV0cnktbWFudWFs'), 1);
    assert.equal(second.hasAttribute('aria-label'), false);
    repaired = true;
    host.dispatchEvent(new window.Event('accessease:retry-image-descriptions'));
    await waitFor(() => second.getAttribute('aria-label')?.includes('watering can'));
    assert.equal(calls.get('cmV0cnktdGVtcA=='), 3);
    assert.equal(calls.get('cmV0cnktbWFudWFs'), 2);
  } finally { stop(); window.close(); }
});

test('EPUB generates descriptions by default and keeps a publisher caption when generation fails', async () => {
  const dom = new JSDOM(`<main>
    <img id="scene" alt="Figure illustrating Introduction (page 227)" src="data:image/png;base64,bWFya2V0LXNjZW5l">
    <figure><img id="captioned" alt="Figure 3.2" src="data:image/png;base64,Y2FwdGlvbmVkLWltYWdl"><figcaption>A seated vendor arranges goods at a market stall.</figcaption></figure>
    <img id="dog" alt="A white dog sleeps" src="data:image/png;base64,cHVibGlzaGVyLWFsdA==">
    <img aria-labelledby="photo-label" src="data:image/png;base64,cGxhY2Vob2xkZXItbGFiZWw=">
    <p id="photo-label">Figure illustrating Chapter 2 (page 45)</p>
  </main>`, { pretendToBeVisual: true, url: 'http://localhost' });
  const { window } = dom;
  const doc = window.document;
  const main = doc.querySelector('main');
  const calls = [];
  const market = 'A vendor sells produce at an outdoor market beside two children.';
  const second = 'A woman carries a basket on an outdoor path.';
  const dog = 'A white dog lies curled up asleep on a rug.';
  window.AccessEaseConfig = { altTextProxy: { endpoint: '/describe', apiKey: 'test-key' } };
  window.fetch = async (_url, options) => {
    const { data } = JSON.parse(options.body);
    calls.push(data);
    if (data === 'Y2FwdGlvbmVkLWltYWdl') return Response.json({ retryable: false }, { status: 502 });
    const alt = data === 'bWFya2V0LXNjZW5l' ? market : data === 'cHVibGlzaGVyLWFsdA==' ? dog : second;
    return Response.json({ alt });
  };
  const stop = showImageAltText({ document: doc, context: 'epub', contentRoot: main });
  try {
    for (let attempt = 0; attempt < 50 && doc.querySelectorAll('[data-alt-status="ai"]').length < 3; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(calls.sort(), ['Y2FwdGlvbmVkLWltYWdl','bWFya2V0LXNjZW5l','cGxhY2Vob2xkZXItbGFiZWw=','cHVibGlzaGVyLWFsdA==']);
    assert.equal(doc.getElementById('scene').getAttribute('aria-label'), market);
    const captionRef = doc.getElementById('captioned').getAttribute('aria-describedby');
    assert.equal(doc.getElementById(captionRef).textContent, 'Caption: A seated vendor arranges goods at a market stall.');
    const labelled = main.querySelector('[aria-labelledby="photo-label"]');
    assert.equal(doc.getElementById(labelled.getAttribute('aria-describedby')).textContent, second);
    const dogImage = doc.getElementById('dog');
    assert.equal(dogImage.alt, 'A white dog sleeps');
    assert.equal(doc.getElementById(dogImage.getAttribute('aria-describedby')).textContent, dog);
    assert.equal(doc.querySelector('[data-accessease-alt-layer]').textContent.includes('Figure illustrating'), false);
  } finally {
    stop();
    assert.equal(doc.getElementById('scene').getAttribute('alt'), 'Figure illustrating Introduction (page 227)');
    assert.equal(doc.getElementById('scene').hasAttribute('aria-label'), false);
    window.close();
  }
});

test('alt captions preserve image markup, stay out of layout, skip hidden duplicates, and track movement',async()=>{
  const dom=new JSDOM('<body><header style="display:flex"><a href="#"><img alt="Brand" style="opacity:1"></a><img hidden alt="Brand" style="opacity:1"></header><main><picture><img id="hero" alt="A person reading a book" style="opacity:1;width:600px;height:500px"></picture><img alt="" role="presentation"><img alt="Private icon" aria-hidden="true"></main><div id="widget" data-uaw-ignore><img alt="Widget badge"></div></body>',{pretendToBeVisual:true});
  const doc=dom.window.document,hero=doc.getElementById('hero'),original=doc.body.innerHTML;
  let y=100,nextFrame,frames=0,cancelled=false;
  dom.window.requestAnimationFrame=callback=>{nextFrame=callback;return ++frames;};
  dom.window.cancelAnimationFrame=()=>{cancelled=true;};
  dom.window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden]')?[]:[{}];};
  dom.window.HTMLElement.prototype.getBoundingClientRect=function(){return {left:20,top:y,right:620,bottom:y+500,width:600,height:500};};
  const stop=showImageAltText({document:doc,host:doc.getElementById('widget')});
  try{
    const labels=[...doc.querySelectorAll('.accessease-image-alt')];
    assert.equal(labels.length,3,'only supplied non-decorative page alt text has captions');
    assert.equal(labels.filter(label=>label.style.display==='block').length,2,'hidden logo has no visible duplicate');
    const caption=labels.find(label=>label.textContent==='A person reading a book');
    assert.equal(caption.style.position,'fixed');
    assert.equal(caption.style.height,'auto');
    assert.equal(caption.style.maxHeight,'84px');
    assert.equal(caption.style.width,'420px');
    assert.equal(caption.style.pointerEvents,'none');
    assert.equal(caption.style.getPropertyPriority('height'),'important');
    assert.equal(caption.closest('[data-uaw-ignore]').getAttribute('aria-hidden'),'true');
    assert.equal(hero.parentElement.tagName,'PICTURE');
    assert.equal(hero.parentElement.children.length,1,'caption is never inserted beside the image');
    assert.equal(doc.querySelector('header').children.length,2,'header flex children never change');
    assert.equal(hero.style.width,'600px');assert.equal(hero.alt,'A person reading a book');
    y=180;nextFrame();assert.equal(caption.style.top,'184px');
    y=2000;nextFrame();assert.equal(caption.style.display,'none');
    hero.alt='Updated description';await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(caption.textContent,'Updated description');
    hero.remove();await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(caption.isConnected,false);
  }finally{stop();}
  assert.equal(cancelled,true);
  // Put the authored element back before comparing, since the test changed it.
  hero.alt='A person reading a book';doc.querySelector('picture').append(hero);
  assert.equal(doc.body.innerHTML,original,'OFF removes every caption without changing the host page');
  dom.window.close();
});
