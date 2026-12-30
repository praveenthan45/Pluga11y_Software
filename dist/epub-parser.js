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
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', oga: 'audio/ogg', ogg: 'audio/ogg',
    wav: 'audio/wav', opus: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg',
    vtt: 'text/vtt',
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
  const PROTECTED_BOOK = 'This EPUB contains encrypted or DRM-protected content. Open an unprotected copy.';
  const FONT_OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);
  const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
    for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
    return byte;
  });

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
      if (seg === '..') {
        if (!parts.length) return '';
        parts.pop();
      }
      else parts.push(seg);
    }
    return parts.join('/');
  }

  function findEocd(view) {
    const min = Math.max(0, view.byteLength - 65557);
    for (let pos = view.byteLength - 22; pos >= min; pos--) {
      if (view.getUint32(pos, true) === 0x06054b50 && pos + 22 + view.getUint16(pos + 20, true) === view.byteLength) return pos;
    }
    throw new Error('This file is not a valid EPUB archive (missing ZIP directory).');
  }

  function readZipIndex(buffer, signal) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const eocd = findEocd(view);
    const totalEntries = view.getUint16(eocd + 10, true);
    if (totalEntries > MAX_ZIP_ENTRIES) {
      throw new Error('EPUB archive contains too many entries to process safely.');
    }
    const centralStart = view.getUint32(eocd + 16, true);
    const centralEnd = centralStart + view.getUint32(eocd + 12, true);
    const invalid = () => new Error('This EPUB contains a corrupt ZIP directory.');
    if (centralEnd > eocd || view.getUint32(eocd + 4, true) !== 0 || view.getUint16(eocd + 8, true) !== totalEntries) throw invalid();
    let offset = centralStart;
    const entries = new Map();
    let declaredTotal = 0;

    for (let i = 0; i < totalEntries; i++) {
      if (offset + 46 > centralEnd || view.getUint32(offset, true) !== 0x02014b50) throw invalid();
      if (view.getUint16(offset + 8, true) & 0x41) throw new Error(PROTECTED_BOOK);
      const method = view.getUint16(offset + 10, true);
      const crc = view.getUint32(offset + 16, true);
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
      const nextOffset = offset + 46 + nameLen + extraLen + commentLen;
      if (nextOffset > centralEnd || localOffset + 30 > centralStart) throw invalid();
      const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLen);
      const rawName = decodeUtf8(nameBytes);
      if (rawName.includes('\0') || /^(?:[\\/]|[a-z]:)|(^|[\\/])\.\.([\\/]|$)/i.test(rawName)) throw new Error('EPUB archive contains an invalid entry path.');
      const name = normalizePath(rawName);
      if (name && !rawName.endsWith('/')) {
        if (entries.has(name)) throw invalid();
        entries.set(name, { name, method, compSize, uncompSize, localOffset, crc });
      }
      offset = nextOffset;
    }
    return { bytes, view, entries, centralStart, signal };
  }

  async function inflateRaw(compressed, expectedSize, signal) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Your browser does not support native ZIP decompression. Please use a modern browser.');
    }
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const chunks = [];
    let length = 0;
    const abort = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      while (true) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > expectedSize) {
          abort();
          throw new Error('EPUB archive expands beyond its declared size.');
        }
        chunks.push(value);
      }
      signal?.throwIfAborted();
    } finally {
      signal?.removeEventListener('abort', abort);
      reader.releaseLock();
    }
    const merged = new Uint8Array(length);
    let pos = 0;
    for (const chunk of chunks) { merged.set(chunk, pos); pos += chunk.byteLength; }
    return merged;
  }

  async function readEntry(zip, pathStr) {
    zip.signal?.throwIfAborted();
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
    const corrupt = () => new Error(`Corrupt EPUB entry: ${target}`);
    if (base + 30 > zip.centralStart || zip.view.getUint32(base, true) !== 0x04034b50) {
      throw new Error(`Corrupt EPUB entry: ${target}`);
    }
    const nameLen = zip.view.getUint16(base + 26, true);
    const extraLen = zip.view.getUint16(base + 28, true);
    const dataStart = base + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compSize;
    if (zip.view.getUint16(base + 6, true) & 0x41) throw new Error(PROTECTED_BOOK);
    if (dataEnd > zip.centralStart || zip.view.getUint16(base + 8, true) !== entry.method ||
        normalizePath(decodeUtf8(zip.bytes.subarray(base + 30, base + 30 + nameLen))) !== entry.name) throw corrupt();
    const slice = zip.bytes.subarray(dataStart, dataEnd);
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`Unsupported compression method in ${target}.`);
    let data;
    try {
      data = entry.method === 0 ? slice : await inflateRaw(slice, entry.uncompSize, zip.signal);
    } catch (error) {
      zip.signal?.throwIfAborted();
      if (/safe|declared size|browser/.test(error.message)) throw error;
      throw corrupt();
    }
    if (data.length !== entry.uncompSize) throw corrupt();
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    if (((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw corrupt();
    return data;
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
      throw new Error('This EPUB contains invalid package or navigation XML.');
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

  const TYPOGRAPHY = new Set('direction unicode-bidi writing-mode text-orientation ruby-position text-combine-upright font-family font-style font-weight font-variant text-decoration white-space vertical-align'.split(' '));
  const FIXED_STYLES = new Set('position left right top bottom inset width height max-width max-height min-width min-height transform transform-origin display flex flex-direction align-items justify-content grid-template-columns gap margin margin-top margin-left margin-right margin-bottom padding border border-radius color background-color font-size line-height letter-spacing word-spacing text-align opacity z-index object-fit visibility overflow'.split(' '));
  const MATH_TAGS = new Set('math mrow mi mn mo mtext ms mspace mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd semantics annotation'.split(' '));
  const MATH_ATTRS = new Set('display mathvariant mathsize mathcolor mathbackground stretchy symmetric fence separator lspace rspace movablelimits linethickness bevelled accent accentunder open close separators notation scriptlevel displaystyle width height depth columnalign rowalign columnspan rowspan encoding'.split(' '));
  const LOCAL_RESOURCE = /^(?![a-z][a-z\d+.-]*:|\/\/|\\\\)/i;
  const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)(?:;[a-z\d=+-]+)*,/i;
  let fontNumber = 0;

  async function chapterPresentation(doc, body, chapterPath, assets, fixed) {
    const styles = new Map();
    const declarations = document.createElement('span').style;
    const families = new Map();
    const embeddedFonts = [];
    const sources = [...doc.querySelectorAll('style,link[rel~="stylesheet"]')];
    const sheets = [];
    for (const source of sources) {
      const href = source.getAttribute('href') || '';
      if (href && !LOCAL_RESOURCE.test(href.trim())) continue;
      const path = href ? resolvePath(chapterPath, href) : chapterPath;
      const text = href ? await assets.text(path) : source.textContent;
      if (text && text.length <= 512 * 1024) sheets.push({ path, text: text.replace(/\/\*[\s\S]*?\*\//g, '') });
    }
    for (const { text, path } of sheets) {
      for (const [, face] of text.matchAll(/@font-face\s*\{([^{}]*)\}/gi)) {
        declarations.cssText = face;
        const family = declarations.getPropertyValue('font-family').trim().replace(/^['"]|['"]$/g, '');
        if (!family) continue;
        for (const match of face.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)'"]+))\s*\)/gi)) {
          const href = match[1] || match[2] || match[3];
          if (!LOCAL_RESOURCE.test(href)) continue;
          const font = await assets.font(resolvePath(path, href));
          if (!font) continue;
          if (!families.has(family)) families.set(family, font.family);
          const weight = declarations.getPropertyValue('font-weight');
          const style = declarations.getPropertyValue('font-style');
          embeddedFonts.push({ ...font, family: families.get(family), weight, style });
          break;
        }
      }
    }
    function collect(node, css) {
      if (!css) return;
      declarations.cssText = css;
      const values = styles.get(node) || new Map();
      for (const property of Array.from(declarations)) {
        if (!TYPOGRAPHY.has(property) && !(fixed && FIXED_STYLES.has(property))) continue;
        let value = declarations.getPropertyValue(property).trim();
        if (!value || /url\s*\(|expression\s*\(|(?:-moz-binding)|\\/i.test(value)) continue;
        if (property === 'position' && !['static', 'relative', 'absolute'].includes(value)) continue;
        if (property === 'font-family') {
          value = value.split(',').map(name => {
            const family = name.trim().replace(/^['"]|['"]$/g, '');
            return families.get(family) || name.trim();
          }).join(', ');
        }
        values.set(property, value);
      }
      if (values.size) styles.set(node, values);
    }
    for (const { text } of sheets) {
      let sheet;
      try { sheet = new CSSStyleSheet(); sheet.replaceSync(text); } catch { sheet = null; }
      const rules = sheet?.cssRules ? Array.from(sheet.cssRules, rule => [rule.selectorText, rule.style?.cssText]) :
        [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, css]) => [selector.trim(), css]);
      for (const [selector, css] of rules) {
        if (!selector || selector.startsWith('@') || !css) continue;
        try {
          for (const node of doc.querySelectorAll(selector)) {
            if (node === body || node === doc.documentElement || body.contains(node)) collect(node, css);
          }
        } catch { /* Ignore syntax unsupported by the browser. */ }
      }
    }
    for (const node of new Set([doc.documentElement, body, ...body.querySelectorAll('[style]')])) {
      if (node) collect(node, node.getAttribute?.('style'));
    }
    return {
      fonts: embeddedFonts,
      style(node, out) {
        for (const [property, value] of styles.get(node) || []) out.style.setProperty(property, value);
      },
      bodyStyle(out) {
        this.style(doc.documentElement, out);
        this.style(body, out);
        // The host governs page size and scrolling; the book governs its fixed canvas.
        for (const property of ['transform', 'position', 'top', 'left', 'right', 'bottom', 'margin', 'overflow']) out.style.removeProperty(property);
      },
    };
  }

  function fixedViewport(doc) {
    const viewport = doc.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';
    const dimension = key => Number(viewport.match(new RegExp(`\\b${key}\\s*=\\s*(\\d+(?:\\.\\d+)?)`, 'i'))?.[1]);
    const width = dimension('width');
    const height = dimension('height');
    return width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { width, height } : null;
  }

  async function sanitizeChapterHtml(rawText, chapterPath, assets, { fixed, ordinal }) {
    const parser = new DOMParser();
    const safeRaw = guardXmlEntities(rawText);
    let doc = parser.parseFromString(safeRaw, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) {
      // Parse legacy HTML into an inert template before copying any resources into the page.
      const template = document.createElement('template');
      template.innerHTML = safeRaw;
      doc = template.content;
    }

    const titleEl = doc.querySelector('title');
    const body = doc.body || doc.documentElement || doc;
    const temp = document.createElement('div');
    const presentation = await chapterPresentation(doc, body, chapterPath, assets, fixed);
    const bodyStyle = document.createElement('div');
    presentation.bodyStyle(bodyStyle);
    const scopeId = id => `epub-${ordinal}-${id}`;
    const localAsset = (href, kind) => LOCAL_RESOURCE.test(href.trim()) ? assets[kind](resolvePath(chapterPath, href)) : null;
    const images = [];
    const ALLOWED_TAGS = new Set([
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote', 'pre', 'code',
      'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'em', 'strong', 'b', 'i', 'u', 's', 'mark',
      'small', 'sub', 'sup', 'abbr', 'cite', 'q', 'dfn', 'kbd', 'samp', 'var', 'time',
      'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
      'figure', 'figcaption', 'img', 'a', 'div', 'section', 'article', 'aside', 'header',
      'footer', 'span', 'details', 'summary', 'nav', 'ruby', 'rt', 'rp', 'bdi', 'bdo',
    ]);
    const BLOCKED_TAGS = new Set(['script', 'style', 'iframe', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'noscript']);
    const KEEP_ATTRS = new Set(['alt', 'title', 'lang', 'xml:lang', 'dir', 'colspan', 'rowspan', 'scope', 'headers', 'start', 'type', 'aria-label', 'aria-labelledby', 'aria-description', 'aria-describedby', 'aria-hidden', 'role', 'id', 'epub:type']);
    const idRefs = new Set(['aria-labelledby', 'aria-describedby', 'headers']);

    function textFromIdRefs(rootDoc, attrValue) {
      if (!attrValue || !rootDoc) return '';
      const parts = [];
      for (const refId of String(attrValue).trim().split(/\s+/)) {
        if (!refId) continue;
        const target = rootDoc.getElementById?.(refId) || [...rootDoc.querySelectorAll('[id]')].find(item => item.getAttribute('id') === refId);
        const txt = target?.textContent?.replace(/\s+/g, ' ').trim();
        if (txt) parts.push(txt);
      }
      return parts.join(' ').trim();
    }

    function isDecorativeNode(el) {
      if (!el) return false;
      const role = (el.getAttribute('role') || '').trim().toLowerCase();
      return role === 'presentation' || role === 'none' || Boolean(el.closest('[aria-hidden="true"]'));
    }

    async function sanitizeInlineSvgToDataUrl(svgNode) {
      const SHAPE_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'text', 'tspan', 'g', 'use']);
      const hasShapes = [...svgNode.getElementsByTagName('*')].some(child => SHAPE_TAGS.has(child.localName?.toLowerCase()) || child.localName === 'image');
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
            if (dTag === 'image') {
              const url = EMBEDDED_IMAGE.test(attr.value) ? attr.value : await localAsset(attr.value, 'image');
              if (url) descendant.setAttribute('href', url);
            }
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
      assets.signal?.throwIfAborted();
      const tag = node.localName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) return null;
      if (node.hasAttribute('hidden') || /^(?:none)$/i.test(node.style?.display || '')) return null;

      if (tag === 'audio' || tag === 'video') {
        const candidates = [node, ...node.querySelectorAll('source')];
        const media = document.createElement(tag);
        media.controls = true;
        media.preload = 'none';
        for (const candidate of candidates) {
          const href = candidate.getAttribute('src');
          const asset = href && await localAsset(href, 'media');
          if (!asset?.type.startsWith(tag + '/')) continue;
          const source = document.createElement('source');
          source.src = asset.url;
          source.type = asset.type;
          media.append(source);
        }
        if (media.childElementCount) {
          const label = node.getAttribute('aria-label') || textFromIdRefs(doc, node.getAttribute('aria-labelledby'));
          if (label) media.setAttribute('aria-label', label);
          if (node.id) { media.id = scopeId(node.id); media.dataset.epubAnchor = node.id; }
          if (tag === 'video') {
            const poster = node.getAttribute('poster');
            const image = poster && await localAsset(poster, 'image');
            if (image) media.poster = image;
          }
          for (const caption of node.querySelectorAll('track[src]')) {
            const asset = await localAsset(caption.getAttribute('src'), 'media');
            if (asset?.type !== 'text/vtt') continue;
            const track = document.createElement('track');
            track.src = asset.url;
            for (const name of ['kind', 'srclang', 'label', 'default']) {
              if (caption.hasAttribute(name)) track.setAttribute(name, caption.getAttribute(name));
            }
            media.append(track);
          }
          return media;
        }
        const fallback = document.createElement('p');
        fallback.textContent = node.textContent.trim() || 'Embedded media is unavailable.';
        return fallback;
      }

      if ((node.namespaceURI === 'http://www.w3.org/1998/Math/MathML' || tag === 'math') && MATH_TAGS.has(tag)) {
        const math = document.createElementNS('http://www.w3.org/1998/Math/MathML', tag);
        for (const attr of node.attributes) {
          if (MATH_ATTRS.has(attr.name) || attr.name === 'aria-label') math.setAttribute(attr.name, attr.value);
        }
        if (node.id) { math.id = scopeId(node.id); math.setAttribute('data-epub-anchor', node.id); }
        for (const child of node.childNodes) {
          if (child.nodeType !== Node.TEXT_NODE && !MATH_TAGS.has(child.localName?.toLowerCase())) continue;
          const clean = await cloneNode(child);
          if (clean) math.append(clean);
        }
        return math;
      }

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

        const hasVectorContent = [...node.getElementsByTagName('*')].some(child =>
          /^(?:path|circle|ellipse|rect|polygon|polyline|line|text|use)$/i.test(child.localName));
        if (imgEl && !hasVectorContent && node.getElementsByTagNameNS('*', 'image').length === 1) {
          const src = imgEl.getAttribute('href') || imgEl.getAttribute('xlink:href') || imgEl.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href') || '';
          images.push({ src, hasAlt: Boolean(svgDesc), altText: svgDesc, role, ariaHidden, hasTitle: Boolean(svgTitle) });
          if (src && !/^(javascript|vbscript):/i.test(src.trim())) {
            const resolved = EMBEDDED_IMAGE.test(src) ? src : await localAsset(src, 'image');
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
              if (node.id) { outImg.id = scopeId(node.id); outImg.dataset.epubAnchor = node.id; }
              return outImg;
            }
          }
        }

        const vectorUrl = await sanitizeInlineSvgToDataUrl(node);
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
          if (node.id) { outImg.id = scopeId(node.id); outImg.dataset.epubAnchor = node.id; }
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
          const resolved = EMBEDDED_IMAGE.test(data) ? data : await localAsset(data, 'image');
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
      presentation.style(node, el);

      for (const attr of node.attributes) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) continue;
        if (!KEEP_ATTRS.has(name)) continue;
        if (name === 'id') { el.id = scopeId(attr.value); el.dataset.epubAnchor = attr.value; }
        else if (idRefs.has(name)) el.setAttribute(name, attr.value.trim().split(/\s+/).map(scopeId).join(' '));
        else el.setAttribute(name === 'epub:type' ? 'data-epub-type' : name === 'xml:lang' ? 'lang' : name, attr.value);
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
          if (EMBEDDED_IMAGE.test(src)) {
            el.setAttribute('src', src);
          } else {
            const assetPath = LOCAL_RESOURCE.test(src.trim()) ? resolvePath(chapterPath, src) : '';
            const resolved = assetPath && await assets.image(assetPath);
            if (resolved) {
              el.setAttribute('src', resolved);
              // Keep the displayed thumbnail but let the description use its original artwork.
              const originalPath = assetPath.replace(/[-_](?:tb|thumb|thumbnail)(?=\.[a-z0-9]+$)/i, '');
              if (originalPath !== assetPath) {
                const original = await assets.image(originalPath).catch(error => {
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
        el.setAttribute('decoding', 'async');
        for (const dimension of ['width', 'height']) {
          const value = node.getAttribute(dimension);
          if (/^\d{1,5}$/.test(value || '')) el.setAttribute(dimension, value);
        }
        return el;
      }

      if (tag === 'a') {
        const href = (node.getAttribute('href') || '').trim();
        if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
          el.setAttribute('href', href);
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        } else if (href && LOCAL_RESOURCE.test(href.trim())) {
          const [targetFile, fragment] = href.split('#');
          el.setAttribute('href', '#' + (fragment || ''));
          el.dataset.epubHref = targetFile ? resolvePath(chapterPath, targetFile) : chapterPath;
          if (fragment) el.dataset.epubHash = fragment;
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
        text: Array.from(temp.childNodes, node => node.textContent).join(' ').replace(/\s+/g, ' ').trim(),
        title: (heading?.textContent || titleEl?.textContent || '').replace(/\s+/g, ' ').trim(),
        lang: docLang.trim(),
        dir: /^(ltr|rtl|auto)$/i.test(docDir.trim()) ? docDir.trim().toLowerCase() : '',
        style: bodyStyle.getAttribute('style') || '',
        viewport: fixed ? fixedViewport(doc) : null,
        fonts: presentation.fonts,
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
    const isDecorativeAudit = img => ['presentation', 'none'].includes((img.role || '').toLowerCase()) ||
      img.ariaHidden === 'true' || (img.hasAlt && !img.altText && !img.hasTitle);
    const decorativeImages = allImages.filter(isDecorativeAudit);
    const missingAlt = allImages.filter(img => !isDecorativeAudit(img) && !img.hasAlt);
    const totalWords = chapters.reduce((sum, ch) => sum + (ch.wordCount || 0), 0);
    const fixedPages = chapters.filter(ch => ch.fixed);
    const hasNarration = chapters.some(ch => ch.narration.length);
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
        status: totalWords > 0 || allImages.length > 0 || chapters.some(ch => ch.html.includes('<audio') || ch.html.includes('<video')) ? 'pass' : 'warn',
        detail: `${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'} · ${totalWords.toLocaleString()} words extracted.`,
      },
      {
        id: 'layout',
        label: 'Reflowable layout',
        status: fixedPages.length ? 'warn' : 'pass',
        detail: fixedPages.length
          ? `${fixedPages.length} fixed-layout page(s). Pages with declared dimensions retain their canvas. Text reflow is limited on these pages.`
          : 'Reflowable pages support the reader’s typography and spacing settings.',
      },
      {
        id: 'alt',
        label: 'Image alternative text',
        status: missingAlt.length === 0 ? 'pass' : 'warn',
        detail: allImages.length === 0
          ? 'No embedded images detected.'
          : missingAlt.length === 0
            ? 'No missing alt attributes were detected on non-decorative images.'
            : `${missingAlt.length} of ${allImages.length} images are missing alt attributes${decorativeImages.length ? ` (${decorativeImages.length} decorative)` : ''}.`,
      },
    ];
    if (metadata.protectedFonts) checks.push({
      id: 'fonts', label: 'Embedded fonts', status: 'warn',
      detail: 'Obfuscated fonts are skipped. Other embedded fonts and system fallback fonts can still be used.',
    });
    if (metadata.hasMediaOverlays) checks.push({
      id: 'narration', label: 'Recorded narration', status: hasNarration ? 'pass' : 'warn',
      detail: hasNarration ? 'Playback is available for supported, packaged narration clips.' : 'No supported narration clips could be opened.',
    });
    return { checks, totalWords, imageCount: allImages.length, missingAltCount: missingAlt.length };
  }

  function smilTime(value) {
    const clock = (value || '').trim().replace(/^npt=/i, '');
    if (/^\d+(?::\d{2}){1,2}(?:\.\d+)?$/.test(clock)) {
      return clock.split(':').reduce((seconds, time) => seconds * 60 + Number(time), 0);
    }
    const number = /^(\d+(?:\.\d+)?|\.\d+)(h|min|s|ms)?$/.exec(clock);
    return number ? Number(number[1]) * ({ h: 3600, min: 60, ms: .001, s: 1 }[number[2] || 's']) : null;
  }

  async function readNarration(item, chapterPath, assets) {
    if (!item) return [];
    const text = await assets.text(item.path);
    if (!text) return [];
    const clips = [];
    const pairs = parseXml(text).getElementsByTagNameNS('*', 'par');
    for (const pair of pairs) {
      const children = [...pair.children];
      const audio = children.find(el => el.localName === 'audio');
      const target = children.find(el => el.localName === 'text')?.getAttribute('src') || '';
      const [contentPath, anchor = ''] = target.split('#');
      if (!audio || !target || (contentPath && resolvePath(item.path, contentPath) !== chapterPath)) continue;
      const audioPath = audio.getAttribute('src') || '';
      if (!audioPath || !LOCAL_RESOURCE.test(audioPath)) continue;
      const asset = await assets.media(resolvePath(item.path, audioPath));
      if (!asset?.type.startsWith('audio/')) continue;
      const start = smilTime(audio.getAttribute('clipBegin')) ?? 0;
      const end = smilTime(audio.getAttribute('clipEnd'));
      if (end !== null && end <= start) continue;
      clips.push({ src: asset.url, start, end, anchor });
    }
    return clips;
  }

  async function parseFile(file, { signal } = {}) {
    if (!file) throw new Error('Select an EPUB file first.');
    if (file.size > MAX_FILE_BYTES) throw new Error('EPUB files up to 100 MB are supported. Please choose a smaller file.');
    const buffer = await file.arrayBuffer();
    signal?.throwIfAborted();
    const zip = readZipIndex(buffer, signal);
    const mimetype = await readEntry(zip, 'mimetype');
    if (mimetype && decodeUtf8(mimetype).trim() !== 'application/epub+zip') {
      throw new Error('This ZIP file does not declare an EPUB publication.');
    }
    const protectedFonts = new Set();
    const encryption = await readEntry(zip, 'META-INF/encryption.xml');
    if (encryption) {
      const protectedItems = parseXml(decodeUtf8(encryption)).getElementsByTagNameNS('*', 'EncryptedData');
      for (const item of protectedItems) {
        const algorithm = item.getElementsByTagNameNS('*', 'EncryptionMethod')[0]?.getAttribute('Algorithm');
        const resource = item.getElementsByTagNameNS('*', 'CipherReference')[0]?.getAttribute('URI');
        const path = resource && resolvePath('', resource);
        if (!FONT_OBFUSCATION.has(algorithm) || !path) throw new Error(PROTECTED_BOOK);
        protectedFonts.add(path);
      }
    }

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
    const property = name => metaEls.find(el => el.getAttribute('property') === name)?.textContent.trim() || '';
    const spine = [...opfDoc.getElementsByTagName('*')].find(el => el.localName === 'spine');
    const isFixedLayout = property('rendition:layout') === 'pre-paginated' ||
      metaEls.some(el => el.getAttribute('name') === 'fixed-layout' && el.getAttribute('content') === 'true');
    const language = getMetaText(opfDoc, ['language']);
    const direction = spine?.getAttribute('page-progression-direction');
    const metadata = {
      title: getMetaText(opfDoc, ['title']) || file.name.replace(/\.epub$/i, ''),
      author: getMetaText(opfDoc, ['creator']) || 'Unknown author',
      language,
      publisher: getMetaText(opfDoc, ['publisher']) || '',
      identifier: getMetaText(opfDoc, ['identifier']) || '',
      layout: isFixedLayout ? 'fixed' : 'reflowable',
      direction: direction === 'rtl' || direction === 'ltr' ? direction : '',
      summary: property('schema:accessibilitySummary'),
      description: getMetaText(opfDoc, ['description']),
      protectedFonts: protectedFonts.size,
      singlePage: property('rendition:spread') === 'none',
      fileName: file.name,
      fileSize: file.size,
    };

    const manifest = new Map();
    let navItem = null;
    let ncxItem = null;
    let coverItem = null;
    const coverId = metaEls.find(el => el.getAttribute('name') === 'cover')?.getAttribute('content');
    for (const el of opfDoc.getElementsByTagName('*')) {
      if (el.localName?.toLowerCase() !== 'item') continue;
      const id = el.getAttribute('id') || '';
      const href = el.getAttribute('href') || '';
      const mediaType = el.getAttribute('media-type') || '';
      const properties = el.getAttribute('properties') || '';
      if (!id || !href || !LOCAL_RESOURCE.test(href.trim())) continue;
      const entry = { id, path: resolvePath(opfPath, href), mediaType, narration: el.getAttribute('media-overlay') };
      manifest.set(id, entry);
      if (/\bnav\b/.test(properties)) navItem = entry;
      if (/\bcover-image\b/.test(properties) || id === coverId) coverItem = entry;
      if (mediaType === 'application/x-dtbncx+xml' || extOf(href) === 'ncx') ncxItem = entry;
    }
    if (manifest.has(spine?.getAttribute('toc'))) ncxItem = manifest.get(spine.getAttribute('toc'));

    const spineItems = [...(spine?.children || [])].filter(el => el.localName === 'itemref');
    const resources = new Map();
    const objectUrls = new Set();
    const mimeTypes = new Map([...manifest.values()].map(item => [item.path, item.mediaType]));
    const dispose = () => {
      for (const url of objectUrls) URL.revokeObjectURL(url);
      objectUrls.clear();
    };
    async function asset(path, kind) {
      if (!path || protectedFonts.has(path)) return null;
      const key = `${kind}:${path}`;
      if (resources.has(key)) return resources.get(key);
      const type = MIME_BY_EXT[extOf(path)] || mimeTypes.get(path) || '';
      const valid = kind === 'image' ? /^image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml)$/.test(type) :
        kind === 'font' ? type.startsWith('font/') : /^(?:audio\/|video\/|text\/vtt$)/.test(type);
      const bytes = valid && await readEntry(zip, path);
      let result = null;
      if (bytes && kind === 'media' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(new Blob([bytes], { type }));
        objectUrls.add(url);
        result = { url, type };
      } else if (bytes && kind !== 'media') {
        const url = `data:${type};base64,${bytesToBase64(bytes)}`;
        result = kind === 'font' ? { url, family: `EPUBFont-${++fontNumber}` } : url;
      }
      resources.set(key, result);
      return result;
    }
    const assets = {
      signal,
      image: path => asset(path, 'image'),
      media: path => asset(path, 'media'),
      font: path => asset(path, 'font'),
      async text(path) { const bytes = await readEntry(zip, path); return bytes ? decodeUtf8(bytes) : ''; },
    };

    try {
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
      for (const ref of spineItems) {
        signal?.throwIfAborted();
        const item = manifest.get(ref.getAttribute('idref'));
        if (!item) continue;
        const properties = (ref.getAttribute('properties') || '').split(/\s+/);
        const fixed = properties.includes('rendition:layout-pre-paginated') ||
          (isFixedLayout && !properties.includes('rendition:layout-reflowable'));
        const mediaType = MIME_BY_EXT[extOf(item.path)] || item.mediaType;
        let parsed;
        if (mediaType === 'image/svg+xml') {
          const svg = await assets.text(item.path);
          if (svg) parsed = await sanitizeChapterHtml(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${guardXmlEntities(svg).replace(/^\s*<\?xml[^?]*\?>/i, '')}</body></html>`,
            item.path, assets, { fixed, ordinal: chapters.length });
        }
        if (!parsed && mediaType.startsWith('image/')) {
          const src = await assets.image(item.path);
          if (!src) continue;
          const image = document.createElement('img');
          image.src = src;
          image.setAttribute('data-ae-missing-alt', 'true');
          parsed = { html: image.outerHTML, text: '', images: [{ src: item.path, hasAlt: false }] };
        } else if (!parsed) {
          if (!/xhtml|html|xml/i.test(mediaType)) continue;
          const chapterBytes = await readEntry(zip, item.path);
          if (!chapterBytes) continue;
          // A blank item in the spine still occupies its original page position.
          parsed = await sanitizeChapterHtml(decodeUtf8(chapterBytes), item.path, assets, { fixed, ordinal: chapters.length });
        }
        let narration = [];
        if (item.narration) {
          metadata.hasMediaOverlays = true;
          try { narration = await readNarration(manifest.get(item.narration), item.path, assets); }
          catch (error) { signal?.throwIfAborted(); if (error.message === PROTECTED_BOOK) throw error; }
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
          fixed,
          viewport: parsed.viewport,
          style: parsed.style,
          fonts: parsed.fonts || [],
          narration,
        });
      }

      if (!chapters.length) {
        throw new Error('No readable pages were found inside this EPUB file.');
      }

      metadata.cover = coverItem ? await assets.image(coverItem.path) : null;
      const navigation = toc.map(item => ({ ...item, index: chapters.findIndex(chapter => chapter.path === item.path) })).filter(item => item.index >= 0);
      return {
        kind: 'epub',
        metadata,
        toc: navigation.length ? navigation : chapters.map((ch, index) => ({ label: ch.title, index })),
        chapters,
        audit: buildAudit({ metadata, chapters, toc }),
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  return { parseFile };
})();
