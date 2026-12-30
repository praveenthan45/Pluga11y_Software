import { isDocumentContext } from './contextAdapter.js';
import { directEpubDescription } from '../server/epubDescription.mjs';

function textFromIdRefs(doc, value) {
  if (!value) return '';
  const parts = [];
  for (const id of String(value).trim().split(/\s+/)) {
    if (!id) continue;
    const node = doc.getElementById?.(id);
    const text = node?.textContent?.replace(/\s+/g, ' ').trim();
    if (text) parts.push(text);
  }
  return parts.join(' ').trim();
}

function isDecorative(el) {
  const role = (el.getAttribute('role') || '').trim().toLowerCase();
  if (role === 'presentation' || role === 'none') return true;
  if (el.closest('[aria-hidden="true"]')) return true;
  return false;
}

function findSiblingCaption(el) {
  const figure = el.closest('figure');
  const figcap = figure?.querySelector('figcaption')?.textContent?.replace(/\s+/g, ' ').trim();
  if (figcap) return figcap;
  // Many EPUB books (including Project Gutenberg) place captions in a sibling element
  // marked with data-epub-caption rather than <figcaption>.
  const image = el.closest('a,picture') || el;
  const next = [el.nextElementSibling, image.nextElementSibling].find(node => node?.hasAttribute('data-epub-caption'));
  const nextCaption = next?.textContent?.replace(/\s+/g, ' ').trim();
  if (nextCaption) return nextCaption;
  const wrapper = el.parentElement;
  if (wrapper && wrapper.querySelectorAll('img,svg').length === 1) {
    const cap = wrapper.querySelector('[data-epub-caption]')?.textContent?.replace(/\s+/g, ' ').trim();
    if (cap) return cap;
  }
  return '';
}

function isPlaceholderDescription(value) {
  const text = value.replace(/^(?:label|title|caption):\s*/i, '').replace(/\s+/g, ' ').trim();
  return /^(?:an?\s+)?(?:figure|image|illustration|photo(?:graph)?|picture|graphic)(?:\s+(?:[\d.ivxlcdm]+|placeholder))?[\s.:]*$/i.test(text) ||
    /^(?:figure|image|illustration|photo(?:graph)?|picture)\s+illustrating\b.+\(\s*page\s+[\w.-]+\s*\)[.\s]*$/i.test(text) ||
    /^(?:page|p\.)\s*[\divxlcdm]+[.\s]*$/i.test(text);
}

