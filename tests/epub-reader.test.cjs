const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

function setup({ measureParts = false, spread = false, disk, epubParser, navigationType = 'navigate', session = {}, progress = {} } = {}) {
  const source = file => readFileSync(require.resolve(`../dist/${file}`), 'utf8');
  const dom = new JSDOM(source('pdf-epub-reader.html'), {
    url: 'http://localhost/pdf-epub-reader.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  if (spread) window.document.getElementById('reader-content').style.setProperty('--epub-page-count', '2');
  window.scrollTo = () => {};
  window.performance.getEntriesByType = () => [{ type: navigationType }];
  for (const [key, value] of Object.entries(session)) window.sessionStorage.setItem(key, value);
  for (const [key, value] of Object.entries(progress)) window.localStorage.setItem(key, value);
  if (disk) window.indexedDB = disk;
  if (epubParser) window.Pluga11yEpubParser = epubParser;
  if (measureParts) {
    const rect = (column = 0) => ({ left: column * 400, right: (column + 1) * 400, top: 0, bottom: 500, width: 400, height: 500 });
    window.HTMLElement.prototype.getBoundingClientRect = () => rect();
    window.HTMLElement.prototype.getClientRects = function () { return [rect(Number(this.closest('[data-column]')?.dataset.column || 0))]; };
    window.Range.prototype.getClientRects = function () { return this.startContainer.parentElement.getClientRects(); };
  }
  window.eval(source('pdf-epub-reader.js'));
  window.eval(source('pdf-epub-reader-config.js'));
  const element = id => window.document.getElementById(id);
  function upload(name) {
    const file = new window.File([], name);
    const event = new window.Event('drop', { bubbles: true, cancelable: true });
    event.dataTransfer = { files: [file] };
    element('drop-zone').dispatchEvent(event);
  }
  return { window, element, upload, close: () => dom.window.close() };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('EPUB parser reads a real 100 MB archive and rejects larger files before reading', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  try {
    dom.window.TextDecoder = TextDecoder;
    dom.window.eval(readFileSync(require.resolve('../dist/epub-parser.js'), 'utf8'));
    const limit = 100 * 1024 * 1024;
    const entries = [
      ['mimetype', Buffer.from('application/epub+zip')],
      ['META-INF/container.xml', Buffer.from('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')],
      ['book.opf', Buffer.from('<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Large EPUB</dc:title></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>')],
      ['one.xhtml', Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter one</title></head><body><p>Readable content in a 100 MB EPUB.</p></body></html>')],
      ['padding.bin', null],
    ];
    const overhead = 22 + entries.reduce((sum, [name, data]) => sum + 76 + Buffer.byteLength(name) * 2 + (data?.length || 0), 0);
    const bytes = Buffer.alloc(limit);
    const table = Array.from({ length: 256 }, (_, i) => {
      let value = i;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      return value >>> 0;
    });
    let offset = 0;
    const directory = [];
    for (const [name, data] of entries) {
      const nameBytes = Buffer.from(name);
      const size = data ? data.length : limit - overhead;
      const localOffset = offset;
      bytes.writeUInt32LE(0x04034b50, offset);
      bytes.writeUInt16LE(20, offset + 4);
      bytes.writeUInt32LE(size, offset + 18);
      bytes.writeUInt32LE(size, offset + 22);
      bytes.writeUInt16LE(nameBytes.length, offset + 26);
      nameBytes.copy(bytes, offset + 30);
      offset += 30 + nameBytes.length;
      if (data) data.copy(bytes, offset);
      let crc = 0xffffffff;
      for (let i = offset; i < offset + size; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
      crc = (crc ^ 0xffffffff) >>> 0;
      bytes.writeUInt32LE(crc, localOffset + 14);
      offset += size;
      directory.push({ nameBytes, size, crc, localOffset });
    }
    const directoryOffset = offset;
    for (const { nameBytes, size, crc, localOffset } of directory) {
      bytes.writeUInt32LE(0x02014b50, offset);
      bytes.writeUInt16LE(20, offset + 4);
      bytes.writeUInt16LE(20, offset + 6);
      bytes.writeUInt32LE(crc, offset + 16);
      bytes.writeUInt32LE(size, offset + 20);
      bytes.writeUInt32LE(size, offset + 24);
      bytes.writeUInt16LE(nameBytes.length, offset + 28);
      bytes.writeUInt32LE(localOffset, offset + 42);
      nameBytes.copy(bytes, offset + 46);
      offset += 46 + nameBytes.length;
    }
    bytes.writeUInt32LE(0x06054b50, offset);
    bytes.writeUInt16LE(entries.length, offset + 8);
    bytes.writeUInt16LE(entries.length, offset + 10);
    bytes.writeUInt32LE(offset - directoryOffset, offset + 12);
    bytes.writeUInt32LE(directoryOffset, offset + 16);
    assert.equal(offset + 22, limit);
    const parser = dom.window.Pluga11yEpubParser;
    const parsed = await parser.parseFile({ name: 'large.epub', size: bytes.length, arrayBuffer: async () => bytes.buffer });
    assert.equal(parsed.metadata.fileSize, limit);
    assert.equal(parsed.chapters.length, 1);
    assert.match(parsed.chapters[0].text, /Readable content in a 100 MB EPUB/);
    let read = false;
    await assert.rejects(parser.parseFile({ name: 'too-large.epub', size: limit + 1, arrayBuffer: async () => { read = true; } }), /up to 100 MB/);
    assert.equal(read, false);
  } finally { dom.window.close(); }
});

function readerDisk(saved) {
  return {
    open() {
      const request = { result: {
        transaction() {
          const transaction = { objectStore: () => ({
            get() {
              const read = {};
              setImmediate(() => {
                read.result = saved;
                read.onsuccess();
                transaction.oncomplete();
              });
              return read;
            },
            put(value) { saved = value; },
          }) };
          return transaction;
        },
      } };
      setImmediate(() => request.onsuccess());
      return request;
    },
  };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (predicate()) return;
    await settle();
  }
  assert.ok(predicate(), 'Reader did not reach the expected state');
}

const epub = title => ({
  kind: 'epub', metadata: { title }, chapters: [
    { title: 'Cover', html: '<img src="data:image/svg+xml,%3Csvg%2F%3E" alt="Cover">' },
    { title: 'Blank page', html: '' },
    { title: 'End', html: '<p data-column="0">First part</p><p data-column="1">Second part</p><p data-column="2">Last page</p>' },
  ],
});

test('reading settings reflow text, restore default size, and show all chapters in Scroll mode', async () => {
  const ui = setup({ spread: true, measureParts: true, epubParser: { parseFile: async () => epub('Appearance') } });
  try {
    ui.upload('appearance.epub');
    await waitFor(() => ui.window.Pluga11yReader.getDocumentState());
    const reader = ui.window.Pluga11yReader;
    const click = selector => ui.window.document.querySelector(selector).click();
    reader.goToSection(2);
    reader.step(1);
    assert.equal(reader.getDocumentState().part, 2);
    const original = ui.element('reader-content').textContent;
    ui.element('reader-settings-toggle').click();
    assert.equal(ui.element('reader-settings').hidden, false);
    ui.element('reader-size-up').click();
    assert.equal(ui.element('reader-size-label').textContent, '18px');
    assert.equal(reader.getDocumentState().part, 2);
    ui.element('reader-size-reset').click();
    assert.equal(ui.element('reader-size-label').textContent, '16px');
    assert.equal(ui.element('reader-content').textContent, original);
    click('[data-reader-font="tamil"]');
    assert.equal(ui.window.document.querySelector('[data-reader-font="tamil"]').getAttribute('aria-pressed'), 'true');
    click('button[data-reader-theme="nocturne"]');
    assert.equal(ui.element('reader-content').closest('.reader-paper').dataset.readerTheme, 'nocturne');
    click('[data-reader-layout="scroll"]');
    assert.equal(ui.element('reader-content').querySelectorAll('.reader-scroll-chapter').length, 3);
    assert.ok(ui.element('reader-content').querySelector('img'));
    assert.match(ui.element('reader-content').textContent, /First partSecond partLast page/);
    assert.ok(ui.element('reader-content').classList.contains('reader-scroll'));
    click('[data-reader-layout="spread"]');
    assert.equal(ui.element('reader-content').classList.contains('reader-scroll'), false);
    ui.element('reader-size-up').click();
    click('[data-reader-layout="scroll"]');
    ui.element('reader-settings-reset').click();
    assert.equal(ui.element('reader-content').classList.contains('reader-scroll'), false);
    assert.equal(ui.element('reader-content').closest('.reader-paper').dataset.readerTheme, 'default');
    assert.equal(ui.element('reader-size-label').textContent, '16px');
    assert.equal(ui.window.document.querySelector('button[data-reader-theme="default"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.element('epub-file-name').textContent, 'appearance.epub');
    assert.deepEqual(JSON.parse(ui.window.sessionStorage.getItem('accessease.reader.appearance')), { size: 16, font: 'default', theme: 'default', layout: 'spread' });
    ui.window.document.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(ui.element('reader-settings').hidden, true);
    assert.equal(ui.window.document.activeElement, ui.element('reader-settings-toggle'));
  } finally { ui.close(); }
});

test('desktop EPUB spreads show consecutive pages and turn two pages at a time', async () => {
  const ui = setup({ spread: true, measureParts: true, epubParser: { parseFile: async () => epub('Spread') } });
  try {
    ui.upload('spread.epub');
    await waitFor(() => ui.window.Pluga11yReader.getDocumentState());
    const reader = ui.window.Pluga11yReader;
    const content = ui.element('reader-content');
    assert.equal(content.querySelectorAll('.epub-spread-page').length, 2);
    assert.ok(content.firstElementChild.querySelector('img'));
    assert.equal(ui.element('position-label').textContent, 'Pages 1–2 of 3');
    reader.step(1);
    assert.equal(content.children.length, 2);
    assert.equal(content.children[0].textContent, 'First part');
    assert.equal(content.children[1].textContent, 'Second part');
    assert.equal(ui.element('part-label').textContent, 'Parts 1–2 of 3');
    reader.step(1);
    assert.equal(content.children.length, 1);
    assert.equal(content.textContent, 'Last page');
    assert.equal(ui.element('next-btn').disabled, true);
    reader.step(-1);
    assert.equal(content.children[0].textContent, 'First part');
    reader.step(-1);
    assert.ok(content.firstElementChild.querySelector('img'));
    assert.equal(ui.element('prev-btn').disabled, true);
  } finally { ui.close(); }
});

test('Link Navigation lists the whole EPUB and focuses a link on another page without activating it', async () => {
  const { createLinkNavigation } = await import('../integration/linkNavigation.js');
  const ui = setup({ measureParts:true });
  let navigation;
  try {
    const { window, element, upload } = ui;
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.Pluga11yEpubParser = { parseFile:async () => ({...epub('Links'),chapters:[
      {html:'<p><a href="https://example.com/one">Read more</a></p><a hidden href="https://example.com/hidden">Hidden link</a>'},
      {html:'<p data-column="0">Start of chapter</p><p data-column="1"><a href="https://example.com/two" aria-labelledby="link-name">Read more</a><span id="link-name">Final resource</span></p>'},
    ]}) };
    upload('links.epub');
    await settle();
    const host=window.document.createElement('div');window.document.body.append(host);
    let links;
    navigation=createLinkNavigation({host,doc:window.document,onChange:items=>{links=items;}});
    navigation.refresh();
    assert.deepEqual(links.map(link=>link.name), ['Read more (Page 1)','Final resource (Page 2)']);
    assert.equal(window.Pluga11yReader.getDocumentState().index,0);
    let activations=0;
    element('reader-content').addEventListener('click',()=>activations++);
    assert.equal(navigation.jump(links[1].id),true);
    assert.equal(window.Pluga11yReader.getDocumentState().index,1);
    assert.equal(window.Pluga11yReader.getDocumentState().part,1);
    assert.equal(window.document.activeElement.getAttribute('href'),'https://example.com/two');
    assert.equal(activations,0);
    navigation.refresh();
    assert.equal(links.length,2);
    assert.equal(navigation.jump(links[0].id),true);
    assert.equal(window.Pluga11yReader.getDocumentState().index,0);
    element('close-epub-btn').click();
    assert.equal(navigation.jump('epub-link-1-0'),false);
  } finally {navigation?.destroy();ui.close();}
});

test('EPUB reopening shows an empty upload screen and uploading the book again starts on page one', async () => {
  const disk = readerDisk({ mode: 'epub', files: { epub: { id: 'legacy-upload', file: { name: 'legacy.epub' } } } });
  const epubParser = { parseFile: async file => epub(file.name) };
  const progressKey = 'accessease.epub.reading-progress.v1::retained.epub::0';
  let ui = setup({ disk, epubParser, measureParts: true });
  const waitForBook = () => waitFor(() => ui.window.Pluga11yReader.getDocumentState()?.title === 'retained.epub');
  const advance = () => {
    const reader = ui.window.Pluga11yReader;
    reader.goToSection(2);
    reader.step(1);
    assert.equal(reader.getDocumentState().index, 2);
    assert.equal(reader.getDocumentState().part, 1);
  };
  const assertFirstPage = () => {
    const { index, part } = ui.window.Pluga11yReader.getDocumentState();
    assert.deepEqual([index, part], [0, 0]);
    assert.equal(ui.element('position-label').textContent, 'Page 1 of 3');
    assert.equal(ui.element('reader-content').querySelector('img')?.alt, 'Cover');
    assert.equal(ui.element('prev-btn').disabled, true);
  };
  try {
    await settle();
    await settle();
    assert.equal(ui.window.Pluga11yReader.getDocumentState(), null);
    ui.upload('retained.epub');
    await waitForBook();
    advance();
    const savedProgress = ui.window.localStorage.getItem(progressKey);
    const { index, part } = JSON.parse(savedProgress);
    assert.deepEqual([index, part], [2, 1]);
    const session = Object.fromEntries(Object.entries(ui.window.sessionStorage));
    ui.close();
    ui = setup({ disk, epubParser, measureParts: true, navigationType: 'reload', session, progress: { [progressKey]: savedProgress } });
    await waitForBook();
    assert.equal(ui.window.Pluga11yReader.getDocumentState().index, 2);
    assert.equal(ui.window.Pluga11yReader.getDocumentState().part, 1);
    assert.equal(ui.element('reader-content').textContent, 'Second part');
    assert.equal(ui.element('epub-file-name').textContent, 'retained.epub');
    ui.close();
    ui = setup({ disk, epubParser, measureParts: true });
    ui.window.localStorage.setItem(progressKey, savedProgress);
    await settle();
    await settle();
    assert.equal(ui.window.Pluga11yReader.getDocumentState(), null);
    assert.equal(ui.element('empty-state').hidden, false);
    assert.equal(ui.element('file-input').disabled, false);
    assert.equal(ui.window.AccessEaseConfig.shouldReloadOnReset(), false);

    ui.upload('retained.epub');
    await waitForBook();
    assertFirstPage();
    advance();
    ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow', { persisted: true }));
    assert.equal(ui.window.Pluga11yReader.getDocumentState(), null);
    assert.equal(ui.element('empty-state').hidden, false);

    ui.upload('retained.epub');
    await waitForBook();
    advance();
    ui.element('close-epub-btn').click();
    assert.equal(ui.window.Pluga11yReader.getDocumentState(), null);
    assert.equal(ui.window.sessionStorage.getItem('accessease.reader.epub-session'), null);
    ui.upload('retained.epub');
    await waitForBook();
    assertFirstPage();

    ui.element('close-epub-btn').click();
    await settle();
    await settle();
    ui.close();
    ui = setup({ disk, epubParser });
    await settle();
    await settle();
    assert.equal(ui.window.Pluga11yReader.getDocumentState(), null);
    assert.equal(ui.element('empty-state').hidden, false);
  } finally { ui.close(); }
});

test('the EPUB reader rejects PDF uploads and exposes only EPUB controls', async () => {
 const login = new JSDOM(readFileSync(require.resolve('../dist/login.html'), 'utf8'));
 try {
  assert.deepEqual([...login.window.document.querySelectorAll('#widget-target option')].map(option => option.textContent), ['Web Accessibility', 'EPUB Reader Accessibility']);
 } finally { login.window.close(); }
 const ui = setup();
 try {
  const {window,element,upload}=ui;
  let calls=0;
  window.Pluga11yEpubParser={parseFile:async()=>{calls++;return epub('Book');}};
  assert.equal(element('tab-pdf'),null);
  assert.equal(element('upload-pdf-btn'),null);
  upload('wrong.pdf');
  await settle();
  assert.equal(calls,0);
  assert.equal(window.Pluga11yReader.getDocumentState(),null);
  assert.equal(element('upload-status').classList.contains('is-error'),true);
  upload('valid.EPUB');
  await settle();
  assert.equal(calls,1);
  assert.equal(window.Pluga11yReader.getDocumentState().kind,'epub');
 } finally {ui.close();}
});

test('EPUB preserves spine order and gives long sections page turns without reopening upload', async () => {
  const ui = setup({ measureParts: true });
  try {
    const { window, element, upload } = ui;
    window.Pluga11yEpubParser = { parseFile: async () => epub('Sample') };

    upload('sample.epub');
    await settle();
    assert.equal(element('position-label').textContent, 'Page 1 of 3');
    assert.equal(element('paper-header').hidden, true);
    assert.equal(element('epub-file-name').textContent, 'sample.epub');
    assert.equal(element('open-upload-btn'), null);
    assert.equal(element('upload-actions').hidden, true);
    assert.equal(element('file-input').disabled, true);
    assert.equal(element('reader-content').classList.contains('is-image-page'), true);
    element('next-btn').click();
    assert.equal(element('position-label').textContent, 'Page 2 of 3');
    assert.equal(element('reader-content').textContent, '');
    window.Pluga11yReader.step(1);
    assert.equal(element('position-label').textContent, 'Page 3 of 3');
    assert.equal(element('part-label').textContent, 'Part 1 of 3');
    assert.equal(window.Pluga11yReader.getNextEpubPageContent().textContent, 'Second part');
    element('next-btn').click();
    window.Pluga11yReader.step(1);
    assert.equal(element('part-label').textContent, 'Part 3 of 3');
    assert.equal(element('next-btn').disabled, true);
    assert.equal(window.Pluga11yReader.getNextEpubPageContent(), null);
    upload('replacement.epub');
    upload('replacement.pdf');
    await settle();
    assert.equal(element('epub-file-name').textContent, 'sample.epub');
    assert.equal(window.Pluga11yReader.getDocumentState().part, 2);
    element('close-epub-btn').click();
    assert.equal(window.Pluga11yReader.getDocumentState(), null);
    assert.equal(element('empty-state').hidden, false);
    assert.equal(element('reader-content').innerHTML, '');
    assert.equal(element('toc-list').children.length, 0);
    assert.equal(element('file-input').disabled, false);
    assert.equal(element('upload-actions').hidden, false);
    assert.equal(window.document.activeElement, element('upload-epub-btn'));
    assert.equal(element('reader-content').nextElementSibling, element('paper-footer'));
  } finally { ui.close(); }
});

test('pending EPUB must be canceled before another upload, and canceled results stay closed', async () => {
  const ui = setup();
  try {
    const { window, element, upload } = ui;
    const pending = new Map();
    window.Pluga11yEpubParser = {
      parseFile: (file, { signal }) => new Promise(resolve => pending.set(file.name, { signal, resolve })),
    };
    upload('old.epub');
    assert.equal(element('close-epub-btn').textContent, 'Cancel upload');
    upload('blocked.epub');
    assert.equal(pending.has('blocked.epub'), false);
    element('close-epub-btn').click();
    assert.equal(pending.get('old.epub').signal.aborted, true);
    upload('new.epub');
    pending.get('new.epub').resolve(epub('New upload'));
    await settle();
    pending.get('old.epub').resolve(epub('Canceled upload'));
    await settle();
    assert.equal(window.Pluga11yReader.getDocumentState().title, 'New upload');
    assert.equal(element('close-epub-btn').textContent, 'Cancel');
  } finally { ui.close(); }
});

test('EPUB formatting can overflow the current page without moving text to the next part', async () => {
  const ui = setup({ measureParts: true });
  try {
    const { window, element, upload } = ui;
    const content = element('reader-content');
    window.Pluga11yEpubParser = { parseFile: async () => ({ ...epub('Reading'), chapters: [
      { title: 'Long passage', html: Array.from({ length: 6 }, (_, i) => `<p data-column="${Math.floor(i / 2)}">Passage ${i + 1}</p>`).join('') },
    ] }) };
    upload('reading.epub');
    await settle();
    element('next-btn').click();
    assert.equal(window.Pluga11yReader.getDocumentState().part, 1);
    const flow = content.firstElementChild;
    assert.equal(flow.textContent, 'Passage 3Passage 4');
    flow.children[0].innerHTML = '<span data-ae-cognitive-word><span>Pass</span><span>age 3</span></span>';
    flow.style.fontSize = '48px';
    content.scrollTop = 60;
    content.dispatchEvent(new window.Event('scroll'));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    assert.equal(content.firstElementChild, flow);
    assert.equal(window.Pluga11yReader.getDocumentState().index, 0);
    assert.equal(window.Pluga11yReader.getDocumentState().part, 1);
    assert.equal(content.scrollTop, 60);
    assert.equal(element('part-label').textContent, 'Part 2 of 3');
    assert.equal(content.textContent, 'Passage 3Passage 4');
    element('next-btn').click();
    assert.equal(content.textContent, 'Passage 5Passage 6');
    assert.equal(content.scrollTop, 0);
  } finally { ui.close(); }
});

test('the first desktop resize after opening an EPUB keeps the mounted spread', async () => {
  const ui = setup({ measureParts: true });
  try {
    const { window, element, upload } = ui;
    const content = element('reader-content');
    window.Pluga11yEpubParser = { parseFile: async () => {
      content.style.setProperty('--epub-page-count', '2');
      return epub('Fixed spread');
    } };
    upload('fixed-spread.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState());
    window.Pluga11yReader.goToSection(2);
    const panes = [...content.children];
    assert.equal(panes.length, 2);
    const before = window.Pluga11yReader.getDocumentState();
    content.classList.add('epub-formatted');
    panes[0].style.fontSize = '48px';
    window.dispatchEvent(new window.Event('resize'));
    assert.deepEqual([...content.children], panes);
    assert.deepEqual(window.Pluga11yReader.getDocumentState(), before);
    assert.equal(content.children[0].textContent, 'First part');
    assert.equal(content.children[1].textContent, 'Second part');
  } finally { ui.close(); }
});

test('EPUB color blindness presets recolor book images and restore their original appearance', async () => {
  const ui = setup();
  try {
    const { window, element, upload } = ui;
    const { document } = window;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    document.elementFromPoint = () => null;
    Object.defineProperty(document, 'currentScript', { value: { src: 'http://localhost/widget.js' } });
    for (const file of ['widget.js', 'team-features.js']) window.eval(readFileSync(require.resolve(`../dist/${file}`), 'utf8'));
    await waitFor(() => window.AccessEaseTeam);
    const image = '<img alt="Cover illustration" style="filter:brightness(0.9)" src="data:image/png;base64,eA==">';
    const svg = '<svg viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg"><rect width="20" height="20" fill="blue"/></svg>';
    window.Pluga11yEpubParser = { parseFile: async () => ({ ...epub('Color test'), chapters: [
      { title: 'Earlier chapter', html: image + svg },
      { title: 'Later chapter', html: image + svg },
    ] }) };
    upload('color-test.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState());
    const content = element('reader-content');
    const cover = content.querySelector('img');
    const illustration = content.querySelector('svg');
    const panelImage = window.AccessEase.root.querySelector('.top img');
    const originalSrc = cover.getAttribute('src');
    const originalPanelFilter = panelImage.style.filter;
    const select = window.AccessEase.root.querySelector('#team-color-mode');
    const changeMode = mode => {
      select.value = mode;
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    const filters = new Set();
    for (const mode of ['protanopia', 'deuteranopia', 'tritanopia']) {
      changeMode(mode);
      assert.match(cover.style.filter, /^brightness\(0\.9\) url\(/);
      assert.match(illustration.style.filter, /^url\(/);
      filters.add(illustration.style.filter);
      assert.equal(cover.getAttribute('src'), originalSrc);
      assert.equal(cover.getAttribute('alt'), 'Cover illustration');
      assert.equal(panelImage.style.filter, originalPanelFilter);
      assert.equal(window.Pluga11yReader.getDocumentState().index, 0);
    }
    assert.equal(filters.size, 3);
    element('next-btn').click();
    const nextImage = content.querySelector('img');
    await new Promise(resolve => window.setTimeout(resolve, 160));
    assert.match(nextImage.style.filter, /url\(/);
    changeMode('monochrome');
    assert.equal(nextImage.style.filter, 'brightness(0.9) grayscale(1)');
    changeMode('default');
    assert.equal(nextImage.style.filter, 'brightness(0.9)');
    assert.equal(content.querySelector('svg').style.filter, '');
  } finally { ui.close(); }
});
