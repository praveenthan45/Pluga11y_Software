const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { crc32 } = require('node:zlib');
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
  window.eval(source('epub-reader-tools.js'));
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

function packageEpub(files, { name = 'fixture.epub', encrypted = false } = {}) {
  const local = [], directory = [];
  let offset = 0;
  for (const [path, content] of Object.entries({ mimetype: 'application/epub+zip', ...files })) {
    const fileName = Buffer.from(path);
    const entry = Buffer.from(content);
    const checksum = crc32(entry);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(encrypted ? 1 : 0, 6);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(entry.length, 18);
    header.writeUInt32LE(entry.length, 22);
    header.writeUInt16LE(fileName.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 28);
    record.writeUInt32LE(offset, 42);
    directory.push(record, fileName);
    local.push(header, fileName, entry);
    offset += header.length + fileName.length + entry.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(directory.reduce((length, entry) => length + entry.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...local, ...directory, end]);
  return { name, size: zip.length, arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length) };
}

test('EPUB 3 retains safe fixed layout, typography, semantic content, and local media', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  const { window } = dom;
  const urls = [], revoked = [];
  window.URL.createObjectURL = () => { const url = `blob:fixture/${urls.length}`; urls.push(url); return url; };
  window.URL.revokeObjectURL = url => revoked.push(url);
  window.TextDecoder = TextDecoder;
  window.TextEncoder = TextEncoder;
  window.eval(readFileSync(require.resolve('../dist/epub-parser.js'), 'utf8'));
  const files = {
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    'OPS/book.opf': `<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <metadata><dc:title>தமிழ் and العربية</dc:title><dc:language>ta</dc:language><meta property="schema:accessibilitySummary">Includes descriptions and narration.</meta></metadata>
      <manifest><item id="page" href="page.xhtml" media-type="application/xhtml+xml" media-overlay="speech"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/><item id="speech" href="speech.smil" media-type="application/smil+xml"/></manifest>
      <spine page-progression-direction="rtl"><itemref idref="page" properties="rendition:layout-pre-paginated"/></spine></package>`,
    'OPS/nav.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><nav role="doc-toc"><a href="page.xhtml#intro">Introduction</a><a href="page.xhtml#equation">Equation</a></nav></body></html>',
    'OPS/page.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" lang="ar" dir="rtl"><head><meta name="viewport" content="width=640, height=900"/>
      <link rel="stylesheet" href="book.css"/></head><body>
      <p id="intro" class="callout" lang="ta">தமிழ் உரை</p><p lang="ar">اللغة العربية</p>
      <math id="equation" xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mn>3</mn><mn>4</mn></mfrac></math>
      <figure><a href="page.xhtml#equation"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60"><title>Title</title><desc>Four purple circles form a diamond.</desc><circle cx="20" cy="20" r="4"/></svg></a><figcaption>Figure 2. Shapes</figcaption></figure>
      <img src="cover.svg" alt="" /><img src="cover.svg" aria-describedby="long" /><img alt="External" src="https://example.com/remote.jpg" />
      <p id="long">Long authored description of the shapes.</p>
      <table><caption>Measurements</caption><tr><th id="length" scope="col">Length</th><td headers="length">10</td></tr></table>
      <video controls="controls" src="movie.mp4"><track src="captions.vtt" kind="captions" srclang="en"/></video>
      <p hidden="hidden">Hidden text</p><script>document.body.remove()</script></body></html>`,
    'OPS/book.css': '@font-face { font-family: Book; src: url(book.woff2); } .callout { font-family: Book; writing-mode: vertical-rl; position: absolute; top: 30px; background-image: url(https://example.com/track); }',
    'OPS/book.woff2': readFileSync(require.resolve('../dist/assets/OpenDyslexic-Regular-lDhYFwX0.woff2')),
    'OPS/cover.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40"/></svg>',
    'OPS/speech.smil': '<smil xmlns="http://www.w3.org/ns/SMIL"><body><seq><par><text src="page.xhtml#intro"/><audio src="speech.mp3" clipBegin="500ms" clipEnd="2.5s"/></par></seq></body></smil>',
    'OPS/speech.mp3': Buffer.from([0xff, 0xfb, 0x90, 0x64]),
    'OPS/movie.mp4': Buffer.from('test container'),
    'OPS/captions.vtt': 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nCaption',
  };
  try {
    const parser = window.Pluga11yEpubParser;
    const book = await parser.parseFile(packageEpub(files));
    try {
      assert.equal(book.metadata.direction, 'rtl');
      assert.match(book.metadata.cover, /^data:image\/svg\+xml/);
      assert.deepEqual(Array.from(book.toc, entry => entry.hash), ['intro', 'equation']);
      const chapter = book.chapters[0];
      assert.equal(chapter.lang, 'ar');
      assert.equal(chapter.dir, 'rtl');
      assert.equal(chapter.viewport.width, 640);
      assert.equal(chapter.viewport.height, 900);
      assert.equal(chapter.fixed, true);
      assert.equal(chapter.fonts.length, 1);
      assert.equal(chapter.narration[0].start, 0.5);
      assert.equal(chapter.narration[0].end, 2.5);
      assert.match(chapter.text, /தமிழ் உரை.*اللغة العربية/);
      const page = window.document.createElement('template');
      page.innerHTML = chapter.html;
      const content = page.content;
      assert.equal(content.querySelector('mfrac').namespaceURI, 'http://www.w3.org/1998/Math/MathML');
      assert.equal(content.querySelector('a').dataset.epubHash, 'equation');
      assert.equal(content.querySelector('figure img').alt, 'Four purple circles form a diamond.');
      assert.ok(content.querySelector('img[alt=""]'));
      assert.equal(content.querySelector('img[aria-describedby]').getAttribute('aria-description'), 'Long authored description of the shapes.');
      assert.equal(content.querySelector('td').getAttribute('headers'), content.querySelector('th').id);
      assert.equal(content.querySelector('video').controls, true);
      assert.equal(content.querySelector('track').srclang, 'en');
      assert.equal(content.querySelector('[data-epub-anchor="intro"]').style.writingMode, 'vertical-rl');
      assert.doesNotMatch(chapter.html, /https:\/\/example.com|Hidden text|<script/);
    } finally { book.dispose(); }
    assert.deepEqual(revoked, urls);
    await assert.rejects(parser.parseFile(packageEpub(files, { encrypted: true })), /encrypted or DRM-protected/);
    await assert.rejects(parser.parseFile(packageEpub({ ...files, '../invalid': 'invalid path' })), /invalid entry path/);
    const original = packageEpub(files);
    const broken = await original.arrayBuffer();
    new Uint8Array(broken)[38] ^= 1;
    await assert.rejects(parser.parseFile({ ...original, arrayBuffer: async () => broken }), /Corrupt EPUB entry/);
    const truncated = broken.slice(0, -1);
    await assert.rejects(parser.parseFile({ ...original, arrayBuffer: async () => truncated }), /not a valid EPUB/);
  } finally { dom.window.close(); }
});

test('EPUB 2 reads NCX anchor entries and explicitly reports protected resources', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  const { window } = dom;
  window.TextDecoder = TextDecoder;
  window.eval(readFileSync(require.resolve('../dist/epub-parser.js'), 'utf8'));
  const fixture = {
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    'book.opf': '<package version="2.0"><manifest><item id="page" href="page.html" media-type="text/html"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="page"/></spine></package>',
    'page.html': '<html><head><title>Chapter</title></head><body><p id="note">A footnote.</p></body></html>',
    'toc.ncx': '<ncx><navMap><navPoint><navLabel><text>Footnote</text></navLabel><content src="page.html#note"/></navPoint></navMap></ncx>',
  };
  try {
    const parser = window.Pluga11yEpubParser;
    const book = await parser.parseFile(packageEpub(fixture));
    assert.equal(book.toc[0].label, 'Footnote');
    assert.equal(book.toc[0].hash, 'note');
    assert.match(book.chapters[0].html, /data-epub-anchor="note"/);
    book.dispose();
    await assert.rejects(parser.parseFile(packageEpub({
      ...fixture, 'META-INF/encryption.xml': '<encryption><EncryptedData><EncryptionMethod Algorithm="example:protected"/><CipherData><CipherReference URI="page.html"/></CipherData></EncryptedData></encryption>',
    })), /encrypted or DRM-protected/);
  } finally { dom.window.close(); }
});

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

test('book search, chapter anchors, bookmarks, and optional resume share EPUB positions', async () => {
  const book = {
    kind: 'epub',
    metadata: { title: 'Reading tools' },
    toc: [{ label: 'Opening', index: 0 }, { label: 'Tamil passage', index: 1, hash: 'tamil' }],
    chapters: [
      { title: 'Opening', html: '<p>Opening paragraph.</p>' },
      { title: 'Tamil', lang: 'ta', html: '<p id="book-tamil" data-epub-anchor="tamil">புதிய புத்தகம். A purple kite.</p>' },
    ],
  };
  const ui = setup({ epubParser: { parseFile: async () => book } });
  try {
    const { window, upload, element } = ui;
    const reader = window.Pluga11yReader;
    upload('reading-tools.epub');
    await waitFor(() => reader.getDocumentState());
    assert.equal(reader.getDocumentState().index, 0);
    element('reader-sidebar-toggle').click();
    assert.equal(element('reader-book-tools').hidden, false);
    element('toc-list').lastElementChild.click();
    assert.equal(window.document.activeElement.id, 'book-tamil');
    assert.equal(reader.getDocumentState().index, 1);
    assert.equal(element('reader-percent').textContent, '100% through book');
    element('reader-sidebar-toggle').click();
    element('reader-bookmark').click();
    reader.goToSection(0);
    element('reader-bookmarks').querySelector('button').click();
    assert.equal(reader.getDocumentState().index, 1);
    element('reader-search-query').value = 'புதிய புத்தகம்';
    element('reader-search').dispatchEvent(new window.Event('submit', { cancelable: true }));
    assert.match(element('reader-search-results').textContent, /Page 2.*புதிய புத்தகம்/);
    reader.goToSection(0);
    element('reader-search-results').querySelector('button').click();
    assert.equal(reader.getDocumentState().index, 1);
    assert.match(element('reader-content').querySelector('.epub-search-match').textContent, /purple kite/);
    element('close-epub-btn').click();
    upload('reading-tools.epub');
    await waitFor(() => reader.getDocumentState());
    assert.equal(reader.getDocumentState().index, 0);
    assert.equal(element('reader-resume').hidden, false);
    element('reader-resume').click();
    assert.equal(reader.getDocumentState().index, 1);
    assert.equal(element('reader-bookmarks').children.length, 1);
  } finally { ui.close(); }
});

test('EPUB read aloud reuses widget speech with publication language, pause, and navigation stop', async () => {
  const ui = setup({ epubParser: { parseFile: async () => ({
    kind: 'epub', metadata: { title: 'Bilingual reading' },
    chapters: [{ title: 'Tamil', lang: 'ta', html: '<p>தமிழ் வாசிப்பு.</p><figure><img alt="Three trees."><figcaption>Three trees.</figcaption></figure><p aria-hidden="true">Do not read.</p>' },
      { title: 'English', lang: 'en', html: '<p>The next page.</p>' }],
  }) } });
  try {
    const { window, element } = ui;
    const spoken = [];
    let pauses = 0, resumes = 0;
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    window.speechSynthesis = { speak: utterance => spoken.push(utterance), pause: () => pauses++, resume: () => resumes++, cancel() {} };
    Object.defineProperty(window.document, 'currentScript', { value: { src: 'http://localhost/widget.js' } });
    window.eval(readFileSync(require.resolve('../dist/widget.js'), 'utf8'));
    ui.upload('bilingual.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState());
    element('reader-read-page').click();
    assert.equal(spoken[0].lang, 'ta');
    assert.equal(element('reader-content').querySelector('.epub-speaking').textContent, 'தமிழ் வாசிப்பு.');
    element('reader-pause-audio').click();
    element('reader-pause-audio').click();
    assert.equal(pauses, 1);
    assert.equal(resumes, 1);
    spoken[0].onend();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(spoken[1].text, 'Three trees.');
    element('next-btn').click();
    spoken[1].onend();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(spoken.length, 2);
    assert.equal(element('reader-stop-audio').hidden, true);
  } finally { ui.close(); }
});

test('EPUB image zoom and book narration stay within reader controls', async () => {
  const ui = setup({ epubParser: { parseFile: async () => ({
    kind: 'epub', metadata: { title: 'Narrated illustration' },
    chapters: [{
      title: 'Animals', html: '<figure id="goose"><img src="data:image/png;base64,YmlyZA==" alt="A white goose."><figcaption>Marsh birds</figcaption></figure>',
      narration: [{ src: 'blob:fixture/a', start: 0.5, end: 2, anchor: 'goose' }],
    }],
  }) } });
  try {
    const { window, element } = ui;
    const dialog = element('reader-image-dialog');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new window.Event('close')); };
    let played;
    window.HTMLMediaElement.prototype.play = function () { played = this; return Promise.resolve(); };
    window.HTMLMediaElement.prototype.pause = () => {};
    window.HTMLMediaElement.prototype.load = () => {};
    const doc = window.document;
    let fullScreen = false;
    Object.defineProperty(doc, 'fullscreenEnabled', { value: true });
    doc.documentElement.requestFullscreen = async () => { fullScreen = true; };
    ui.upload('narration.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState());
    element('reader-image-preview').click();
    assert.equal(dialog.open, true);
    assert.equal(element('reader-preview-img').alt, 'A white goose.');
    assert.match(element('reader-preview-description').textContent, /Caption: Marsh birds/);
    element('reader-image-larger').click();
    assert.equal(element('reader-image-zoom').value, '125%');
    dialog.close();
    assert.equal(element('reader-preview-img').hasAttribute('src'), false);
    element('reader-fullscreen').click();
    assert.equal(fullScreen, true);
    element('reader-play-book-audio').click();
    assert.equal(played.src, 'blob:fixture/a');
    assert.equal(element('goose').classList.contains('epub-speaking'), true);
    played.currentTime = 2.2;
    played.ontimeupdate();
    assert.equal(element('reader-stop-audio').hidden, true);
    assert.equal(element('goose').classList.contains('epub-speaking'), false);
  } finally { ui.close(); }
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

test('canceling an EPUB and uploading again resets all accessibility settings without touching profiles or Website settings', async () => {
  const ui = setup({
    epubParser: { parseFile: async file => epub(file.name) },
  });
  try {
    const { window, element, upload } = ui;
    const { document } = window;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.HTMLElement.prototype.scrollIntoView = function () {};
    document.elementFromPoint = () => null;
    window.localStorage.setItem('accessease.preferences.v1', JSON.stringify({ align: 'right' }));
    window.localStorage.setItem('accessease.epub.team.profiles.v2', JSON.stringify([{ name: 'Keep profile', settings: { visual: { theme: 'dark' } } }]));
    Object.defineProperty(document, 'currentScript', { value: { src: 'http://localhost/widget.js' } });
    for (const file of ['widget.js', 'team-features.js']) window.eval(readFileSync(require.resolve(`../dist/${file}`), 'utf8'));
    await waitFor(() => window.AccessEaseTeam);

    // Upload first book and turn on multiple accessibility settings + Aa appearance.
    upload('first.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState()?.title === 'first.epub');
    window.AccessEase.open();
    window.AccessEase.setSettings({ focus: true, align: 'left' });
    window.AccessEaseTeam.setSettings({
      visual: { theme: 'dark', fontScale: 1.4, dyslexiaFont: true, highlightLinks: true },
      tools: { progress: true },
      additional: { cursor: 'dark' },
    });
    element('reader-settings-toggle').click();
    element('reader-size-up').click();
    document.querySelector('button[data-reader-theme="nocturne"]').click();
    document.querySelector('button[data-reader-layout="scroll"]').click();
    await new Promise(resolve => window.setTimeout(resolve, 60));

    assert.notEqual(window.AccessEase.root.querySelector('.count').textContent, '0 active');
    assert.equal(window.AccessEaseTeam.getSettings().visual.theme, 'dark');
    assert.equal(window.AccessEaseTeam.getSettings().tools.progress, true);
    assert.equal(window.AccessEase.getSettings().focus, true);
    assert.equal(element('reader-content').closest('.reader-paper').dataset.readerTheme, 'nocturne');

    // Cancel first file -> all accessibility settings & reader appearance reset immediately.
    element('close-epub-btn').click();
    await new Promise(resolve => window.setTimeout(resolve, 60));

    assert.equal(window.Pluga11yReader.getDocumentState(), null);
    assert.equal(window.AccessEase.root.querySelector('.count').textContent, '0 active');
    assert.equal(window.AccessEase.root.querySelector('.panel').hidden, true);
    assert.equal(window.AccessEase.getSettings().focus, false);
    assert.equal(window.AccessEase.getSettings().align, 'original');
    assert.equal(window.AccessEaseTeam.getSettings().visual.theme, 'default');
    assert.equal(window.AccessEaseTeam.getSettings().visual.fontScale, 1);
    assert.equal(window.AccessEaseTeam.getSettings().visual.dyslexiaFont, false);
    assert.equal(window.AccessEaseTeam.getSettings().visual.highlightLinks, false);
    assert.equal(window.AccessEaseTeam.getSettings().tools.progress, false);
    assert.equal(window.AccessEaseTeam.getSettings().additional.cursor, 'default');
    assert.equal(element('reader-size-label').textContent, '16px');
    assert.equal(element('reader-content').closest('.reader-paper').dataset.readerTheme, 'default');

    // Saved custom EPUB profiles and Website settings stay intact.
    assert.equal(JSON.parse(window.localStorage.getItem('accessease.preferences.v1')).align, 'right');
    assert.deepEqual(JSON.parse(window.localStorage.getItem('accessease.epub.team.profiles.v2')).map(p => p.name), ['Keep profile']);

    // Upload a second book -> starts completely fresh with zero enabled settings.
    upload('second.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState()?.title === 'second.epub');
    await new Promise(resolve => window.setTimeout(resolve, 60));
    assert.equal(window.AccessEase.root.querySelector('.count').textContent, '0 active');
    assert.equal(window.AccessEaseTeam.getSettings().visual.theme, 'default');
    assert.equal(window.AccessEaseTeam.getSettings().tools.progress, false);
    assert.equal(element('reader-size-label').textContent, '16px');
    assert.equal(element('reader-content').classList.contains('reader-scroll'), false);
  } finally { ui.close(); }
});

test('fresh EPUB upload clears persisted settings even when team-features bundle has not loaded yet', async () => {
  const ui = setup({
    epubParser: { parseFile: async file => epub(file.name) },
    progress: {
      'accessease.epub.preferences.v1': JSON.stringify({ focus: true }),
      'accessease.epub.team.preferences.v2': JSON.stringify({ visual: { theme: 'dark', fontScale: 1.5 }, tools: { progress: true } }),
      'accessease.epub.team.assist.v2.settings': JSON.stringify({ visual: { enabled: true } }),
    },
  });
  try {
    const { window, upload } = ui;
    upload('fresh.epub');
    await waitFor(() => window.Pluga11yReader.getDocumentState()?.title === 'fresh.epub');
    assert.equal(window.localStorage.getItem('accessease.epub.preferences.v1'), null);
    assert.equal(window.localStorage.getItem('accessease.epub.team.preferences.v2'), null);
    assert.equal(window.localStorage.getItem('accessease.epub.team.assist.v2.settings'), null);
  } finally { ui.close(); }
});
