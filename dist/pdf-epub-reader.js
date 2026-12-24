'use strict';
// Strip demo-site chrome if an older un-restarted server injects ui-theme.css / admin-session.js.
function stripInjectedDemoChrome() {
  document.querySelectorAll('link[href="/ui-theme.css"],link[href="/admin-session.css"],script[src="/admin-session.js"],.admin-workspace-link').forEach(node => node.remove());
}
stripInjectedDemoChrome();
const chromeObserver = new MutationObserver(stripInjectedDemoChrome);
chromeObserver.observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('DOMContentLoaded', stripInjectedDemoChrome, { once: true });
window.addEventListener('load', () => { stripInjectedDemoChrome(); chromeObserver.disconnect(); }, { once: true });

(() => {
  const controls = new Map([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
  const $ = id => controls.get(id);

  const currentMode = 'epub';
  const docs = { epub: null };
  const indices = { epub: 0 };
  let pendingUpload = null;
  let tocDocument = null;
  let epubPart = 0;
  let epubPages = [];
  let renderedPageCount = 0;
  let indexedEpub = null;
  let epubLinks = [];
  const readingDefaults = { size: 16, font: 'default', theme: 'default', layout: 'spread' };
  const reading = { ...readingDefaults };
  let readingAnchor = null;
  let defaultSizeAnchor = null;
  let readerDatabase;
  let readerInteracted = false;
  const savedUploads = { epub: null };
  const epubSessionKey = 'accessease.reader.epub-session';
  let epubSessionId = '';
  let reloadReader = false;
  try {
    reloadReader = performance.getEntriesByType('navigation')[0]?.type === 'reload';
    epubSessionId = reloadReader ? sessionStorage.getItem(epubSessionKey) || '' : '';
    if (!reloadReader) sessionStorage.removeItem(epubSessionKey);
  } catch { /* Start with an empty reader if session storage is unavailable. */ }
  document.documentElement.dataset.pluga11yContext = currentMode;

  function openReaderDatabase() {
    if (!readerDatabase) readerDatabase = new Promise(resolve => {
      try {
        const request = window.indexedDB.open('pluga11y-reader', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('reader');
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => { database.close(); readerDatabase = undefined; };
          resolve(database);
        };
        request.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
    return readerDatabase;
  }

  async function storedReader(update, signal) {
    const database = await openReaderDatabase();
    if (!database || signal?.aborted) return null;
    return new Promise(resolve => {
      let transaction;
      try { transaction = database.transaction('reader', update ? 'readwrite' : 'readonly'); }
      catch { resolve(null); return; }
      let state;
      const abort = () => {
        try { transaction.abort(); } catch { /* The transaction may already have committed. */ }
      };
      const finish = result => {
        signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      const store = transaction.objectStore('reader');
      const request = store.get('uploads');
      request.onsuccess = () => {
        state = request.result || { mode: 'epub', files: {} };
        if (update) {
          update(state);
          store.put(state, 'uploads');
        }
      };
      transaction.oncomplete = () => finish(state);
      transaction.onabort = () => finish(null);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  async function restoreSavedReader() {
    const state = await storedReader(state => {
      if (!epubSessionId || state.files.epub?.id !== epubSessionId) delete state.files.epub;
      delete state.files.pdf;
      state.mode = 'epub';
    });
    if (!state || readerInteracted) return;
    savedUploads.epub = state.files.epub || null;

    syncReaderContext(currentMode);
    render();
    const record = savedUploads[currentMode];
    if (record) void handleFile(record.file, record);
  }

  function progressKey(doc = activeDoc()) {
    if (!doc) return '';
    const ctx = 'epub';
    const name = doc.metadata?.fileName || doc.metadata?.title || 'document';
    const size = doc.metadata?.fileSize || 0;
    return `accessease.${ctx}.reading-progress.v1::${name}::${size}`;
  }

  function saveProgress(percent, index) {
    const key = progressKey();
    if (!key) return;
    const part = currentMode === 'epub' ? epubPart : 0;
    const offset = reading.layout === 'scroll' ? captureReadingAnchor().offset : undefined;
    try { localStorage.setItem(key, JSON.stringify({ percent, index, part, offset, updatedAt: Date.now() })); } catch { /* ignore */ }
  }

  function setReadingSettingsOpen(open) {
    $('reader-settings').hidden = !open;
    $('reader-settings-toggle').setAttribute('aria-expanded', String(open));
  }

  function applyReadingPreferences() {
    const paper = $('reader-content').closest('.reader-paper');
    paper.dataset.readerTheme = reading.theme;
    paper.style.setProperty('--reader-font-size', `${reading.size}px`);
    const fonts = { default: 'inherit', serif: 'Georgia, "Times New Roman", serif', tamil: '"Nirmala UI", Latha, serif', sans: 'Arial, sans-serif' };
    paper.style.setProperty('--reader-font-family', fonts[reading.font]);
    $('reader-size-label').textContent = `${reading.size}px`;
    $('reader-size-down').disabled = reading.size <= 12;
    $('reader-size-up').disabled = reading.size >= 32;
    $('reader-size-reset').setAttribute('aria-pressed', String(reading.size === 16));
    for (const key of ['theme', 'font', 'layout']) {
      document.querySelectorAll(`[data-reader-${key}]`).forEach(button => {
        if (button.tagName === 'BUTTON') button.setAttribute('aria-pressed', String(button.dataset[`reader${key[0].toUpperCase()}${key.slice(1)}`] === reading[key]));
      });
    }
    try { sessionStorage.setItem('accessease.reader.appearance', JSON.stringify(reading)); } catch { /* Optional preferences. */ }
  }

  function pageOffset(part = epubPart) {
    return epubPages.slice(0, part).reduce((offset, page) => offset + page.textContent.length, 0);
  }

  function partForOffset(offset) {
    if (offset <= 0) return 0;
    let end = 0;
    for (let part = 0; part < epubPages.length; part++) {
      end += epubPages[part].textContent.length;
      if (offset < end) return part;
    }
    return Math.max(0, epubPages.length - 1);
  }

  function captureReadingAnchor() {
    if (reading.layout !== 'scroll') return { index: indices.epub, offset: pageOffset() };
    const content = $('reader-content');
    const top = content.getBoundingClientRect().top;
    const chapters = [...content.querySelectorAll('.reader-scroll-chapter')];
    const chapter = chapters.find(node => node.getBoundingClientRect().bottom > top + 1) || chapters.at(-1);
    if (!chapter) return { index: indices.epub, offset: 0 };
    const walker = document.createTreeWalker(chapter, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      range.selectNodeContents(node);
      if (typeof range.getBoundingClientRect !== 'function') break;
      if (range.getBoundingClientRect().bottom > top + 1) {
        let low = 0, high = node.length;
        while (low < high) {
          const mid = Math.floor((low + high) / 2);
          range.setStart(node, mid);
          range.setEnd(node, Math.min(node.length, mid + 1));
          if (range.getBoundingClientRect().bottom > top + 1) high = mid; else low = mid + 1;
        }
        offset += low;
        break;
      }
      offset += node.length;
    }
    return { index: Number(chapter.dataset.readerChapter), offset };
  }

  function restoreScrollAnchor(anchor) {
    const content = $('reader-content');
    const chapter = content.querySelector(`[data-reader-chapter="${anchor.index}"]`);
    if (!chapter) return;
    let target = chapter.getBoundingClientRect();
    let remaining = anchor.offset;
    const walker = document.createTreeWalker(chapter, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (remaining < node.length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.setEnd(node, Math.min(node.length, remaining + 1));
        if (typeof range.getBoundingClientRect === 'function') target = range.getBoundingClientRect();
        break;
      }
      remaining -= node.length;
    }
    content.scrollTop += target.top - content.getBoundingClientRect().top;
  }

  function renderScroll() {
    const content = $('reader-content');
    const chapters = docs.epub.chapters.map((section, index) => {
      const chapter = document.createElement('section');
      chapter.className = 'reader-scroll-chapter';
      chapter.dataset.readerChapter = index;
      chapter.lang = section.lang || docs.epub.metadata.language || '';
      chapter.dir = section.dir || 'ltr';
      const flow = document.createElement('div');
      flow.className = 'epub-page-flow';
      flow.innerHTML = section.html || '';
      markEpubLinks(flow, index);
      chapter.append(flow);
      return chapter;
    });
    content.replaceChildren(...chapters);
    content.setAttribute('aria-label', 'Continuous EPUB article');
    restoreScrollAnchor(readingAnchor || { index: indices.epub, offset: 0 });
    updatePager(chapters.length, indices.epub);
    content.dispatchEvent(new Event('epubpagechange'));
    requestAnimationFrame(refreshWidget);
  }

  function changeReadingPreference(key, value) {
    if (!docs.epub || reading[key] === value) return;
    const anchor = captureReadingAnchor();
    if (key === 'size' && reading.size === 16) defaultSizeAnchor = anchor;
    readingAnchor = key === 'size' && value === 16 && defaultSizeAnchor ? defaultSizeAnchor : anchor;
    indices.epub = readingAnchor.index;
    reading[key] = value;
    stopActiveSpeech();
    applyReadingPreferences();
    if (key !== 'theme') render(); else readingAnchor = null;
  }

  function restoreSectionIndex(doc) {
    try {
      const saved = JSON.parse(localStorage.getItem(progressKey(doc)) || 'null');
      if (saved && Number.isInteger(saved.index) && saved.index >= 0 && saved.index < activeSections(doc).length) {
        return saved.index;
      }
    } catch { /* ignore */ }
    return 0;
  }

  function stopActiveSpeech() {
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  }

  function syncReaderContext(mode) {
    document.documentElement.dataset.pluga11yContext = mode;
    if (window.AccessEaseConfig) window.AccessEaseConfig.context = mode;
    try {
      if (window.AccessEaseTeam?.setContext) window.AccessEaseTeam.setContext(mode);
      else window.AccessEase?.setContext?.(mode);
    } catch { /* widget optional */ }
  }

  function stepSection(direction) {
    const doc = activeDoc();
    const sections = activeSections(doc);
    if (!sections.length) return false;
    if (reading.layout === 'scroll') return navigateTo(indices.epub + (direction >= 0 ? 1 : -1));
    const delta = direction >= 0 ? 1 : -1;
    let position = { index: indices.epub, part: epubPart, pages: epubPages };
    for (let turn = 0; turn < visiblePageCount(); turn++) {
      const next = adjacentPage(position, delta);
      if (!next) break;
      position = next;
    }
    if (position.index === indices.epub && position.part === epubPart) return false;
    stopActiveSpeech();
    indices.epub = position.index;
    defaultSizeAnchor = null;
    epubPart = position.part;
    render({ animate: true, direction: delta });
    return true;
  }

  function visiblePageCount() {
    return getComputedStyle($('reader-content')).getPropertyValue('--epub-page-count').trim() === '2' ? 2 : 1;
  }

  function adjacentPage(position, direction) {
    const part = position.part + direction;
    if (part >= 0 && part < position.pages.length) return { ...position, part };
    const index = position.index + direction;
    const section = docs.epub?.chapters[index];
    if (!section) return null;
    const pages = paginateEpub(section, $('reader-content'), index);
    return { index, part: direction > 0 ? 0 : pages.length - 1, pages };
  }

  function visiblePages() {
    const first = { index: indices.epub, part: epubPart, pages: epubPages };
    const second = visiblePageCount() === 2 ? adjacentPage(first, 1) : null;
    return second ? [first, second] : [first];
  }

  window.Pluga11yReader = {
    getContext: () => currentMode,
    getDocumentState: () => {
      const doc = activeDoc();
      const sections = activeSections(doc);
      if (!doc) return null;
      const position = doc.kind === 'epub' ? { part: epubPart, totalParts: epubPages.length } : {};
      return { kind: doc.kind, title: doc.metadata?.title || '', index: indices[currentMode] || 0, totalSections: sections.length, layout: doc.metadata?.layout || 'reflowable', isTagged: Boolean(doc.metadata?.isTagged), ...position };
    },
    step: stepSection,
    saveProgress,
    goToSection: idx => navigateTo(idx),
    getNavigationLinks: getEpubLinks,
    jumpToLink: jumpToEpubLink,
    getNextEpubPageContent() {
      if (currentMode !== 'epub' || !docs.epub || reading.layout === 'scroll') return null;
      const last = visiblePages().at(-1);
      const next = adjacentPage(last, 1);
      return next ? next.pages[next.part] : null;
    },
  };

  function markEpubLinks(root, index) {
    root.querySelectorAll('a[href],area[href]').forEach((link, position) => {
      link.dataset.aeEpubLink = `epub-link-${index}-${position}`;
    });
  }

  function getEpubLinks() {
    const doc = docs.epub;
    if (currentMode !== 'epub' || !doc) return [];
    if (indexedEpub === doc) return epubLinks;
    indexedEpub = doc;
    epubLinks = doc.chapters.flatMap((section, index) => {
      const template = document.createElement('template');
      template.innerHTML = section.html || '';
      markEpubLinks(template.content, index);
      return Array.from(template.content.querySelectorAll('[data-ae-epub-link]'))
        .filter(element => !element.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]'))
        .map(element => ({ id: element.dataset.aeEpubLink, element, sectionIndex: index }));
    });
    return epubLinks;
  }

  function jumpToEpubLink(id) {
    const entry = getEpubLinks().find(link => link.id === id);
    if (!entry) return null;
    defaultSizeAnchor = null;
    stopActiveSpeech();
    if (reading.layout === 'scroll') {
      const target = $('reader-content').querySelector(`[data-ae-epub-link="${id}"]`);
      target?.scrollIntoView({ block: 'center' });
      return target;
    }
    if (indices.epub !== entry.sectionIndex) navigateTo(entry.sectionIndex);
    const selector = `[data-ae-epub-link="${entry.id}"]`;
    const part = epubPages.findIndex(page => page.querySelector(selector));
    if (part < 0) return null;
    if (part !== epubPart) showEpubPart(part);
    const target = $('reader-content').querySelector(selector);
    // Links can occur within collapsed EPUB disclosures.
    for (let ancestor = target?.parentElement; ancestor && ancestor !== $('reader-content'); ancestor = ancestor.parentElement) {
      if (ancestor.tagName === 'DETAILS') ancestor.open = true;
    }
    return target;
  }

  function activeDoc() {
    return docs[currentMode] || null;
  }

  function activeSections(doc) {
    if (!doc) return [];
    return doc.kind === 'epub' ? doc.chapters : doc.pages;
  }

  function setStatus(message, isError = false) {
    const el = $('upload-status');
    el.textContent = message;
    el.classList.toggle('is-error', isError);
  }

  function uploadLocked() {
    return Boolean(docs.epub || pendingUpload?.kind === 'epub');
  }

  function syncUploadControls() {
    const locked = uploadLocked();
    const button = $('close-epub-btn');
    const loadingEpub = pendingUpload?.kind === 'epub';
    const name = loadingEpub ? pendingUpload.fileName : docs.epub?.metadata.fileName || '';
    const filename = $('epub-file-name');
    const focused = document.activeElement;
    const uploadButton = $('upload-epub-btn');
    filename.textContent = name;
    filename.title = name;
    button.textContent = loadingEpub ? 'Cancel upload' : 'Cancel';
    $('file-input').disabled = locked;
    $('file-input').accept = '.epub,application/epub+zip';
    $('upload-epub-btn').hidden = currentMode !== 'epub';

    $('upload-actions').hidden = locked;
    $('empty-upload-btn').hidden = locked;
    $('epub-file-bar').hidden = !locked;
    if (!locked && focused === button) uploadButton.focus();
    if (locked && [$('upload-epub-btn'), $('empty-upload-btn')].includes(focused)) button.focus();
  }

  function closeEpub() {
    const epubRecord = pendingUpload?.kind === 'epub' ? pendingUpload.record : savedUploads.epub;
    if (epubRecord) {
      epubSessionId = '';
      savedUploads.epub = null;
      try { sessionStorage.removeItem(epubSessionKey); } catch { /* Storage may be disabled. */ }
      void storedReader(state => {
        if (state.files.epub?.id === epubRecord.id) delete state.files.epub;
      });
    }
    if (pendingUpload?.kind === 'epub') {
      const upload = pendingUpload;
      pendingUpload = null;
      upload.controller.abort();
      syncUploadControls();
      setStatus('EPUB upload canceled.');
      $('upload-epub-btn').focus();
      return;
    }
    if (currentMode !== 'epub' || !docs.epub) return;
    stopActiveSpeech();
    docs.epub = null;
    readingAnchor = null;
    defaultSizeAnchor = null;
    indices.epub = 0;
    epubPart = 0;
    epubPages = [];
    indexedEpub = null;
    epubLinks = [];
    $('file-input').value = '';
    setContentsOpen(false);
    render();
    setStatus('EPUB closed.');
    $('upload-epub-btn').focus();
  }

  function refreshWidget() {
    try { window.AccessEase?.refresh?.(); } catch { /* widget optional */ }
    try { window.AccessEaseTeam?.refresh?.(); } catch { /* bundle optional */ }
  }

  function setContentsOpen(open) {
    $('reader-sidebar-toggle').setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('epub-details-open', open);
  }

  function animateTurn(direction = 1) {
    const content = $('reader-content');
    content.style.setProperty('--reader-slide-x', direction < 0 ? '-14px' : '14px');
    content.classList.remove('is-turning');
    // Force reflow so subsequent page turns re-trigger the smooth transition.
    void content.offsetWidth;
    content.classList.add('is-turning');
  }

  function renderAudit(audit) {
    const list = $('audit-list');
    list.replaceChildren();
    const checks = audit?.checks || [];
    const passed = checks.filter(c => c.status === 'pass').length;
    const summary = $('audit-summary');
    summary.textContent = `${passed}/${checks.length} passed`;
    summary.className = 'chip ' + (passed === checks.length ? 'pass' : checks.some(c => c.status === 'fail') ? 'fail' : 'warn');

    const symbol = { pass: '✓', warn: '!', fail: '×' };
    for (const check of checks) {
      const li = document.createElement('li');
      li.className = 'audit-item';
      const dot = document.createElement('span');
      dot.className = `audit-dot ${check.status}`;
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = symbol[check.status] || '!';
      const title = document.createElement('strong');
      title.textContent = check.label;
      const detail = document.createElement('span');
      detail.textContent = check.detail;
      li.append(dot, title, detail);
      list.append(li);
    }
  }

  function navigateTo(nextIndex, direction, part = 0) {
    defaultSizeAnchor = null;
    const doc = activeDoc();
    const sections = activeSections(doc);
    if (!sections.length || !Number.isInteger(nextIndex)) return false;
    const clamped = Math.max(0, Math.min(sections.length - 1, nextIndex));
    if (reading.layout === 'scroll') {
      stopActiveSpeech();
      indices.epub = clamped;
      restoreScrollAnchor({ index: clamped, offset: 0 });
      updatePager(sections.length, clamped);
      return true;
    }
    const prev = indices[currentMode] || 0;
    if (clamped === prev) {
      if (direction === undefined && doc.kind === 'epub' && epubPart !== part) {
        stopActiveSpeech();
        showEpubPart(part);
        return true;
      }
      return false;
    }
    stopActiveSpeech();
    indices[currentMode] = clamped;
    if (doc.kind === 'epub') epubPart = part;
    render({ animate: true, direction: direction ?? (clamped >= prev ? 1 : -1) });
    return true;
  }

  function updatePager(sectionCount, index, part = 0, partCount = 1) {
    const label = $('position-label');
    const pageNumber = sectionCount ? `Page ${index + 1} of ${sectionCount}` : 'No content';
    if (label.textContent !== pageNumber) label.textContent = pageNumber;
    const partLabel = $('part-label');
    const partNumber = partCount > 1 ? `Part ${part + 1} of ${partCount}` : '';
    if (partLabel.textContent !== partNumber) partLabel.textContent = partNumber;
    partLabel.hidden = !partNumber;
    const previous = $('prev-btn');
    const next = $('next-btn');
    const focused = document.activeElement;
    previous.disabled = index === 0 && part === 0;
    next.disabled = index >= sectionCount - 1 && part >= partCount - 1;
    if (focused === previous && previous.disabled && !next.disabled) next.focus({ preventScroll: true });
    if (focused === next && next.disabled && !previous.disabled) previous.focus({ preventScroll: true });
  }

  function epubPageBoundaries(flow, range) {
    const bounds = flow.getBoundingClientRect();
    const stride = bounds.width + (parseFloat(getComputedStyle(flow).columnGap) || 0);
    const rtl = getComputedStyle(flow).direction === 'rtl';
    const columnFor = rect => Math.max(0, Math.floor(((rtl ? bounds.right - rect.right : rect.left - bounds.left) + .5) / stride));
    const boundaries = [[flow, 0]];
    let column = 0;
    // Work in source order so each boundary splits a DOM range, including inside a paragraph.
    const walker = document.createTreeWalker(flow, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const rect = node.getClientRects()[0];
        if (!rect || columnFor(rect) <= column) continue;
        column = columnFor(rect);
        range.setStartBefore(node);
        boundaries.push([range.startContainer, range.startOffset]);
        continue;
      }
      if (!node.data.trim()) continue;
      range.selectNodeContents(node);
      const columns = new Set(Array.from(range.getClientRects(), columnFor));
      for (const next of columns) {
        if (next <= column) continue;
        let low = 1;
        let high = node.length;
        while (low < high) {
          const mid = Math.floor((low + high) / 2);
          range.setEnd(node, mid);
          if (Array.from(range.getClientRects()).some(rect => columnFor(rect) >= next)) high = mid;
          else low = mid + 1;
        }
        boundaries.push([node, low - 1]);
        column = next;
      }
    }
    boundaries.push([flow, flow.childNodes.length]);
    return boundaries;
  }

  function paginateEpub(section, content, sectionIndex = indices.epub) {
    const flow = document.createElement('div');
    flow.className = 'epub-page-flow';
    flow.innerHTML = section?.html || '';
    markEpubLinks(flow, sectionIndex);
    for (const image of flow.querySelectorAll('img')) image.loading = 'eager';
    for (const list of flow.querySelectorAll('ol')) {
      Array.from(list.children).filter(item => item.tagName === 'LI').forEach((item, i) => { item.value = list.start + i; });
    }
    const range = document.createRange();
    const { width: contentWidth, height } = content.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(content).columnGap) || 0;
    const width = (contentWidth - gap * (visiblePageCount() - 1)) / visiblePageCount();
    const imageOnly = !flow.textContent.trim() && flow.querySelectorAll('img').length === 1;
    if (!width || !height || imageOnly || typeof range.getClientRects !== 'function') return [flow];

    // Measure the original text outside the widget's content scope. The visible DOM never participates in pagination.
    const probe = document.createElement('div');
    probe.className = 'reader-content epub-measure';
    probe.setAttribute('aria-hidden', 'true');
    probe.setAttribute('data-uaw-ignore', '');
    probe.setAttribute('data-simple-ignore', '');
    probe.inert = true;
    probe.dir = content.dir || 'ltr';
    probe.lang = content.lang;
    probe.style.width = `${width}px`;
    probe.style.height = `${height}px`;
    probe.append(flow);
    content.after(probe);
    try {
      // A split block can wrap one extra line when it starts as a standalone page.
      const lineHeight = parseFloat(getComputedStyle(probe).lineHeight) || 0;
      probe.style.height = `${Math.max(lineHeight, height - lineHeight)}px`;
      const boundaries = epubPageBoundaries(flow, range);
      if (boundaries.length === 2) return [flow];
      return boundaries.slice(0, -1).map((start, i) => {
        range.setStart(...start);
        range.setEnd(...boundaries[i + 1]);
        let fragment = range.cloneContents();
        const ancestor = range.commonAncestorContainer;
        for (let parent = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentElement : ancestor;
          parent !== flow; parent = parent.parentElement) {
          const wrapper = parent.cloneNode(false);
          wrapper.append(fragment);
          fragment = wrapper;
        }
        const page = flow.cloneNode(false);
        page.append(fragment);
        return page;
      });
    } finally {
      probe.remove();
    }
  }

  function showEpubPart(part) {
    const content = $('reader-content');
    renderedPageCount = visiblePageCount();
    epubPart = Math.min(Math.max(0, part), epubPages.length - 1);
    const spread = visiblePages();
    content.classList.toggle('is-image-page', visiblePageCount() === 1 && !epubPages[epubPart].textContent.trim() && epubPages[epubPart].querySelectorAll('img').length === 1);
    const pages = spread.map(position => {
      const page = position.pages[position.part].cloneNode(true);
      if (visiblePageCount() === 1) return page;
      const pane = document.createElement('section');
      pane.className = 'epub-spread-page';
      pane.tabIndex = 0;
      pane.setAttribute('aria-label', `Page ${position.index + 1}, part ${position.part + 1}`);
      pane.classList.toggle('is-image-page', !page.textContent.trim() && page.querySelectorAll('img').length === 1);
      const chapter = docs.epub.chapters[position.index];
      pane.lang = chapter.lang || docs.epub.metadata.language || '';
      pane.dir = chapter.dir || content.dir || 'ltr';
      pane.append(page);
      return pane;
    });
    content.replaceChildren(...pages);
    content.scrollTop = 0;
    const count = docs.epub.chapters.length;
    const index = indices.epub;
    updatePager(count, index, epubPart, epubPages.length);
    const last = spread.at(-1);
    if (spread.length === 2) {
      if (last.index !== index) $('position-label').textContent = `Pages ${index + 1}–${last.index + 1} of ${count}`;
      else $('part-label').textContent = `Parts ${epubPart + 1}–${last.part + 1} of ${epubPages.length}`;
    }
    $('next-btn').disabled = !adjacentPage(last, 1);
    saveProgress(Math.round((index + (epubPart + 1) / epubPages.length) / count * 100), index);
    content.dispatchEvent(new Event('epubpagechange'));
    requestAnimationFrame(refreshWidget);
  }

  function followEpubLink(link) {
    const doc = activeDoc();
    const index = doc.chapters.findIndex(chapter => chapter.path === link.dataset.epubHref);
    if (index < 0) return;
    const content = $('reader-content');
    if (reading.layout === 'scroll') {
      const chapter = content.querySelector(`[data-reader-chapter="${index}"]`);
      let hash = link.dataset.epubHash || '';
      try { hash = decodeURIComponent(hash); } catch { /* Use the literal anchor. */ }
      const target = hash ? chapter?.querySelector(`#${CSS.escape(hash)}`) : chapter;
      target?.scrollIntoView({ block: 'start' });
      return;
    }
    if (index !== indices.epub) navigateTo(index);
    let hash = link.dataset.epubHash || '';
    try { hash = decodeURIComponent(hash); } catch { /* Use the literal anchor. */ }
    const selector = hash && `#${CSS.escape(hash)}`;
    const part = selector ? epubPages.findIndex(page => page.querySelector(selector)) : 0;
    if (part >= 0 && part !== epubPart) showEpubPart(part);
    const target = selector && content.querySelector(selector);
    if (target) {
      content.scrollTop += target.getBoundingClientRect().top - content.getBoundingClientRect().top;
      if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    } else {
      if (epubPart !== 0) showEpubPart(0);
      content.focus({ preventScroll: true });
    }
  }

  function render({ animate = false, direction = 1 } = {}) {
    document.querySelectorAll('.mode-tab').forEach(tab => {
      const active = tab.dataset.mode === currentMode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    const doc = activeDoc();
    const empty = $('empty-state');
    const paperHeader = $('paper-header');
    const content = $('reader-content');
    const paperFooter = $('paper-footer');
    const tocPanel = $('toc-panel');
    const auditPanel = $('audit-panel');
    const epubOpen = doc?.kind === 'epub';
    document.body.classList.toggle('epub-open', epubOpen);
    content.classList.toggle('reader-scroll', reading.layout === 'scroll');
    if (!epubOpen) setReadingSettingsOpen(false);
    syncUploadControls();
    $('drop-zone').hidden = epubOpen;
    $('reader-sidebar-toggle').hidden = !epubOpen;
    if (epubOpen) {
      content.tabIndex = 0;
      content.setAttribute('aria-label', 'Current EPUB page');
    } else {
      content.removeAttribute('tabindex');
      content.removeAttribute('aria-label');
    }
    content.classList.remove('is-image-page', 'is-turning');

    if (!doc) {
      empty.hidden = false;
      paperHeader.hidden = true;
      content.hidden = true;
      content.replaceChildren();
      paperFooter.hidden = true;
      tocPanel.hidden = true;
      auditPanel.hidden = true;
      $('doc-title').textContent = '';
      $('doc-author').textContent = '';
      $('section-count').textContent = '0';
      $('toc-list').replaceChildren();
      $('audit-list').replaceChildren();
      tocDocument = null;


      $('empty-title').textContent = 'Upload an EPUB file to start reading';
      $('empty-desc').innerHTML = 'Drop a <code>.epub</code> file here or click below to open and read it with pluga11y.';
      $('empty-upload-btn').textContent = 'Choose .epub file';
      requestAnimationFrame(refreshWidget);
      return;
    }

    const sections = activeSections(doc);
    let idx = indices[currentMode] || 0;
    if (idx < 0 || idx >= sections.length) idx = 0;
    indices[currentMode] = idx;

    empty.hidden = true;
    paperHeader.hidden = epubOpen;
    content.hidden = false;
    paperFooter.hidden = false;
    tocPanel.hidden = false;
    auditPanel.hidden = false;

    $('doc-title').textContent = epubOpen ? '' : doc.metadata.title || 'Untitled document';
    $('doc-author').textContent = !epubOpen && doc.metadata.author && doc.metadata.author !== 'Unknown author' ? `By ${doc.metadata.author}` : '';
    $('doc-author').hidden = !$('doc-author').textContent;

    // Keep the section buttons in place while paging so keyboard focus survives.
    $('toc-heading').textContent = 'Chapters';
    $('section-count').textContent = String(sections.length);
    const tocList = $('toc-list');
    if (tocDocument !== doc) {
      tocList.replaceChildren();
      sections.forEach((item, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toc-item';
        const num = document.createElement('span');
        num.className = 'toc-num';
        num.textContent = String(i + 1).padStart(2, '0');
        num.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = item.title || `${epubOpen ? 'Chapter' : 'Page'} ${i + 1}`;
        btn.append(num, label);
        btn.addEventListener('click', () => {
          navigateTo(i);
          if (epubOpen) {
            setContentsOpen(false);
            $('reader-sidebar-toggle').focus({ preventScroll: true });
          }
        });
        tocList.append(btn);
      });
      renderAudit(doc.audit);
      tocDocument = doc;
    }
    Array.from(tocList.children).forEach((button, index) => {
      button.classList.toggle('active', index === idx);
      button.setAttribute('aria-current', index === idx ? 'page' : 'false');
    });

    // Render current file section inside #reader-content ONLY, preserving lang/dir
    const section = sections[idx];
    const lang = section?.lang || doc.metadata?.language || '';
    const dir = section?.dir || '';
    if (lang) content.setAttribute('lang', lang); else content.removeAttribute('lang');
    if (dir) content.setAttribute('dir', dir); else content.removeAttribute('dir');
    if (epubOpen) {
      if (reading.layout === 'scroll') renderScroll();
      else {
        epubPages = paginateEpub(section, content);
        if (readingAnchor) epubPart = partForOffset(readingAnchor.offset);
        showEpubPart(epubPart);
      }
      readingAnchor = null;
    }

    if (animate) animateTurn(direction);

    if (!epubOpen) {
      updatePager(sections.length, idx);
      requestAnimationFrame(refreshWidget);
    }
  }

  async function handleFile(file, savedRecord = null) {
    if (!file || uploadLocked()) return;
    const name = file.name.toLowerCase();
    if (!name.endsWith(`.${currentMode}`)) {
      setStatus('Please choose an .epub file for EPUB Reader Accessibility.', true);
      return;
    }

    readerInteracted = true;
    pendingUpload?.controller.abort();
    const record = savedRecord || { id: `${Date.now()}-${Math.random()}`, file };
    const upload = { kind: 'epub', fileName: file.name, controller: new AbortController(), record };
    pendingUpload = upload;
    syncUploadControls();
    setStatus(`Loading ${file.name}…`);
    try {
      const format = 'EPUB';
      const parser = window.Pluga11yEpubParser;
      if (!parser) throw new Error(`${format} parser failed to load.`);
      const parsed = await parser.parseFile(file, { signal: upload.controller.signal });
      if (pendingUpload !== upload) return;
      if (!savedRecord) {
        await storedReader(state => {
          state.files[upload.kind] = record;
          state.mode = upload.kind;
        }, upload.controller.signal);
        if (pendingUpload !== upload) return;
        savedUploads[upload.kind] = record;
        epubSessionId = record.id;
        try { sessionStorage.setItem(epubSessionKey, record.id); } catch { /* Reload recovery requires session storage. */ }
      }
      pendingUpload = null;
      stopActiveSpeech();

      const doc = { ...parsed, metadata: { ...parsed.metadata, fileName: upload.fileName } };
      docs[currentMode] = doc;
      const resumeEpub = savedRecord && reloadReader;
      indices[currentMode] = resumeEpub ? restoreSectionIndex(doc) : 0;
      epubPart = 0;
      if (resumeEpub) {
          try {
            const saved = JSON.parse(localStorage.getItem(progressKey(doc)) || 'null');
            if (Number.isInteger(saved?.part) && saved.part >= 0) epubPart = saved.part;
            if (reading.layout === 'scroll' && Number.isInteger(saved?.offset) && saved.offset >= 0) readingAnchor = { index: indices.epub, offset: saved.offset };
          } catch { /* Use the first part if saved progress is invalid. */ }
      }
      syncReaderContext(currentMode);
      setContentsOpen(false);
      render({ animate: !savedRecord, direction: 1 });
      const count = activeSections(parsed).length;
      setStatus(`Loaded ${count} ${count === 1 ? "page" : "pages"}.`);
      window.AccessEase?.status?.(`Loaded EPUB "${parsed.metadata.title}" (${count} pages).`);
      window.scrollTo(0, 0);
    } catch (error) {
      if (pendingUpload === upload) {
        pendingUpload = null;
        if (savedRecord) {
          savedUploads[upload.kind] = null;
          void storedReader(state => {
            if (state.files[upload.kind]?.id === savedRecord.id) delete state.files[upload.kind];
          });
        }
        syncUploadControls();
        setStatus(error?.message || 'Unable to read this file.', true);
      }
    }
  }

  function triggerPicker() {
    if (uploadLocked()) return;
    readerInteracted = true;
    const input = $('file-input');
    input.value = '';
    input.accept = '.epub,application/epub+zip';
    input.click();
  }

  $('prev-btn').addEventListener('click', () => stepSection(-1));
  $('reader-settings-toggle').addEventListener('click', () => {
    const open = $('reader-settings').hidden;
    setReadingSettingsOpen(open);
    if (open) $('reader-settings').querySelector('button').focus();
  });
  $('reader-settings-close').addEventListener('click', () => {
    setReadingSettingsOpen(false);
    $('reader-settings-toggle').focus({ preventScroll: true });
  });
  for (const key of ['theme', 'font', 'layout']) {
    document.querySelectorAll(`button[data-reader-${key}]`).forEach(button => {
      button.addEventListener('click', () => changeReadingPreference(key, button.getAttribute(`data-reader-${key}`)));
    });
  }
  $('reader-size-down').addEventListener('click', () => changeReadingPreference('size', Math.max(12, reading.size - 2)));
  $('reader-size-up').addEventListener('click', () => changeReadingPreference('size', Math.min(32, reading.size + 2)));
  $('reader-size-reset').addEventListener('click', () => changeReadingPreference('size', 16));
  $('reader-settings-reset').addEventListener('click', () => {
    if (!docs.epub) return;
    readingAnchor = captureReadingAnchor();
    indices.epub = readingAnchor.index;
    defaultSizeAnchor = null;
    Object.assign(reading, readingDefaults);
    stopActiveSpeech();
    applyReadingPreferences();
    render();
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#reader-settings,#reader-settings-toggle')) setReadingSettingsOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('reader-settings').hidden) {
      setReadingSettingsOpen(false);
      $('reader-settings-toggle').focus();
    }
  });
  let scrollFrame = 0;
  $('reader-content').addEventListener('scroll', () => {
    if (reading.layout !== 'scroll' || !docs.epub || scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (reading.layout !== 'scroll' || !docs.epub) return;
      const anchor = captureReadingAnchor();
      indices.epub = anchor.index;
      defaultSizeAnchor = null;
      updatePager(docs.epub.chapters.length, anchor.index);
      saveProgress(Math.round((anchor.index + 1) / docs.epub.chapters.length * 100), anchor.index);
    });
  });
  $('next-btn').addEventListener('click', () => stepSection(1));
  $('close-epub-btn').addEventListener('click', closeEpub);
  $('reader-sidebar-toggle').addEventListener('click', event => {
    setContentsOpen(event.currentTarget.getAttribute('aria-expanded') !== 'true');
  });
  $('reader-content').addEventListener('click', event => {
    if (currentMode !== 'epub' || !activeDoc()) return;
    const link = event.target.closest('a[data-epub-href]');
    if (!link) return;
    event.preventDefault();
    followEpubLink(link);
  });
  // Keyboard Left/Right navigation for smooth reading when not typing or using widget.
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || !activeDoc() || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target instanceof Element && (target.closest('input,textarea,select,button,a,[contenteditable="true"],#accessease-widget'))) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepSection(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepSection(-1);
    }
  });

  $('upload-epub-btn').addEventListener('click', triggerPicker);

  $('empty-upload-btn').addEventListener('click', triggerPicker);
  $('file-input').addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    handleFile(file);
  });

  // Drag-and-drop on sidebar upload box AND main empty dropzone
  for (const zone of [$('drop-zone'), $('empty-state')]) {
    ['dragenter', 'dragover'].forEach(evt => {
      zone.addEventListener(evt, event => { event.preventDefault(); if (!uploadLocked()) zone.classList.add('is-dragover'); });
    });
    ['dragleave', 'drop'].forEach(evt => {
      zone.addEventListener(evt, event => { event.preventDefault(); zone.classList.remove('is-dragover'); });
    });
    zone.addEventListener('drop', event => {
      const file = event.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    });
  }

  for (const type of ['dragover', 'drop']) {
    document.addEventListener(type, event => {
      if (uploadLocked() && Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
    });
  }

  window.addEventListener('pageshow', event => {
    if (!event.persisted || currentMode !== 'epub') return;
    closeEpub();
    window.scrollTo(0, 0);
  });

  function updateViewportZoom() {
    const zoomed = (window.visualViewport?.scale || 1) > 1.01 || (window.outerWidth > 0 && window.innerWidth > 0 && window.outerWidth / window.innerWidth > 1.1);
    $('reader-content').classList.toggle('epub-viewport-zoomed', zoomed);
  }
  updateViewportZoom();
  window.visualViewport?.addEventListener('resize', updateViewportZoom);
  window.addEventListener('resize', () => {
    updateViewportZoom();
    const count = visiblePageCount();
    if (count === renderedPageCount) return;
    if (docs.epub && reading.layout !== 'scroll') {
      readingAnchor = captureReadingAnchor();
      render();
    }
  });

  if (reloadReader) {
    try {
      const saved = JSON.parse(sessionStorage.getItem('accessease.reader.appearance') || 'null');
      if (saved) {
        if (Number.isInteger(saved.size) && saved.size >= 12 && saved.size <= 32) reading.size = saved.size;
        if (['default', 'serif', 'tamil', 'sans'].includes(saved.font)) reading.font = saved.font;
        if (['default', 'nocturne'].includes(saved.theme)) reading.theme = saved.theme;
        if (['scroll', 'spread'].includes(saved.layout)) reading.layout = saved.layout;
      }
    } catch { /* Use defaults when preferences are unavailable. */ }
  }
  applyReadingPreferences();
  render();
  void restoreSavedReader();
})();