function usableEpubDescription(value) {
  const text = directEpubDescription(value);
  if (!text || isPlaceholderDescription(text) ||
      /^(?:image description unavailable\b|no image description\b|i (?:cannot|can’t|can't|am unable to)\b)/i.test(text)) return '';
  return text;
}

function resolveDocumentImageInfo(el, doc, rect, useEpubMetadata, describedBy, preserveAuthor = false) {
  if (isDecorative(el)) return { kind: 'decorative', text: '' };
  const isSvg = el.localName?.toLowerCase() === 'svg';
  let hasPlaceholder = false;
  const usable = value => {
    if (!value?.trim()) return false;
    if (!useEpubMetadata || preserveAuthor || !isPlaceholderDescription(value)) return true;
    hasPlaceholder = true;
    return false;
  };
  const altAttr = el.getAttribute('alt');
  if (usable(altAttr)) {
    return { kind: 'described', text: altAttr.trim(), source: 'alt' };
  }
  if (useEpubMetadata) {
    const description = [textFromIdRefs(doc, describedBy), el.getAttribute('aria-description')?.trim()].find(usable);
    if (description) return { kind: 'described', text: description, source: 'aria-description' };
  }
  const labelled = textFromIdRefs(doc, el.getAttribute('aria-labelledby'));
  if (usable(labelled)) return { kind: 'described', text: /^label:\s*/i.test(labelled) ? labelled : `Label: ${labelled}`, source: 'aria-labelledby' };
  const ariaLabel = el.dataset?.aeAiAlt === 'true' ? '' : el.getAttribute('aria-label')?.trim();
  if (usable(ariaLabel)) return { kind: 'described', text: /^label:\s*/i.test(ariaLabel) ? ariaLabel : `Label: ${ariaLabel}`, source: 'aria-label' };
  if (isSvg) {
    const titleNode = [...el.getElementsByTagName('*')].find(child => child.localName?.toLowerCase() === 'title');
    const descNode = [...el.getElementsByTagName('*')].find(child => child.localName?.toLowerCase() === 'desc');
    const svgDescription = descNode?.textContent?.trim();
    const svgText = ((useEpubMetadata && svgDescription) || titleNode?.textContent || svgDescription || '').replace(/\s+/g, ' ').trim();
    if (usable(svgText)) return { kind: 'described', text: svgText, source: 'svg' };
  }
  const titleAttr = el.getAttribute('title')?.trim();
  if (usable(titleAttr)) return { kind: 'described', text: /^title:\s*/i.test(titleAttr) ? titleAttr : `Title: ${titleAttr}`, source: 'title' };
  const caption = findSiblingCaption(el);
  const explicitlyEmpty = !isSvg && altAttr !== null && altAttr.trim() === '' && el.getAttribute('data-ae-missing-alt') !== 'true';
  if (preserveAuthor && explicitlyEmpty && !el.closest('a[href]')) return { kind: 'decorative', text: '' };
  if (preserveAuthor && explicitlyEmpty && el.closest('a[href]')?.textContent.trim()) return { kind: 'decorative', text: '' };
  if (usable(caption)) return { kind: 'described', text: /^caption:\s*/i.test(caption) ? caption : `Caption: ${caption}`, source: 'figcaption', hasPlaceholder };
  if (hasPlaceholder) return { kind: 'missing', text: 'No image description provided.', source: 'placeholder' };
  if (explicitlyEmpty) {
    if (preserveAuthor) return { kind: 'missing', text: 'Empty alt text — no description provided', source: 'empty-alt' };
    // Large content illustrations/covers with empty alt="" and no decorative role/aria-hidden
    // should be flagged honestly instead of silently disappearing.
    const w = rect?.width || el.naturalWidth || Number(el.getAttribute('width')) || 0;
    const h = rect?.height || el.naturalHeight || Number(el.getAttribute('height')) || 0;
    if (w >= 80 && h >= 80) {
      return { kind: 'missing', text: 'Empty alt text — no description provided', source: 'empty-alt' };
    }
    return { kind: 'decorative', text: '' };
  }
  return { kind: 'missing', text: 'Alt text missing', source: 'missing' };
}

const AI_CACHE_PREFIX = 'pluga11y.ai-alt.v4::';
const EPUB_CACHE_PREFIX = 'epub-scene-v3:';
const MAX_AI_EDGE = 1024;
const MAX_EPUB_IMAGE_EDGE = 1536;
const MAX_DIRECT_DATA_CHARS = 250000;
const AI_CONCURRENCY = 3;
const DESCRIPTION_RETRY_DELAYS = [500, 2000];
const MAX_AUTOMATIC_RETRY_WAIT = 120000;
const aiMemoryCache = new Map();
const sourceDescriptions = new Map();
let imageDescriptionId = 0;

function readAiCache(hashKey) {
  if (aiMemoryCache.has(hashKey)) return aiMemoryCache.get(hashKey);
  try {
    const saved = sessionStorage.getItem(AI_CACHE_PREFIX + hashKey);
    if (saved) { aiMemoryCache.set(hashKey, saved); return saved; }
  } catch { /* ignore storage errors */ }
  return '';
}

function writeAiCache(hashKey, alt) {
  aiMemoryCache.set(hashKey, alt);
  try { sessionStorage.setItem(AI_CACHE_PREFIX + hashKey, alt); } catch { /* ignore quota */ }
}

async function hashPayload(data, cryptoObj) {
  try {
    if (cryptoObj?.subtle && typeof TextEncoder === 'function') {
      const digest = await cryptoObj.subtle.digest('SHA-256', new TextEncoder().encode(data));
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* fallback below */ }
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) {
    h ^= data.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${data.length}-${(h >>> 0).toString(16)}`;
}

function waitForImageReady(img, signal) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (img.complete && img.naturalWidth > 0) return Promise.resolve();
  if (img.complete && img.naturalWidth === 0) return Promise.reject(new Error('Image failed to load.'));
  return new Promise((resolve, reject) => {
    const view = img.ownerDocument.defaultView;
    const onLoad = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('Image failed to load.')); };
    const onAbort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    const cleanup = () => {
      view.clearTimeout(timeout);
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const timeout = view.setTimeout(() => { cleanup(); reject(new Error('Image load timed out.')); }, 12000);
    img.addEventListener('load', onLoad, { once: true });
    img.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function rasterizeImage(node, doc, signal, { useOriginal = true, allowGif = true, reencode = false, maxEdge = MAX_AI_EDGE } = {}) {
  const view = doc.defaultView;
  const isSvg = node.localName?.toLowerCase() === 'svg';
  const original = useOriginal ? node.getAttribute('data-epub-alt-src') : null;
  const rawSrc = isSvg ? '' : (original || selectedImageSource(node) || '');

  // Send compact raster data URLs directly without canvas re-encoding when already sized well.
  if (!reencode && rawSrc.length <= MAX_DIRECT_DATA_CHARS) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/i.exec(rawSrc);
    if (match && (allowGif || match[1].toLowerCase() !== 'image/gif')) return { mimeType: match[1].toLowerCase(), data: match[2] };
  }

  let drawable = node;
  if (isSvg) {
    const serialized = new view.XMLSerializer().serializeToString(node);
    const svgBytes = new view.TextEncoder().encode(serialized);
    let bin = '';
    for (let i = 0; i < svgBytes.length; i += 0x8000) bin += String.fromCharCode(...svgBytes.subarray(i, i + 0x8000));
    const tempImg = doc.createElement('img');
    tempImg.src = `data:image/svg+xml;base64,${view.btoa(bin)}`;
    await waitForImageReady(tempImg, signal);
    drawable = tempImg;
  } else if (original) {
    drawable = doc.createElement('img');
    drawable.src = original;
    try {
      await waitForImageReady(drawable, signal);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return rasterizeImage(node, doc, signal, { useOriginal: false, allowGif, reencode, maxEdge });
    }
  } else {
    await waitForImageReady(node, signal);
  }

  const natW = drawable.naturalWidth || Math.round(node.getBoundingClientRect().width) || 0;
  const natH = drawable.naturalHeight || Math.round(node.getBoundingClientRect().height) || 0;
  if (!natW || !natH) throw new Error('Image dimensions unavailable.');

  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  try {
    ctx.drawImage(drawable, 0, 0, width, height);
  } catch {
    throw new Error('Image origin blocks reading pixels.');
  }
  const prefersPng = isSvg || /^data:image\/(png|svg\+xml)/i.test(rawSrc);
  let outMime = prefersPng && !reencode ? 'image/png' : 'image/jpeg';
  let dataUrl;
  try {
    dataUrl = canvas.toDataURL(outMime, 0.86);
    if (outMime === 'image/png' && dataUrl.length > 1_200_000) {
      outMime = 'image/jpeg';
      dataUrl = canvas.toDataURL(outMime, 0.86);
    }
  } catch {
    throw new Error('Image origin blocks reading pixels.');
  }
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('Failed to encode image.');
  return { mimeType: outMime, data: dataUrl.slice(comma + 1) };
}

function nearbyContextText(node) {
  const heading = node.closest('article,section,main')?.querySelector('h1,h2,h3,h4')?.textContent?.replace(/\s+/g, ' ').trim() || '';
  const prevText = node.parentElement?.textContent?.replace(/\s+/g, ' ').trim() || '';
  return [heading, prevText].filter(Boolean).join(' — ').slice(0, 180);
}

function selectedImageSource(node) {
  const src = node.getAttribute('src');
  if (node.hasAttribute('srcset') || node.parentElement?.localName === 'picture') return node.currentSrc || src;
  return src || node.currentSrc;
}

function descriptionSource(node) {
  return node.getAttribute('data-epub-alt-src') || selectedImageSource(node);
}

function imageSourceKey(node) {
  if (node.localName?.toLowerCase() === 'svg') return node.innerHTML;
  return JSON.stringify([selectedImageSource(node), node.getAttribute('src'), node.getAttribute('srcset'), node.getAttribute('sizes'), node.getAttribute('data-epub-alt-src')]);
}

// Display supplied descriptions without inserting boxes into the host layout.
export function showImageAltText({ document: doc = document, host, context = 'website', contentRoot, onSummary, onStatus } = {}) {
  const docMode = isDocumentContext(context);
  const view = doc.defaultView, labels = new Map();
  const epubMode = context === 'epub';
  const preserveAuthor = epubMode && view.AccessEaseConfig?.preserveEpubAltText === true;
  const epubGeneration = view.AccessEaseConfig?.generateEpubAltText;
  const generateDescriptions = context === 'pdf' || (epubMode && epubGeneration !== false);
  const generateEpubDescriptions = epubMode && generateDescriptions;
  const rasterOptions = epubMode ? { allowGif: false, maxEdge: MAX_EPUB_IMAGE_EDGE } : {};
  const layer = doc.createElement('div');
  layer.dataset.accesseaseAltLayer = ''; layer.setAttribute('data-uaw-ignore', ''); layer.setAttribute('aria-hidden', 'true');
  const setStyle = (element, values) => { for (const [property, value] of Object.entries(values)) if (element.style.getPropertyValue(property) !== value) element.style.setProperty(property, value, 'important'); };
  setStyle(layer, { all: 'initial', position: 'fixed', left: '0px', top: '0px', width: '0px', height: '0px', overflow: 'visible', 'pointer-events': 'none', 'z-index': '2147483645' });
  doc.body.append(layer);
  let frame;
  let announced = false;
  let disposed = false;
  const abortController = generateDescriptions ? new AbortController() : null;
  const aiResults = new WeakMap(); // node -> { state: 'loading'|'ready'|'error'|'unconfigured', text }
  const imageSources = new WeakMap();
  const generatedAria = new Map();
  const aiQueue = [];
  const aiJobs = new Map();
  const activeAiJobs = new Set();
  let prefetch;
  let prefetchTimer;
  let prefetchAttempted = false;
  let sessionRequest;
  let notConfigured = false;
  let notConfiguredMsg = '';
  let retryNotBefore = 0;

  function retryDelay(response) {
    const header = response.headers?.get('Retry-After');
    if (!header) return 0;
    return /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Math.max(0, (Date.parse(header) || 0) - Date.now());
  }

  function captionFailure(result) {
    if (!epubMode) return '';
    if (result.status === 401 || result.data?.code === 'caption_auth_required') {
      return 'Sign in again to load descriptions, or reconnect the embedded reader.';
    }
    if (result.status === 403 || result.data?.code === 'caption_origin_mismatch') {
      return 'Image description access is blocked. Check the live reader origin.';
    }
    if (result.data?.configured === false) return 'Image descriptions need a vision API key on the live backend.';
    switch (result.data?.code) {
      case 'caption_api_missing': return 'The image description API is missing from this reader.';
      case 'caption_provider_rejected': return 'The vision provider rejected the live backend’s access. Check its API key and billing.';
      case 'caption_model_unavailable': return 'The configured vision model is unavailable. Check the live backend’s model setting.';
      default: return '';
    }
  }

  async function captionResponse(response, session = false) {
    const data = await response.json().catch(() => null);
    if (epubMode && (
      response.status === 404 || response.status === 405 ||
      (response.ok && (!data || (session && !data.csrf)))
    )) {
      return { status: 502, ok: false, data: { code: 'caption_api_missing', retryable: false } };
    }
    return { status: response.status, ok: response.ok, data, delay: retryDelay(response) };
  }

  function waitToRetry(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const timer = view.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
      const abort = () => { view.clearTimeout(timer); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  function getImageInfo(image, rect) {
    const aria = generatedAria.get(image);
    const describedBy = image.getAttribute('aria-describedby');
    const authoredDescriptionIds = aria?.attribute === 'aria-describedby' && aria.generated === describedBy ? aria.previous : describedBy;
    const info = resolveDocumentImageInfo(image, doc, rect, epubMode, authoredDescriptionIds, preserveAuthor);
    if (!preserveAuthor && generateEpubDescriptions && info.kind === 'described') {
      const direct = directEpubDescription(info.text);
      if (!direct) return { kind: 'missing', text: 'No image description provided.', source: 'placeholder' };
      info.text = direct;
    }
    if (epubMode && info.kind === 'missing' && !preserveAuthor) info.text = 'No image description provided.';
    return info;
  }

  function labelStyles(variant) {
    const border = variant === 'missing' ? '#fbbf24' : variant === 'ai' ? '#2dd4bf' : variant === 'loading' ? '#60a5fa' : '#64748b';
    const background = variant === 'missing' ? 'rgba(120, 53, 15, 0.94)' : variant === 'ai' ? 'rgba(15, 62, 58, 0.94)' : 'rgba(9, 38, 68, 0.92)';
    return {
      all: 'initial',
      position: 'fixed',
      'box-sizing': 'border-box',
      height: 'auto',
      'min-height': '0px',
      'min-width': '0px',
      margin: '0px',
      padding: '6px 8px',
      border: `1px solid ${border}`,
      'border-radius': '5px',
      background,
      color: '#ffffff',
      font: '12px/1.4 Arial, sans-serif',
      'text-align': 'left',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
      overflow: 'hidden',
      'pointer-events': 'none',
      transform: 'none',
      transition: 'none',
      animation: 'none',
    };
  }

  function applyEntryVisual(entry, variant, statusAttr, text) {
    const el = entry.el;
    if (entry.variant !== variant) {
      entry.variant = variant;
      entry.missing = variant === 'missing';
      el.className = variant === 'missing' ? 'accessease-image-alt accessease-image-alt--missing' : variant === 'ai' ? 'accessease-image-alt accessease-image-alt--ai' : 'accessease-image-alt';
      setStyle(el, labelStyles(variant));
    }
    el.dataset.altStatus = statusAttr;
    if (el.textContent !== text) el.textContent = text;
  }

  function restoreImageAria(node) {
    const state = generatedAria.get(node);
    if (!state) return;
    if (node.getAttribute(state.attribute) === state.generated) {
      if (state.previous === null) node.removeAttribute(state.attribute);
      else node.setAttribute(state.attribute, state.previous);
    }
    generatedAria.delete(node);
    delete node.dataset.aeAiAlt;
  }

  function linkImageDescription(node, label, supplemental) {
    const attribute = supplemental ? 'aria-describedby' : 'aria-label';
    const existing = generatedAria.get(node);
    if (existing?.attribute === attribute && node.getAttribute(attribute) === existing.generated) return;
    restoreImageAria(node);
    const previous = node.getAttribute(attribute);
    if (supplemental && !label.id) {
      let id;
      do { id = `accessease-image-description-${++imageDescriptionId}`; } while (doc.getElementById(id));
      label.id = id;
    }
    const generated = supplemental ? [previous, label.id].filter(Boolean).join(' ') :
      preserveAuthor && label.dataset.descriptionSource === 'generated' ? `Generated description: ${label.textContent}` : label.textContent;
    generatedAria.set(node, { attribute, previous, generated });
    node.setAttribute(attribute, generated);
    if (!supplemental) node.dataset.aeAiAlt = 'true';
  }

  async function requestDescription(payload, signal, renew = true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const body = JSON.stringify(epubMode ? { ...payload, documentType: 'epub' } : payload);
    const proxy = view.AccessEaseConfig?.altTextProxy;
    if (proxy?.endpoint && (proxy?.runtimeToken || proxy?.apiKey)) {
      if (renew && proxy.refreshRuntimeToken && proxy.expiresAt && Date.now() + 15000 >= proxy.expiresAt) {
        await proxy.refreshRuntimeToken();
        return requestDescription(payload, signal, false);
      }
      const authHeaders = proxy.runtimeToken
        ? { Authorization: `Bearer ${proxy.runtimeToken}` }
        : { 'X-AccessEase-Key': proxy.apiKey };
      const response = await view.fetch(proxy.endpoint, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        signal,
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body,
      });
      if (renew && response.status === 401 && proxy.refreshRuntimeToken) {
        await proxy.refreshRuntimeToken();
        return requestDescription(payload, signal, false);
      }
      return captionResponse(response);
    }
    if (!sessionRequest) {
      sessionRequest = view.fetch('/api/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: abortController && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([abortController.signal, AbortSignal.timeout(10000)]) : abortController?.signal,
      }).then(async response => {
        const result = await captionResponse(response, true);
        return result.ok ? { ok: true, csrf: result.data?.csrf || '' } : result;
      }).catch(error => {
        sessionRequest = undefined;
        throw error;
      });
    }
    const session = await sessionRequest;
    if (!session.ok) {
      sessionRequest = undefined;
      return session;
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const response = await view.fetch('/api/alt-text/generate', {
      method: 'POST',
      credentials: 'same-origin',
      signal,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
      body,
    });
    const result = await captionResponse(response);
    if (renew && (response.status === 401 || (response.status === 403 && result.data?.code !== 'caption_origin_mismatch'))) {
      sessionRequest = undefined;
      return requestDescription(payload, signal, false);
    }
    return result;
  }

  async function requestWithRetry(payload, signal, onWait) {
    for (let attempt = 0; ; attempt++) {
      const pause = Math.max(0, retryNotBefore - Date.now());
      if (pause > MAX_AUTOMATIC_RETRY_WAIT) return { status: 429, data: { retryable: true } };
      if (pause) { onWait(); await waitToRetry(pause, signal); }
      let result;
      try {
        const requestSignal = typeof AbortSignal.any === 'function'
          ? AbortSignal.any([signal, AbortSignal.timeout(65000)]) : signal;
        result = await requestDescription(payload, requestSignal);
      } catch (error) {
        if (signal.aborted || !epubMode) throw error;
        result = { status: 0, data: { retryable: true } };
      }
      const alt = typeof result.data?.alt === 'string' ? result.data.alt.trim() : '';
      if (!epubMode || (result.ok && usableEpubDescription(alt)) || result.data?.configured === false || result.data?.retryable === false) return result;
      const retryable = result.ok || result.data?.retryable === true || [429, 502, 503, 504].includes(result.status);
      if (!retryable) return result;
      const delay = result.delay || (result.status === 429 ? 15000 : 0);
      if (result.status === 429) retryNotBefore = Math.max(retryNotBefore, Date.now() + delay);
      if (attempt >= DESCRIPTION_RETRY_DELAYS.length || delay > MAX_AUTOMATIC_RETRY_WAIT) return result;
      onWait();
      if (result.status !== 429) await waitToRetry(Math.max(delay, DESCRIPTION_RETRY_DELAYS[attempt]), signal);
    }
  }

  function cancelAiDescription(node) {
    const job = aiJobs.get(node);
    job?.controller.abort();
    aiJobs.delete(node);
    activeAiJobs.delete(job);
    aiResults.delete(node);
  }

  function enqueueAiDescription(node, baseText, supplemental = false) {
    if (!generateDescriptions || disposed || typeof view.fetch !== 'function') return;
    if (aiResults.has(node)) return;
    const source = descriptionSource(node);
    const saved = epubMode && source && usableEpubDescription(sourceDescriptions.get(source));
    if (saved) {
      aiResults.set(node, { state: 'ready', text: saved });
      return;
    }
    if (notConfigured && !epubMode) {
      const fallback = baseText.includes('Empty alt text')
        ? 'Empty alt text — set GEMINI_API_KEY on server'
        : 'Alt text missing — set GEMINI_API_KEY on server';
      aiResults.set(node, { state: 'unconfigured', text: supplemental ? baseText : fallback });
      return;
    }
    const pending = { state: 'loading', text: 'Describing image…', baseText, supplemental };
    const job = { node, pending, source: imageSources.get(node), controller: new AbortController() };
    aiResults.set(node, pending);
    aiJobs.set(node, job);
    aiQueue.push(job);
  }

  function drainAiQueue() {
    while (!disposed && activeAiJobs.size < AI_CONCURRENCY && aiQueue.length > 0) {
      const job = aiQueue.shift();
      if (!job.node.isConnected || aiJobs.get(job.node) !== job) continue;
      activeAiJobs.add(job);
      void runAiJob(job).finally(() => {
        activeAiJobs.delete(job);
        if (aiJobs.get(job.node) === job) aiJobs.delete(job.node);
        drainAiQueue();
      });
    }
    schedulePrefetch();
  }

  async function runAiJob({ node, pending, source, controller }) {
    const current = () => !disposed && node.isConnected && aiResults.get(node) === pending && imageSourceKey(node) === source;
    const baseText = pending.baseText;
    try {
      if (notConfigured && !epubMode) {
        const msg = baseText.includes('Empty alt text')
          ? 'Empty alt text — set GEMINI_API_KEY on server'
          : 'Alt text missing — set GEMINI_API_KEY on server';
        aiResults.set(node, { state: 'unconfigured', text: pending.supplemental ? baseText : msg });
        scan();
        return;
      }
      const raster = await rasterizeImage(node, doc, controller.signal, rasterOptions);
      if (!current()) return;
      const hash = await hashPayload(raster.data, view.crypto);
      const hashKey = epubMode ? EPUB_CACHE_PREFIX + hash : hash;
      if (!current()) return;
      if (prefetch && prefetch.source === descriptionSource(node)) await prefetch.result;
      if (!current()) return;
      const cached = readAiCache(hashKey);
      const cachedAlt = epubMode ? usableEpubDescription(cached) : cached;
      if (cachedAlt) {
        rememberSource(node, cachedAlt);
        aiResults.set(node, { state: 'ready', text: cachedAlt });
        scan();
        return;
      }
      if (epubMode && notConfigured) {
        aiResults.set(node, { state: 'unconfigured', text: pending.supplemental ? baseText : notConfiguredMsg });
        scan();
        return;
      }
      const onWait = () => {
        if (!current()) return;
        pending.text = 'Waiting to retry image description…';
        scan();
      };
      let result = await requestWithRetry({
        ...raster, context: epubMode ? undefined : nearbyContextText(node),
      }, controller.signal, onWait);
      if (epubMode && current() && [400, 413, 415].includes(result.status)) {
        const normalized = await rasterizeImage(node, doc, controller.signal, { ...rasterOptions, useOriginal: false, reencode: true });
        if (!current()) return;
        if (normalized.data !== raster.data) result = await requestWithRetry(normalized, controller.signal, onWait);
      }
      if (!current()) return;
      const output = typeof result.data?.alt === 'string' ? result.data.alt.trim() : '';
      const alt = epubMode ? usableEpubDescription(output) : output;
      const failure = captionFailure(result);
      if (result.ok && alt) {
        writeAiCache(hashKey, alt);
        rememberSource(node, alt);
        aiResults.set(node, { state: 'ready', text: alt });
        onStatus?.(`Image description added: ${alt}`);
      } else if (failure || (result.status === 503 && result.data?.configured === false)) {
        notConfigured = true;
        notConfiguredMsg = failure || result.data?.error || 'Set GEMINI_API_KEY on server.';
        const msg = epubMode ? notConfiguredMsg : baseText.includes('Empty alt text')
          ? 'Empty alt text — set GEMINI_API_KEY on server'
          : 'Alt text missing — set GEMINI_API_KEY on server';
        aiResults.set(node, { state: 'unconfigured', text: pending.supplemental ? baseText : msg });
        onStatus?.(notConfiguredMsg);
      } else {
        const reason = result.data?.error || 'Could not describe image.';
        const epubMessage = result.status === 429 ? 'Image description limit reached. Wait, then turn Image Alternative Text off and on.'
          : result.status === 413 ? 'The server rejected this image size. Try again or ask the reader administrator.'
            : 'Image description could not load. Turn Image Alternative Text off and on to try again.';
        aiResults.set(node, { state: 'error', text: pending.supplemental ? baseText : epubMode ? epubMessage : `${baseText} (${reason.slice(0, 80)})` });
        if (epubMode) onStatus?.(epubMessage);
      }
      scan();
    } catch (err) {
      if (!current() || err?.name === 'AbortError') return;
      aiResults.set(node, { state: 'error', text: epubMode && !pending.supplemental ? 'Image pixels could not be read.' : baseText });
      scan();
    }
  }

  function rememberSource(node, alt) {
    const source = descriptionSource(node);
    if (!epubMode || !source) return;
    sourceDescriptions.delete(source);
    sourceDescriptions.set(source, alt);
    if (sourceDescriptions.size > 64) sourceDescriptions.delete(sourceDescriptions.keys().next().value);
  }

  function cancelPrefetch() {
    view.clearTimeout(prefetchTimer);
    prefetchTimer = undefined;
    prefetch?.controller.abort();
    prefetch = undefined;
  }

  function schedulePrefetch() {
    const reader = view.Pluga11yReader;
    if (disposed || !generateDescriptions || context !== 'epub' || notConfigured || view.AccessEaseConfig?.altTextProxy ||
        !reader?.getNextEpubPageContent || prefetchAttempted || prefetch || prefetchTimer || aiJobs.size) return;
    prefetchTimer = view.setTimeout(() => {
      prefetchTimer = undefined;
      if (disposed || aiJobs.size) return;
      prefetchAttempted = true;
      const nextPage = reader.getNextEpubPageContent();
      const image = nextPage && [...nextPage.querySelectorAll('img')].find(node => {
        if (node.closest('[hidden],[inert],[data-uaw-ignore]') || !/^data:image\//i.test(descriptionSource(node) || '')) return false;
        return !usableEpubDescription(sourceDescriptions.get(descriptionSource(node))) &&
          getImageInfo(node).kind !== 'decorative';
      });
      if (!image) return;
      const job = { source: descriptionSource(image), controller: new AbortController() };
      prefetch = job;
      job.result = (async () => {
        const preload = image.cloneNode(false);
        preload.loading = 'eager';
        const raster = await rasterizeImage(preload, doc, job.controller.signal, rasterOptions);
        const hashKey = EPUB_CACHE_PREFIX + await hashPayload(raster.data, view.crypto);
        if (usableEpubDescription(readAiCache(hashKey))) return;
        const response = await requestDescription({ ...raster, prefetch: true }, job.controller.signal);
        const alt = response.ok && usableEpubDescription(response.data?.alt);
        if (alt) {
          writeAiCache(hashKey, alt);
          rememberSource(image, alt);
        }
      })().catch(() => {}).finally(() => {
        if (prefetch === job) prefetch = undefined;
        schedulePrefetch();
      });
    }, 450);
  }

  function onEpubPageChange() {
    prefetchAttempted = false;
    if (!prefetch || ![...contentRoot.querySelectorAll('img')].some(image => descriptionSource(image) === prefetch.source)) {
      cancelPrefetch();
    }
    scan();
  }

  function retryImageDescriptions() {
    notConfigured = false;
    notConfiguredMsg = '';
    sessionRequest = undefined;
    for (const node of labels.keys()) {
      const state = aiResults.get(node)?.state;
      if (state === 'error' || state === 'unconfigured') aiResults.delete(node);
    }
    scan();
  }

  function stickyTopOffset() {
    let offset = 4;
    const headers = doc.querySelectorAll('header, .reader-topbar');
    for (const node of headers) {
      if (node === host || node === layer || host?.contains(node) || layer.contains(node)) continue;
      if (node.tagName !== 'HEADER' && !node.classList?.contains('reader-topbar')) continue;
      const cs = view.getComputedStyle(node);
      if (cs.position !== 'sticky' && cs.position !== 'fixed') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = node.getBoundingClientRect();
      if (r.top <= 4 && r.bottom > offset && r.bottom < view.innerHeight * 0.4) offset = Math.ceil(r.bottom) + 6;
    }
    return offset;
  }

  function positionLabels() {
    const minTop = docMode ? stickyTopOffset() : 4;
    for (const [image, entry] of labels) {
      const label = entry.el;
      const rect = image.getBoundingClientRect(), style = view.getComputedStyle(image);
      const visible = image.isConnected && image.getClientRects().length && rect.width > 16 && rect.height > 16 &&
        !image.closest('[hidden],[inert],[aria-hidden="true"]') && style.visibility === 'visible' && Number(style.opacity) !== 0 &&
        rect.bottom > minTop && rect.right > 0 && rect.top < view.innerHeight && rect.left < view.innerWidth;
      if (!visible) { setStyle(label, { display: 'none' }); continue; }
      if (docMode && entry.checkDeferred) {
        const info = getImageInfo(image, rect);
        if (info.kind === 'decorative') { setStyle(label, { display: 'none' }); continue; }
        if (info.kind === 'missing') {
          enqueueAiDescription(image, info.text);
          const ai = aiResults.get(image);
          if (ai?.state === 'ready') applyEntryVisual(entry, 'ai', 'ai', ai.text);
          else if (ai?.state === 'loading') applyEntryVisual(entry, 'loading', 'loading', ai.text);
          else applyEntryVisual(entry, 'missing', 'missing', ai?.text || info.text);
        } else {
          applyEntryVisual(entry, 'described', info.kind, info.text);
        }
      }
      const left = Math.max(4, rect.left + 4), right = Math.min(view.innerWidth - 4, rect.right - 4);
      const top = Math.max(minTop, rect.top + (docMode ? 6 : 4)), bottom = Math.min(view.innerHeight - 4, rect.bottom - 4);
      if (right - left < 16 || bottom - top < 16) { setStyle(label, { display: 'none' }); continue; }
      if (epubMode && entry.variant === 'ai') {
        // Give short images enough room to show the complete generated caption.
        const width = Math.min(420, Math.max(180, right - left), view.innerWidth - left - 4);
        setStyle(label, { display: 'block', left: `${left}px`, width: `${width}px`, 'max-height': `${view.innerHeight - minTop - 4}px` });
        setStyle(label, { top: `${Math.max(minTop, Math.min(top, view.innerHeight - label.offsetHeight - 4))}px` });
      } else if (docMode) {
        const availableWidth = Math.min(420, Math.max(Math.min(180, view.innerWidth - left - 4), right - left));
        const maxHeight = Math.min(96, Math.max(Math.min(44, view.innerHeight - top - 4), bottom - top));
        setStyle(label, { display: 'block', left: `${left}px`, top: `${top}px`, width: `${availableWidth}px`, 'max-height': `${maxHeight}px` });
      } else {
        // Only the caption occupies pixels over the image, never its full height.
        setStyle(label, { display: 'block', left: `${left}px`, top: `${top}px`, width: `${Math.min(420, right - left)}px`, 'max-height': `${Math.min(84, bottom - top)}px` });
      }
    }
    if (aiQueue.length) drainAiQueue();
    frame = view.requestAnimationFrame(positionLabels);
  }

  function scan() {
    if (disposed) return;
    if (!docMode) {
      const images = new Set([...doc.querySelectorAll('img')].filter(image =>
        !host?.contains(image) && !image.closest('[data-uaw-ignore]') && image.getAttribute('alt')?.trim() &&
        !['presentation', 'none'].includes(image.getAttribute('role')) && !image.closest('[aria-hidden="true"]')));
      for (const [image, entry] of labels) if (!images.has(image)) { entry.el.remove(); labels.delete(image); }
      for (const image of images) {
        let entry = labels.get(image);
        if (!entry) {
          const el = doc.createElement('span'); el.className = 'accessease-image-alt';
          setStyle(el, labelStyles('described'));
          entry = { el, missing: false, variant: 'described' };
          labels.set(image, entry); layer.append(el);
        }
        const text = image.getAttribute('alt').trim(); if (entry.el.textContent !== text) entry.el.textContent = text;
      }
      return;
    }

    const scopeRoot = (contentRoot && contentRoot.isConnected) ? contentRoot : doc;
    if (prefetch && !view.Pluga11yReader?.getDocumentState?.()) cancelPrefetch();
    const candidates = [...scopeRoot.querySelectorAll('img, svg[role="img"], svg[aria-label], svg[aria-labelledby], svg')].filter(node => {
      if (host?.contains(node) || node.closest('[data-uaw-ignore]') || node.closest('[hidden],[inert]')) return false;
      if (node.localName?.toLowerCase() === 'svg') {
        if (node.parentElement?.closest('svg')) return false;
        const rect = node.getBoundingClientRect?.();
        const hasDesc = Boolean(node.getAttribute('role') === 'img' || node.getAttribute('aria-label') || node.getAttribute('aria-labelledby') || node.querySelector('title,desc'));
        if (!hasDesc && (!rect || (rect.width <= 24 && rect.height <= 24))) return false;
      }
      return true;
    });

    const summary = { total: candidates.length, described: 0, missing: 0, decorative: 0 };
    const active = new Map();
    for (const node of candidates) {
      if (generateDescriptions) {
        const source = imageSourceKey(node);
        if (imageSources.has(node) && imageSources.get(node) !== source) {
          cancelAiDescription(node);
          restoreImageAria(node);
        }
        imageSources.set(node, source);
      }
      const rect = node.getBoundingClientRect?.();
      const info = getImageInfo(node, rect);
      const supplemental = generateEpubDescriptions && info.kind === 'described' &&
        (!preserveAuthor || info.source === 'figcaption' || info.source === 'title' || isPlaceholderDescription(info.text));
      if (info.kind !== 'missing' && !supplemental) cancelAiDescription(node);
      const altAttr = node.getAttribute('alt');
      const checkDeferred = !preserveAuthor && !isDecorative(node) && node.localName?.toLowerCase() === 'img' && altAttr !== null && altAttr.trim() === '' && node.getAttribute('data-ae-missing-alt') !== 'true' && info.kind === 'decorative';
      if (info.kind === 'decorative' && !checkDeferred) { summary.decorative++; continue; }
      if (checkDeferred) summary.decorative++;
      else if (info.kind === 'missing') {
        summary.missing++;
        if (!viewportObserver || nearbyImages.has(node)) enqueueAiDescription(node, info.text);
      } else {
        summary.described++;
        if (supplemental && (!viewportObserver || nearbyImages.has(node))) enqueueAiDescription(node, info.text, true);
      }
      active.set(node, { ...info, checkDeferred, supplemental });
    }

    for (const [image, entry] of labels) {
      if (!active.has(image)) {
        restoreImageAria(image);
        cancelAiDescription(image);
        viewportObserver?.unobserve(image);
        nearbyImages.delete(image);
        entry.el.remove();
        labels.delete(image);
      }
    }
    for (const [image, info] of active) {
      const ai = !info.checkDeferred && (info.kind === 'missing' || info.supplemental) ? aiResults.get(image) : null;
      const variant = ai?.state === 'ready' ? 'ai' : ai?.state === 'loading' ? 'loading' : info.kind === 'missing' ? 'missing' : 'described';
      const statusAttr = variant === 'ai' || variant === 'loading' ? variant : info.kind;
      const text = preserveAuthor && info.supplemental ? (ai?.state === 'ready' ? `${info.text}\n${ai.text}` : info.text) :
        info.supplemental && ai?.state !== 'ready' ? info.text : ai?.text || info.text;
      let entry = labels.get(image);
      if (!entry) {
        const el = doc.createElement('span');
        el.className = variant === 'missing' ? 'accessease-image-alt accessease-image-alt--missing' : variant === 'ai' ? 'accessease-image-alt accessease-image-alt--ai' : 'accessease-image-alt';
        el.dataset.altStatus = statusAttr;
        setStyle(el, labelStyles(variant));
        entry = { el, missing: variant === 'missing', variant, checkDeferred: info.checkDeferred };
        labels.set(image, entry);
        layer.append(el);
        viewportObserver?.observe(image);
      } else {
        entry.checkDeferred = info.checkDeferred;
        applyEntryVisual(entry, variant, statusAttr, text);
      }
      if (info.checkDeferred) setStyle(entry.el, { display: 'none' });
      else if (entry.el.textContent !== text) entry.el.textContent = text;
      if (preserveAuthor) {
        entry.el.dataset.descriptionSource = ai?.state === 'ready' ? 'generated' : info.source || info.kind;
        entry.el.lang = image.closest('[lang]')?.lang || '';
        entry.el.dir = 'auto';
      }
      if (ai?.state === 'ready') linkImageDescription(image, entry.el,
        info.supplemental || (epubMode && image.hasAttribute('aria-labelledby')) || (preserveAuthor && Boolean(image.closest('a[href]'))));
      else if (info.hasPlaceholder) linkImageDescription(image, entry.el, true);
      else restoreImageAria(image);
    }

    if (typeof onSummary === 'function' && !announced) {
      announced = true;
      onSummary(summary);
    }
    drainAiQueue();
  }

  const nearbyImages = new WeakSet();
  const viewportObserver = generateDescriptions && context === 'epub' && typeof view.IntersectionObserver === 'function'
    ? new view.IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) nearbyImages.add(target);
          else {
            nearbyImages.delete(target);
            if (aiJobs.has(target)) cancelAiDescription(target);
          }
        }
        scan();
      }, { rootMargin: '100px 0px' })
    : null;

  const onLoad = event => {
    const target = event.target;
    if (target?.tagName?.toLowerCase() === 'img' && !host?.contains(target)) scan();
  };
  const observer = new view.MutationObserver(records => {
    if (records.some(record => !layer.contains(record.target) && !(record.type === 'attributes' && record.attributeName === 'aria-label' && record.target.dataset?.aeAiAlt === 'true'))) scan();
  });
  observer.observe(doc.body, { childList: true, characterData: epubMode, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'sizes', 'alt', 'aria-label', 'aria-labelledby', 'aria-description', 'aria-describedby', 'id', 'title', 'role', 'aria-hidden', 'hidden', 'data-ae-missing-alt', 'data-epub-alt-src', 'data-epub-caption'] });
  doc.addEventListener('load', onLoad, true);
  if (epubMode) host?.addEventListener('accessease:retry-image-descriptions', retryImageDescriptions);
  if (context === 'epub') contentRoot?.addEventListener('epubpagechange', onEpubPageChange);
  scan(); positionLabels();
  return () => {
    disposed = true;
    abortController?.abort();
    cancelPrefetch();
    for (const node of aiJobs.keys()) cancelAiDescription(node);
    aiQueue.length = 0;
    observer.disconnect();
    viewportObserver?.disconnect();
    host?.removeEventListener('accessease:retry-image-descriptions', retryImageDescriptions);
    contentRoot?.removeEventListener('epubpagechange', onEpubPageChange);
    doc.removeEventListener('load', onLoad, true);
    view.cancelAnimationFrame(frame);
    for (const node of generatedAria.keys()) restoreImageAria(node);
    labels.clear();
    layer.remove();
  };
}
