'use strict';
// Self-contained, zero-dependency browser EPUB (ZIP) parser.
// Uses native DecompressionStream('deflate-raw') and converts embedded images to
// data URLs so output works under strict CSP (`img-src 'self' data:`).
window.Pluga11yEpubParser = (() => {
  const MAX_FILE_BYTES = 100 * 1024 * 1024;
  const MIME_BY_EXT = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    avif: 'image/avif', bmp: 'image/bmp', jfif: 'image/jpeg',
    xhtml: 'application/xhtml+xml', html: 'text/html',
    htm: 'text/html', css: 'text/css', xml: 'application/xml',
    opf: 'application/oebps-package+xml', ncx: 'application/x-dtbncx+xml',
  };

  function extOf(name) {
    const clean = String(name || '').split('?')[0].split('#')[0];
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
  }

  function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  const MAX_ZIP_ENTRIES = 2000;
  const MAX_ENTRY_BYTES = 105 * 1024 * 1024;
  const MAX_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
  let totalInflatedBytes = 0;

  function resolvePath(basePath, relativePath) {
    const raw = String(relativePath || '').split('#')[0].split('?')[0];
    if (raw.includes('\0')) throw new Error('Invalid path inside EPUB archive.');
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* keep raw */ }
    if (decoded.includes('\0') || /^[a-zA-Z]:/.test(decoded)) throw new Error('Invalid path inside EPUB archive.');
    if (decoded.startsWith('/')) return normalizePath(decoded.slice(1));
    const baseDir = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/') + 1) : '';
    return normalizePath(baseDir + decoded);
  }

  function normalizePath(pathStr) {
    const raw = String(pathStr || '').replace(/\\/g, '/');
    if (raw.includes('\0') || /^[a-zA-Z]:/.test(raw)) return '';
    const parts = [];
    for (const seg of raw.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    return parts.join('/');
  }

  function findEocd(view) {
    const min = Math.max(0, view.byteLength - 65557);
    for (let pos = view.byteLength - 22; pos >= min; pos--) {
      if (view.getUint32(pos, true) === 0x06054b50) return pos;
    }
    throw new Error('This file is not a valid EPUB archive (missing ZIP directory).');
  }

  function readZipIndex(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const eocd = findEocd(view);
    const totalEntries = view.getUint16(eocd + 10, true);
    if (totalEntries > MAX_ZIP_ENTRIES) {
      throw new Error('EPUB archive contains too many entries to process safely.');
    }
    let offset = view.getUint32(eocd + 16, true);
    const entries = new Map();
    let declaredTotal = 0;

    for (let i = 0; i < totalEntries; i++) {
      if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== 0x02014b50) break;
      const method = view.getUint16(offset + 10, true);
      const compSize = view.getUint32(offset + 20, true);
      const uncompSize = view.getUint32(offset + 24, true);
      if (uncompSize > MAX_ENTRY_BYTES) {
        throw new Error('EPUB archive contains an oversized entry.');
      }
      declaredTotal += uncompSize;
      if (declaredTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('EPUB archive exceeds the maximum safe uncompressed size.');
      }
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLen);
      const rawName = decodeUtf8(nameBytes);
      if (rawName.includes('\0') || /(^|[\\/])\.\.([\\/]|$)/.test(rawName)) {
        offset += 46 + nameLen + extraLen + commentLen;
        continue;
      }
      const name = normalizePath(rawName);
      if (name && !name.endsWith('/')) {
        entries.set(name, { name, method, compSize, uncompSize, localOffset });
      }
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return { bytes, view, entries };
  }

  async function inflateRaw(compressed) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Your browser does not support native ZIP decompression. Please use a modern browser.');
    }
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks = [];
    let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      totalInflatedBytes += value.byteLength;
      if (length > MAX_ENTRY_BYTES || totalInflatedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('EPUB archive expands beyond the safe size limit (possible ZIP bomb).');
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(length);
    let pos = 0;
    for (const chunk of chunks) { merged.set(chunk, pos); pos += chunk.byteLength; }
    return merged;
  }

  async function readEntry(zip, pathStr) {
    const target = normalizePath(pathStr);
    let entry = zip.entries.get(target);
    if (!entry) {
      const lower = target.toLowerCase();
      for (const [key, val] of zip.entries) {
        if (key.toLowerCase() === lower) { entry = val; break; }
      }
    }
    if (!entry) return null;
    const base = entry.localOffset;
    if (base + 30 > zip.view.byteLength || zip.view.getUint32(base, true) !== 0x04034b50) {
      throw new Error(`Corrupt EPUB entry: ${target}`);
    }
    const nameLen = zip.view.getUint16(base + 26, true);
    const extraLen = zip.view.getUint16(base + 28, true);
    const dataStart = base + 30 + nameLen + extraLen;
    const dataEnd = Math.min(zip.bytes.length, dataStart + entry.compSize);
    const slice = zip.bytes.subarray(dataStart, dataEnd);
    if (entry.method === 0) return slice.slice();
    if (entry.method === 8) return await inflateRaw(slice);
    throw new Error(`Unsupported compression method (${entry.method}) in ${target}`);
  }

  function guardXmlEntities(text) {
    if (/<!ENTITY\b/i.test(text) || /<!DOCTYPE[^>]*\b(?:SYSTEM|PUBLIC)\b/i.test(text)) {
      // Strip dangerous DTD / entity declarations before parsing to block XXE & entity expansion.
      return String(text || '').replace(/<!DOCTYPE[\s\S]*?(?:\]\s*>|>)/gi, '');
    }
    return text;
  }

  function parseXml(text) {
    const parser = new DOMParser();
    const safeText = guardXmlEntities(text);
    const doc = parser.parseFromString(safeText, 'application/xml');
    if (doc.querySelector('parsererror')) {
      return parser.parseFromString(safeText, 'text/html');
    }
    return doc;
  }

  function getMetaText(doc, localNames) {
    for (const name of localNames) {
      const els = [...doc.getElementsByTagName('*')].filter(el => el.localName?.toLowerCase() === name.toLowerCase());
      const found = els.find(el => el.textContent && el.textContent.trim());
      if (found) return found.textContent.trim();
    }
    return '';
  }

  function sanitizeChapterHtml(rawText, chapterPath, assetResolver, onInternalLink) {
    const parser = new DOMParser();
    const safeRaw = guardXmlEntities(rawText);
    let doc = parser.parseFromString(safeRaw, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) doc = parser.parseFromString(safeRaw, 'text/html');

    const titleEl = doc.querySelector('title');
    const body = doc.body || doc.documentElement;
    const temp = document.createElement('div');
    const images = [];
    const ALLOWED_TAGS = new Set([
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote', 'pre', 'code',
      'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'em', 'strong', 'b', 'i', 'u', 's', 'mark',
      'small', 'sub', 'sup', 'abbr', 'cite', 'q', 'dfn', 'kbd', 'samp', 'var', 'time',
      'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
      'figure', 'figcaption', 'img', 'a', 'div', 'section', 'article', 'aside', 'header',
      'footer', 'span', 'details', 'summary', 'nav', 'ruby', 'rt', 'rp',
    ]);
    const BLOCKED_TAGS = new Set(['script', 'style', 'iframe', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'noscript']);
    const KEEP_ATTRS = new Set(['alt', 'title', 'lang', 'dir', 'colspan', 'rowspan', 'scope', 'headers', 'start', 'type', 'aria-label', 'aria-labelledby', 'aria-description', 'aria-describedby', 'aria-hidden', 'role', 'id', 'epub:type']);

    function textFromIdRefs(rootDoc, attrValue) {
      if (!attrValue || !rootDoc) return '';
      const parts = [];
      for (const refId of String(attrValue).trim().split(/\s+/)) {
        if (!refId) continue;
        const target = rootDoc.getElementById?.(refId) || [...rootDoc.getElementsByTagName('*')].find(item => item.getAttribute('id') === refId);
        const txt = target?.textContent?.replace(/\s+/g, ' ').trim();
        if (txt) parts.push(txt);
      }
      return parts.join(' ').trim();
    }

    function isDecorativeNode(el) {
      if (!el) return false;
      const role = (el.getAttribute('role') || '').trim().toLowerCase();
      return role === 'presentation' || role === 'none' || el.getAttribute('aria-hidden') === 'true';
    }

    function sanitizeInlineSvgToDataUrl(svgNode) {
      const SHAPE_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'text', 'tspan', 'g', 'use']);
      const hasShapes = [...svgNode.getElementsByTagName('*')].some(child => SHAPE_TAGS.has(child.localName?.toLowerCase()));
      if (!hasShapes) return null;
      const wAttr = parseFloat(svgNode.getAttribute('width') || '');
      const hAttr = parseFloat(svgNode.getAttribute('height') || '');
      if (Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr <= 16 && hAttr <= 16) return null;
      const clone = svgNode.cloneNode(true);
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!clone.getAttribute('viewBox') && Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr > 0 && hAttr > 0) {
        clone.setAttribute('viewBox', `0 0 ${wAttr} ${hAttr}`);
      }
      const UNSAFE_SVG = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'animate', 'set']);
      for (const descendant of [...clone.getElementsByTagName('*')]) {
        const dTag = descendant.localName?.toLowerCase() || '';
        if (UNSAFE_SVG.has(dTag)) { descendant.remove(); continue; }
        if (dTag === 'style' && /(url\s*\(|@import|expression\s*\()/i.test(descendant.textContent || '')) {
          descendant.remove();
          continue;
        }
        for (const attr of [...descendant.attributes]) {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on')) descendant.removeAttribute(attr.name);
          else if ((name === 'href' || name === 'xlink:href') && !String(attr.value || '').trim().startsWith('#')) {
            descendant.removeAttribute(attr.name);
          } else if (name === 'style' && /url\s*\(/i.test(attr.value || '')) {
            descendant.removeAttribute(attr.name);
          }
        }
      }
      for (const attr of [...clone.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) clone.removeAttribute(attr.name);
      }
      try {
        const serialized = new XMLSerializer().serializeToString(clone);
        const bytes = new TextEncoder().encode(serialized);
        return `data:image/svg+xml;base64,${bytesToBase64(bytes)}`;
      } catch {
        return null;
      }
    }

    function applyImageMetadata(outImg, { alt, label, title, role, ariaHidden }) {
      const decorative = role === 'presentation' || role === 'none' || ariaHidden === 'true';
      if (role) outImg.setAttribute('role', role);
      if (ariaHidden) outImg.setAttribute('aria-hidden', ariaHidden);
      if (title) outImg.setAttribute('title', title);
      if (alt !== null && alt !== undefined) {
        outImg.setAttribute('alt', alt);
        if (!alt.trim() && label && !decorative) {
          outImg.setAttribute('aria-label', label);
          outImg.setAttribute('data-ae-missing-alt', 'true');
        }
      } else if (decorative) {
        outImg.setAttribute('alt', '');
      } else {
        // Preserve missing-alt distinction instead of clobbering it with alt="".
        if (label) outImg.setAttribute('aria-label', label);
        outImg.setAttribute('data-ae-missing-alt', 'true');
      }
    }

    async function cloneNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return document.createTextNode(node.nodeValue || '');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = node.localName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) return null;

      // Preserve SVG-wrapped cover images, illustrations, and pure vector cartoons safely under strict CSP.
      if (tag === 'svg') {
        const role = (node.getAttribute('role') || '').trim();
        const ariaHidden = node.getAttribute('aria-hidden') || '';
        const titleNode = [...node.getElementsByTagName('*')].find(child => child.localName?.toLowerCase() === 'title');
        const descNode = [...node.getElementsByTagName('*')].find(child => child.localName?.toLowerCase() === 'desc');
        const imgEl = [...node.getElementsByTagName('*')].find(child => child.localName?.toLowerCase() === 'image');
        const labelled = textFromIdRefs(doc, node.getAttribute('aria-labelledby'));
        const svgDesc = [
          imgEl?.getAttribute('alt'), textFromIdRefs(doc, node.getAttribute('aria-describedby')),
          node.getAttribute('aria-description'), descNode?.textContent, imgEl?.getAttribute('aria-label'),
          node.getAttribute('aria-label'), labelled, titleNode?.textContent,
        ].map(value => value?.replace(/\s+/g, ' ').trim()).find(Boolean) || '';
        const svgTitle = (node.getAttribute('title') || imgEl?.getAttribute('title') || '').trim();
        const decorative = isDecorativeNode(node) || (imgEl ? isDecorativeNode(imgEl) : false);

        if (imgEl) {
          const src = imgEl.getAttribute('href') || imgEl.getAttribute('xlink:href') || imgEl.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') || '';
          images.push({ src, hasAlt: Boolean(svgDesc), altText: svgDesc, role, ariaHidden, hasTitle: Boolean(svgTitle) });
          if (src && !/^(javascript|vbscript):/i.test(src.trim())) {
            const resolved = /^data:image\//i.test(src) ? src : await assetResolver(resolvePath(chapterPath, src));
            if (resolved) {
              const outImg = document.createElement('img');
              outImg.setAttribute('src', resolved);
              outImg.setAttribute('loading', 'eager');
              outImg.className = 'epub-cover-img';
              applyImageMetadata(outImg, {
                alt: svgDesc ? svgDesc : (decorative ? '' : null),
                label: '',
                title: svgTitle,
                role,
                ariaHidden,
              });
              return outImg;
            }
          }
        }

        const vectorUrl = sanitizeInlineSvgToDataUrl(node);
        if (vectorUrl) {
          images.push({ src: 'inline-svg', hasAlt: Boolean(svgDesc), altText: svgDesc, role, ariaHidden, hasTitle: Boolean(svgTitle) });
          const outImg = document.createElement('img');
          outImg.setAttribute('src', vectorUrl);
          outImg.setAttribute('loading', 'eager');
          outImg.className = 'epub-svg-illustration';
          applyImageMetadata(outImg, {
            alt: svgDesc ? svgDesc : (decorative ? '' : null),
            label: '',
            title: svgTitle,
            role,
            ariaHidden,
          });
          return outImg;
        }

        const text = node.textContent?.trim();
        if (!text) return null;
        const p = document.createElement('p');
        p.className = 'epub-svg-note';
        p.textContent = text;
        return p;
      }

      // Safely convert embedded SVG/image <object> elements to <img> without running scripts.
      if (tag === 'object') {
        const type = (node.getAttribute('type') || '').toLowerCase();
        const data = node.getAttribute('data') || '';
        const isImgObj = type.startsWith('image/') || /\.(svg|png|jpe?g|gif|webp|avif|bmp)$/i.test(data.split('?')[0].split('#')[0]);
        if (isImgObj && data && !/^(javascript|vbscript):/i.test(data.trim())) {
          const resolved = /^data:image\//i.test(data) ? data : await assetResolver(resolvePath(chapterPath, data));
          if (resolved) {
            const role = (node.getAttribute('role') || '').trim();
            const ariaHidden = node.getAttribute('aria-hidden') || '';
            const label = (node.getAttribute('aria-label') || textFromIdRefs(doc, node.getAttribute('aria-labelledby')) || '').trim();
            const titleAttr = (node.getAttribute('title') || '').trim();
            const fallback = (node.textContent || '').replace(/\s+/g, ' ').trim();
            const desc = label || fallback;
            images.push({ src: data, hasAlt: Boolean(desc), altText: desc, role, ariaHidden, hasTitle: Boolean(titleAttr) });
            const outImg = document.createElement('img');
            outImg.setAttribute('src', resolved);
            outImg.setAttribute('loading', 'lazy');
            outImg.className = 'epub-object-img';
            applyImageMetadata(outImg, {
              alt: desc ? desc : (isDecorativeNode(node) ? '' : null),
              label: '',
              title: titleAttr,
              role,
              ariaHidden,
            });
            return outImg;
          }
        }
        return null;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        const frag = document.createDocumentFragment();
        for (const child of node.childNodes) {
          const cloned = await cloneNode(child);
          if (cloned) frag.append(cloned);
        }
        return frag;
      }

      // Normalize multiple h1s inside a chapter body cleanly to keep page hierarchy valid.
      const outTag = tag === 'h1' ? 'h2' : tag;
      const el = document.createElement(outTag);

      for (const attr of node.attributes) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) continue;
        if (KEEP_ATTRS.has(name)) {
          el.setAttribute(name === 'epub:type' ? 'data-epub-type' : name, attr.value);
        }
      }
      const rawClass = node.getAttribute('class') || '';
      if (/\b(figcap|caption)\b/i.test(rawClass) || /\bcaption\b/i.test(node.getAttribute('epub:type') || '')) {
        el.setAttribute('data-epub-caption', 'true');
      }

      // Support HTML/XHTML image elements inside figures or standalone cover pages.
      if (tag === 'img') {
        const src = node.getAttribute('src') || node.getAttribute('xlink:href') || node.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') || '';
        const alt = node.getAttribute('alt');
        const ariaLabel = (node.getAttribute('aria-label') || '').trim();
        const labelled = textFromIdRefs(doc, node.getAttribute('aria-labelledby'));
        const described = textFromIdRefs(doc, node.getAttribute('aria-describedby'));
        if (described) el.setAttribute('aria-description', described);
        const titleAttr = (node.getAttribute('title') || '').trim();
        const role = (node.getAttribute('role') || '').trim();
        const ariaHidden = node.getAttribute('aria-hidden') || '';
        const combinedLabel = ariaLabel || labelled;
        images.push({
          src,
          hasAlt: alt !== null,
          altText: (alt || combinedLabel || '').trim(),
          role,
          ariaHidden,
          hasTitle: Boolean(titleAttr),
        });
        if (src && !/^(javascript|vbscript):/i.test(src.trim())) {
          if (/^data:image\//i.test(src)) {
            el.setAttribute('src', src);
          } else {
            const assetPath = resolvePath(chapterPath, src);
            const resolved = await assetResolver(assetPath);
            if (resolved) {
              el.setAttribute('src', resolved);
              // Keep the displayed thumbnail but let the description use its original artwork.
              const originalPath = assetPath.replace(/[-_](?:tb|thumb|thumbnail)(?=\.[a-z0-9]+$)/i, '');
              if (originalPath !== assetPath) {
                const original = await assetResolver(originalPath).catch(error => {
                  if (error?.name === 'AbortError') throw error;
                  return null;
                });
                if (original) el.setAttribute('data-epub-alt-src', original);
              }
            } else {
              const placeholder = document.createElement('span');
              placeholder.className = 'epub-missing-img';
              placeholder.textContent = (alt || combinedLabel) ? `[Image: ${alt || combinedLabel}]` : '[Embedded image unavailable]';
              return placeholder;
            }
          }
        }
        el.removeAttribute('alt');
        el.removeAttribute('aria-label');
        el.removeAttribute('title');
        applyImageMetadata(el, {
          alt,
          label: combinedLabel,
          title: titleAttr,
          role,
          ariaHidden,
        });
        el.setAttribute('loading', 'lazy');
        return el;
      }

      if (tag === 'a') {
        const href = node.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
          el.setAttribute('href', href);
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        } else if (href && !/^(javascript|vbscript|data):/i.test(href.trim())) {
          const [targetFile, fragment] = href.split('#');
          el.setAttribute('href', '#' + (fragment || ''));
          if (onInternalLink) {
            el.dataset.epubHref = targetFile ? resolvePath(chapterPath, targetFile) : chapterPath;
            if (fragment) el.dataset.epubHash = fragment;
          }
        }
      }

      for (const child of node.childNodes) {
        const cloned = await cloneNode(child);
        if (cloned) el.append(cloned);
      }
      return el;
    }

    return (async () => {
      for (const child of body.childNodes) {
        const cloned = await cloneNode(child);
        if (cloned) temp.append(cloned);
      }
      const heading = temp.querySelector('h2,h3,h4');
      const docLang = doc.documentElement?.getAttribute('xml:lang') || doc.documentElement?.getAttribute('lang') || body?.getAttribute?.('xml:lang') || body?.getAttribute?.('lang') || '';
      const docDir = doc.documentElement?.getAttribute('dir') || body?.getAttribute?.('dir') || '';
      return {
        html: temp.innerHTML,
        text: (temp.textContent || '').replace(/\s+/g, ' ').trim(),
        title: (heading?.textContent || titleEl?.textContent || '').replace(/\s+/g, ' ').trim(),
        lang: docLang.trim(),
        dir: /^(ltr|rtl|auto)$/i.test(docDir.trim()) ? docDir.trim().toLowerCase() : '',
        images,
      };
    })();
  }

  function parseTocFromNav(navDoc, navPath) {
    const navs = [...navDoc.querySelectorAll('nav')];
    const tocNav = navs.find(n => (n.getAttribute('epub:type') || n.getAttribute('type') || n.getAttribute('role') || '').includes('toc')) || navs[0];
    if (!tocNav) return [];
    const items = [];
    for (const a of tocNav.querySelectorAll('a[href]')) {
      const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const href = a.getAttribute('href') || '';
      if (!label || !href) continue;
      items.push({ label, path: resolvePath(navPath, href), hash: href.includes('#') ? href.split('#')[1] : '' });
    }
    return items;
  }

  function parseTocFromNcx(ncxDoc, ncxPath) {
    const items = [];
    for (const point of ncxDoc.getElementsByTagName('*')) {
      if (point.localName?.toLowerCase() !== 'navpoint') continue;
      const labelEl = [...point.children].find(c => c.localName?.toLowerCase() === 'navlabel');
      const contentEl = [...point.children].find(c => c.localName?.toLowerCase() === 'content');
      const label = (labelEl?.textContent || '').replace(/\s+/g, ' ').trim();
      const src = contentEl?.getAttribute('src') || '';
      if (!label || !src) continue;
      items.push({ label, path: resolvePath(ncxPath, src), hash: src.includes('#') ? src.split('#')[1] : '' });
    }
    return items;
  }

  function buildAudit({ metadata, chapters, toc }) {
    const allImages = chapters.flatMap(ch => ch.images || []);
    const isDecorativeAudit = img => ['presentation', 'none'].includes((img.role || '').toLowerCase()) || img.ariaHidden === 'true';
    const decorativeImages = allImages.filter(isDecorativeAudit);
    const missingAlt = allImages.filter(img => !isDecorativeAudit(img) && !img.hasAlt);
    const totalWords = chapters.reduce((sum, ch) => sum + (ch.wordCount || 0), 0);
    const checks = [
      {
        id: 'title',
        label: 'Book title metadata',
        status: metadata.title ? 'pass' : 'warn',
        detail: metadata.title ? `Found "${metadata.title}"` : 'Missing dc:title metadata in OPF package.',
      },
      {
        id: 'lang',
        label: 'Document language',
        status: metadata.language ? 'pass' : 'warn',
        detail: metadata.language ? `Declared as "${metadata.language}"` : 'Missing dc:language attribute for screen readers.',
      },
      {
        id: 'toc',
        label: 'Navigation / Table of contents',
        status: toc.length > 0 ? 'pass' : 'warn',
        detail: toc.length > 0 ? `${toc.length} navigation entries detected.` : 'No EPUB nav/NCX table of contents found; using spine order.',
      },
      {
        id: 'chapters',
        label: 'Readable chapter structure',
        status: totalWords > 0 ? 'pass' : 'fail',
        detail: `${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'} · ${totalWords.toLocaleString()} words extracted.`,
      },
      {
        id: 'layout',
        label: 'Reflowable layout',
        status: metadata.layout === 'fixed' ? 'warn' : 'pass',
        detail: metadata.layout === 'fixed'
          ? 'Fixed-layout EPUB detected (pre-paginated); font-size and spacing reflow may be limited.'
          : 'Reflowable EPUB detected; typography and spacing settings apply cleanly.',
      },
      {
        id: 'alt',
        label: 'Image alternative text',
        status: missingAlt.length === 0 ? 'pass' : 'warn',
        detail: allImages.length === 0
          ? 'No embedded images detected.'
          : missingAlt.length === 0
            ? `All ${allImages.length} images include alt attributes.`
            : `${missingAlt.length} of ${allImages.length} images are missing alt attributes${decorativeImages.length ? ` (${decorativeImages.length} decorative)` : ''}.`,
      },
    ];
    return { checks, totalWords, imageCount: allImages.length, missingAltCount: missingAlt.length };
  }

  async function parseFile(file, { signal } = {}) {
    if (!file) throw new Error('Select an EPUB file first.');
    if (file.size > MAX_FILE_BYTES) throw new Error('EPUB files up to 100 MB are supported. Please choose a smaller file.');
    totalInflatedBytes = 0;
    const buffer = await file.arrayBuffer();
    signal?.throwIfAborted();
    const zip = readZipIndex(buffer);

    const containerBytes = await readEntry(zip, 'META-INF/container.xml');
    if (!containerBytes) throw new Error('Missing META-INF/container.xml. Please upload a valid .epub file.');
    const containerDoc = parseXml(decodeUtf8(containerBytes));
    const rootfile = [...containerDoc.getElementsByTagName('*')].find(el => el.localName?.toLowerCase() === 'rootfile');
    const opfPath = normalizePath(rootfile?.getAttribute('full-path') || '');
    if (!opfPath) throw new Error('Could not locate the EPUB package document (.opf).');

    const opfBytes = await readEntry(zip, opfPath);
    if (!opfBytes) throw new Error(`Missing EPUB package document: ${opfPath}`);
    const opfDoc = parseXml(decodeUtf8(opfBytes));

    const metaEls = [...opfDoc.getElementsByTagName('*')].filter(el => el.localName?.toLowerCase() === 'meta');
    const isFixedLayout = metaEls.some(el => (el.getAttribute('property') || '') === 'rendition:layout' && /pre-paginated/i.test(el.textContent || ''));
    const metadata = {
      title: getMetaText(opfDoc, ['title']) || file.name.replace(/\.epub$/i, ''),
      author: getMetaText(opfDoc, ['creator']) || 'Unknown author',
      language: getMetaText(opfDoc, ['language']) || '',
      publisher: getMetaText(opfDoc, ['publisher']) || '',
      identifier: getMetaText(opfDoc, ['identifier']) || '',
      layout: isFixedLayout ? 'fixed' : 'reflowable',
      fileName: file.name,
      fileSize: file.size,
    };

    const manifest = new Map();
    let navItem = null;
    let ncxItem = null;
    for (const el of opfDoc.getElementsByTagName('*')) {
      if (el.localName?.toLowerCase() !== 'item') continue;
      const id = el.getAttribute('id') || '';
      const href = el.getAttribute('href') || '';
      const mediaType = el.getAttribute('media-type') || '';
      const properties = el.getAttribute('properties') || '';
      if (!id || !href) continue;
      const entry = { id, path: resolvePath(opfPath, href), mediaType, properties };
      manifest.set(id, entry);
      if (/\bnav\b/.test(properties)) navItem = entry;
      if (mediaType === 'application/x-dtbncx+xml' || extOf(href) === 'ncx') ncxItem = entry;
    }

    const spineIds = [...opfDoc.getElementsByTagName('*')]
      .filter(el => el.localName?.toLowerCase() === 'itemref')
      .map(el => el.getAttribute('idref'))
      .filter(Boolean);

    const imageCache = new Map();
    async function assetResolver(assetPath) {
      signal?.throwIfAborted();
      const key = normalizePath(assetPath);
      if (imageCache.has(key)) return imageCache.get(key);
      const data = await readEntry(zip, key);
      if (!data) { imageCache.set(key, null); return null; }
      const mime = MIME_BY_EXT[extOf(key)] || 'application/octet-stream';
      if (!mime.startsWith('image/')) { imageCache.set(key, null); return null; }
      const dataUrl = `data:${mime};base64,${bytesToBase64(data)}`;
      imageCache.set(key, dataUrl);
      return dataUrl;
    }

    let toc = [];
    if (navItem) {
      const navBytes = await readEntry(zip, navItem.path);
      if (navBytes) toc = parseTocFromNav(parseXml(decodeUtf8(navBytes)), navItem.path);
    }
    if (!toc.length && ncxItem) {
      const ncxBytes = await readEntry(zip, ncxItem.path);
      if (ncxBytes) toc = parseTocFromNcx(parseXml(decodeUtf8(ncxBytes)), ncxItem.path);
    }

    const tocLabelByPath = new Map();
    for (const item of toc) if (!tocLabelByPath.has(item.path)) tocLabelByPath.set(item.path, item.label);

    const chapters = [];
    for (const idref of spineIds) {
      signal?.throwIfAborted();
      const item = manifest.get(idref);
      if (!item) continue;
      const mediaType = MIME_BY_EXT[extOf(item.path)] || item.mediaType;
      let parsed;
      if (mediaType.startsWith('image/')) {
        const src = await assetResolver(item.path);
        if (!src) continue;
        const image = document.createElement('img');
        image.src = src;
        image.setAttribute('data-ae-missing-alt', 'true');
        parsed = { html: image.outerHTML, text: '', images: [{ src: item.path, hasAlt: false }] };
      } else {
        if (!/xhtml|html|xml/i.test(mediaType)) continue;
        const chapterBytes = await readEntry(zip, item.path);
        if (!chapterBytes) continue;
        // A blank item in the spine still occupies its original page position.
        parsed = await sanitizeChapterHtml(decodeUtf8(chapterBytes), item.path, assetResolver, true);
      }
      const wordCount = parsed.text ? parsed.text.split(/\s+/).filter(Boolean).length : 0;
      chapters.push({
        id: item.id,
        path: item.path,
        title: tocLabelByPath.get(item.path) || parsed.title || `Chapter ${chapters.length + 1}`,
        html: parsed.html,
        text: parsed.text,
        lang: parsed.lang || metadata.language || '',
        dir: parsed.dir || '',
        wordCount,
        images: parsed.images,
      });
    }

    if (!chapters.length) {
      throw new Error('No readable pages were found inside this EPUB file.');
    }

    return {
      kind: 'epub',
      metadata,
      toc: chapters.map((ch, index) => ({ label: ch.title, index })),
      chapters,
      audit: buildAudit({ metadata, chapters, toc }),
    };
  }

  return { parseFile };
})();
