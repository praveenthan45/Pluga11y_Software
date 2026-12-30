'use strict';

window.Pluga11yEpubTools = function createEpubTools({ content, position, goTo, followNarration, getChapter }) {
  const $ = id => document.getElementById(id);
  const status = text => { $('reader-tools-status').textContent = text; };
  const hiddenContent = '[hidden],[inert],[aria-hidden="true"]';
  let book, key, resume, marks = [], images = [], searchRun = 0;
  let previewWidth = 100, previewTrigger;
  let audio, clipIndex = 0, clips = [], playing = '', paused = false;
  let spokenNode;

  function makeButton(label, click) {
    const button = document.createElement('button');
    button.className = 'button secondary';
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', click);
    return button;
  }

  function renderBookmarks() {
    $('reader-bookmarks').replaceChildren(...marks.map(mark => {
      const li = document.createElement('li');
      const open = makeButton(mark.label, () => goTo(mark));
      const remove = makeButton('Remove', () => {
        marks = marks.filter(entry => entry !== mark);
        updateBookmarks();
        $('reader-bookmark').focus();
        status('Bookmark removed.');
      });
      remove.setAttribute('aria-label', `Remove bookmark ${mark.label}`);
      li.append(open, remove);
      return li;
    }));
  }

  function updateBookmarks() {
    try { localStorage.setItem(`${key}::bookmarks`, JSON.stringify(marks)); }
    catch { status('Browser storage is unavailable. Bookmarks are available for this session.'); }
    renderBookmarks();
  }

  function positionLabel(at) {
    return `Page ${at.index + 1}${at.part ? `, part ${at.part + 1}` : ''} · ${book.chapters[at.index].title}`;
  }

  function load(next, storageKey, previous) {
    book = next;
    key = storageKey;
    resume = previous;
    if (resume?.index === 0 && !resume.part && !resume.offset) resume = null;
    $('reader-resume').hidden = !resume;
    $('reader-fullscreen').hidden = !document.fullscreenEnabled;
    $('reader-book-tools').hidden = false;
    $('reader-book-title').textContent = book.metadata.title || '';
    $('reader-book-author').textContent = book.metadata.author || '';
    $('reader-book-description').textContent = book.metadata.summary || book.metadata.description || '';
    const cover = $('reader-cover');
    cover.hidden = !book.metadata.cover;
    if (book.metadata.cover) cover.src = book.metadata.cover;
    try {
      const saved = JSON.parse(localStorage.getItem(`${key}::bookmarks`) || '[]');
      marks = Array.isArray(saved) ? saved.filter(mark => Number.isInteger(mark?.index) && book.chapters[mark.index] &&
        Number.isInteger(mark.offset) && mark.offset >= 0 && typeof mark.label === 'string').slice(0, 50) : [];
    } catch { marks = []; }
    renderBookmarks();
  }

  function clear() {
    searchRun++;
    stop();
    book = null;
    images = [];
    $('reader-book-tools').hidden = true;
    $('reader-search-query').value = '';
    $('reader-search-results').replaceChildren();
    $('reader-bookmarks').replaceChildren();
    $('reader-image-choice').replaceChildren();
    $('reader-cover').removeAttribute('src');
    if ($('reader-image-dialog').open) $('reader-image-dialog').close();
    status('');
  }

  function imageLabel(image, number) {
    const label = image.getAttribute('alt') || image.getAttribute('aria-label') ||
      image.closest('figure')?.querySelector('figcaption')?.textContent || '';
    return label.trim().slice(0, 90) || `Image ${number + 1}`;
  }

  function update() {
    if (!book) return;
    const current = getChapter();
    const root = current.element || content;
    const showImages = Array.from(root.querySelectorAll('img[src]')).filter(image =>
      !image.closest(`${hiddenContent},[role="presentation"],[role="none"]`) &&
      (image.getAttribute('alt') !== '' || image.hasAttribute('aria-label') || image.hasAttribute('aria-description')));
    const choice = $('reader-image-choice');
    if (images.length !== showImages.length || images.some((image, index) => image !== showImages[index])) {
      images = showImages;
      choice.replaceChildren(...images.map((image, index) => new Option(imageLabel(image, index), index)));
    }
    $('reader-image-tools').hidden = !images.length || typeof $('reader-image-dialog').showModal !== 'function';
    $('reader-read-page').hidden = !window.AccessEase?.epubSpeech;
    $('reader-play-book-audio').hidden = !current.section?.narration?.length;
  }

  function setAudioButtons() {
    $('reader-pause-audio').hidden = !playing;
    $('reader-stop-audio').hidden = !playing;
    $('reader-pause-audio').textContent = paused ? 'Resume playback' : 'Pause';
  }

  function highlight(node) {
    spokenNode?.classList.remove('epub-speaking');
    spokenNode = node || null;
    spokenNode?.classList.add('epub-speaking');
    if (spokenNode) spokenNode.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  function stop() {
    const previous = playing;
    playing = '';
    paused = false;
    if (previous === 'speech') window.AccessEase.epubSpeech.stop();
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio = null;
    }
    clips = [];
    highlight(null);
    setAudioButtons();
  }

  function readBlocks(root) {
    const blocks = [];
    const selection = window.getSelection();
    const selected = selection && !selection.isCollapsed && content.contains(selection.anchorNode) && content.contains(selection.focusNode)
      ? selection.getRangeAt(0) : null;
    const visibility = new WeakMap();
    const readable = element => {
      if (!element || element === root) return true;
      if (!visibility.has(element)) {
        const style = getComputedStyle(element);
        visibility.set(element, style.display !== 'none' && style.visibility !== 'hidden' && readable(element.parentElement));
      }
      return visibility.get(element);
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      if (!element || element.closest(hiddenContent) || !readable(element) || (selected && !selected.intersectsNode(node))) continue;
      if (element.closest('details:not([open])') && !element.closest('summary')) continue;
      let raw = '';
      if (node.nodeType === Node.TEXT_NODE) {
        const from = selected?.startContainer === node ? selected.startOffset : 0;
        const to = selected?.endContainer === node ? selected.endOffset : node.length;
        raw = node.data.slice(from, to);
      } else if (node.matches('img') && !node.closest('[role="none"],[role="presentation"]')) {
        raw = node.getAttribute('alt') || node.getAttribute('aria-label') || node.getAttribute('aria-description') || '';
        const caption = node.closest('figure')?.querySelector('figcaption')?.textContent.trim();
        if (caption === raw.trim()) raw = '';
        else if (raw) raw = ` ${raw} `;
      }
      if (!raw.trim()) continue;
      const block = element.closest('p, h2, h3, h4, h5, h6, li, td, th, figcaption, blockquote, pre, summary') || element;
      const lang = element.closest('[lang]')?.lang || document.documentElement.lang || 'en';
      const previous = blocks.at(-1);
      if (previous?.element === block && previous.lang === lang) previous.text += raw;
      else blocks.push({ text: raw, lang, element: block });
    }
    return blocks;
  }

  function readPage() {
    const speech = window.AccessEase?.epubSpeech;
    if (!speech) return;
    stop();
    const blocks = readBlocks(getChapter().element || content);
    if (!blocks.length) { status('There is no readable text at this position.'); return; }
    playing = 'speech';
    const started = speech.read(blocks, {
      onBlock: block => highlight(block.element),
      onEnd: message => {
        if (playing !== 'speech') return;
        stop();
        if (message) status(message);
      },
    });
    if (!started) { stop(); status('Speech playback is unavailable in this browser.'); return; }
    setAudioButtons();
    status('Reading aloud.');
  }

  function startClip() {
    const clip = clips[clipIndex];
    if (!clip) { stop(); status('Finished book narration.'); return; }
    const player = audio;
    player.onloadedmetadata = () => {
      if (player !== audio || clips[clipIndex] !== clip) return;
      player.currentTime = Math.min(clip.start, player.duration);
    };
    player.ontimeupdate = () => {
      if (player === audio && clips[clipIndex] === clip && clip.end !== null && player.currentTime >= clip.end) {
        clipIndex++;
        startClip();
      }
    };
    player.onended = () => { if (player === audio && clips[clipIndex] === clip) { clipIndex++; startClip(); } };
    player.src = clip.src;
    highlight(clip.anchor ? followNarration(clip.anchor) : null);
    player.play().catch(() => {
      if (player !== audio || clips[clipIndex] !== clip) return;
      stop();
      status('The browser could not play this narration clip.');
    });
  }

  function playNarration() {
    stop();
    clips = getChapter().section?.narration || [];
    if (!clips.length) return;
    audio = document.createElement('audio');
    clipIndex = 0;
    playing = 'book';
    setAudioButtons();
    status('Playing book narration.');
    startClip();
  }

  $('reader-search').addEventListener('submit', async event => {
    event.preventDefault();
    const query = $('reader-search-query').value.trim();
    if (!book || !query) return;
    const run = ++searchRun;
    const sections = book.chapters;
    const escaped = query.split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(escaped.join('\\s+'), 'giu');
    const results = $('reader-search-results');
    results.replaceChildren();
    status('Searching the book…');
    for (let index = 0; index < sections.length && results.children.length < 100; index++) {
      const template = document.createElement('template');
      template.innerHTML = sections[index].html || '';
      const text = template.content.textContent;
      for (const hit of text.matchAll(pattern)) {
        const item = document.createElement('li');
        const snippet = text.slice(Math.max(0, hit.index - 34), hit.index + hit[0].length + 48).trim();
        item.append(makeButton(`Page ${index + 1} · ${snippet}`, () => goTo({ index, offset: hit.index }, hit[0].length)));
        results.append(item);
        if (results.children.length === 100) break;
      }
      if (index % 12 === 11) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (run !== searchRun) return;
      }
    }
    const count = results.children.length;
    status(count === 100 ? 'Showing the first 100 matches.' : count === 1 ? '1 match.' : `${count} matches.`);
  });
  $('reader-resume').addEventListener('click', () => {
    if (resume) goTo(resume);
    resume = null;
    $('reader-resume').hidden = true;
  });
  $('reader-bookmark').addEventListener('click', () => {
    const at = position();
    const label = positionLabel(at);
    if (marks.some(mark => mark.index === at.index && mark.offset === at.offset && mark.part === at.part)) { status('This position is already bookmarked.'); return; }
    if (marks.length >= 50) { status('Remove a bookmark before adding another.'); return; }
    marks.push({ ...at, label });
    updateBookmarks();
    status('Bookmark added.');
  });
  $('reader-fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { status('Full screen is unavailable.'); }
  });
  document.addEventListener('fullscreenchange', () => {
    $('reader-fullscreen').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
  });
  const dialog = $('reader-image-dialog');
  const updateZoom = () => {
    $('reader-preview-img').style.width = `${previewWidth}%`;
    $('reader-image-zoom').value = `${previewWidth}%`;
    $('reader-image-smaller').disabled = previewWidth <= 50;
    $('reader-image-larger').disabled = previewWidth >= 400;
  };
  $('reader-image-preview').addEventListener('click', event => {
    const image = images[Number($('reader-image-choice').value)];
    if (!image) return;
    const preview = $('reader-preview-img');
    preview.src = image.currentSrc || image.src;
    preview.alt = image.getAttribute('alt') || image.getAttribute('aria-label') || '';
    const caption = image.closest('figure')?.querySelector('figcaption')?.textContent?.trim();
    const description = image.getAttribute('aria-description')?.trim();
    $('reader-preview-description').textContent = [...new Set([preview.alt, description, caption ? `Caption: ${caption}` : ''].filter(Boolean))].join('\n');
    previewTrigger = event.currentTarget;
    previewWidth = 100;
    updateZoom();
    dialog.showModal();
    dialog.querySelector('form button').focus();
  });
  $('reader-image-smaller').addEventListener('click', () => { previewWidth = Math.max(50, previewWidth - 25); updateZoom(); });
  $('reader-image-larger').addEventListener('click', () => { previewWidth = Math.min(400, previewWidth + 25); updateZoom(); });
  dialog.addEventListener('close', () => {
    $('reader-preview-img').removeAttribute('src');
    if (book) previewTrigger?.focus({ preventScroll: true });
    previewTrigger = null;
  });
  $('reader-read-page').addEventListener('click', readPage);
  $('reader-play-book-audio').addEventListener('click', playNarration);
  $('reader-stop-audio').addEventListener('click', stop);
  $('reader-pause-audio').addEventListener('click', () => {
    if (!playing) return;
    paused = !paused;
    if (playing === 'speech') window.AccessEase.epubSpeech.pause(paused);
    else if (paused) audio?.pause();
    else audio?.play().catch(() => { stop(); status('Unable to resume narration.'); });
    setAudioButtons();
  });
  return { load, update, clear, stop };
};
