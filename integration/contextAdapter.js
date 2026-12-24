// Context detection, shortlisted 46-setting policy for EPUB readers,
// and isolated storage namespaces so Website and EPUB never collide.

export const VALID_CONTEXTS = Object.freeze(['website', 'epub']);

// Exact 6 categories and 46 shortlisted settings from the specification & Excel guide.
// Excluded in EPUB (14): steps, captions, liveCaptions, audioTranscripts,
// reduce-motion, pause-animations, pause-auto-media, flashing,
// auth, form-labels, error-messages, password, confirm, timeLimits.
export const DOCUMENT_CATEGORIES = Object.freeze([
  'modes',
  'vision',
  'reading',
  'navigation',
  'focus',
  'tools',
]);

export const DOCUMENT_SETTINGS = Object.freeze([
  // Category 1: Accessibility modes (5)
  'dyslexiaFont', 'grayscale', 'colorVisionMode', 'cognitiveDisability', 'cognitiveReading',
  // Category 2: Vision (11)
  'light', 'dark', 'visuals', 'contrast', 'highlightLinks', 'highlightTitles',
  'highSaturation', 'lowSaturation', 'textColor', 'backgroundColor', 'titleColor',
  // Category 3: Reading (11)
  'fontScale', 'spacingPreset', 'magnifier', 'readingGuide', 'readingMask',
  'speech', 'align', 'simple', 'highlight', 'summary', 'progress',
  // Category 4: Navigation (11)
  'keyboard', 'skip', 'targets', 'switches', 'sticky', 'voice',
  'simplifiedNav', 'headings', 'darkCursor', 'lightCursor', 'linkNavigation',
  // Category 5: Focus (5)
  'focus', 'distraction', 'notifications', 'screen-reader', 'announcements',
  // Category 6: Tools (3)
  'preferences', 'profiles', 'alt-text',
]);

export const DOCUMENT_SETTING_SET = new Set(DOCUMENT_SETTINGS);
export const DOCUMENT_CATEGORY_SET = new Set(DOCUMENT_CATEGORIES);

const ASSIST_EXCLUDED_IN_DOCS = new Set([
  'motion', 'forms',
]);

export function normalizeContext(value) {
  return value === 'epub' || value === 'pdf' ? 'epub' : 'website';
}

export function detectContext() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'website';
  // 1. Explicit integration configuration
  const configured = window.AccessEaseConfig?.context;
  if (VALID_CONTEXTS.includes(configured)) return configured;
  // 2. Active reader instance contract
  try {
    const readerCtx = window.Pluga11yReader?.getContext?.();
    if (VALID_CONTEXTS.includes(readerCtx)) return readerCtx;
  } catch { /* ignore external reader errors */ }
  // 3. Document metadata / data attribute / MIME type
  const attr = document.documentElement?.dataset?.pluga11yContext;
  if (VALID_CONTEXTS.includes(attr)) return attr;
  const meta = document.querySelector?.('meta[name="pluga11y-content-type"]')?.getAttribute('content') || '';
  if (/application\/epub\+zip/i.test(meta) || document.contentType === 'application/epub+zip') return 'epub';
  // 4. Default website context
  return 'website';
}

export function isDocumentContext(context) {
  return context === 'pdf' || context === 'epub';
}

export function storageKeysFor(context) {
  const ctx = normalizeContext(context);
  if (ctx === 'website') {
    return {
      base: 'accessease.preferences.v1',
      team: 'accessease.team.preferences.v2',
      assistPrefix: 'accessease.team.assist.v2',
      assistSettings: 'accessease.team.assist.v2.settings',
      profiles: 'accessease.team.profiles.v2',
      progress: 'accessease.reading-progress.v1',
    };
  }
  return {
    base: `accessease.${ctx}.preferences.v1`,
    team: `accessease.${ctx}.team.preferences.v2`,
    assistPrefix: `accessease.${ctx}.team.assist.v2`,
    assistSettings: `accessease.${ctx}.team.assist.v2.settings`,
    profiles: `accessease.${ctx}.team.profiles.v2`,
    progress: `accessease.${ctx}.reading-progress.v1`,
  };
}

export function isSettingAllowed(settingId, context) {
  if (!isDocumentContext(context)) return true;
  return DOCUMENT_SETTING_SET.has(settingId);
}

export function isCategoryAllowed(categoryId, context) {
  if (!isDocumentContext(context)) return true;
  return DOCUMENT_CATEGORY_SET.has(categoryId);
}

export function sanitizeAssistPatchForContext(patch, context) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  if (!isDocumentContext(context)) return patch;
  const result = {};
  for (const [group, value] of Object.entries(patch)) {
    if (ASSIST_EXCLUDED_IN_DOCS.has(group)) continue;
    result[group] = value;
  }
  return result;
}

export function canAccessDocumentRoot(target) {
  if (!target || typeof document === 'undefined') return false;
  if (document.contentType === 'application/pdf') return false;
  if (target.matches?.('embed[type="application/pdf"],object[type="application/pdf"]')) return false;
  if (target.tagName === 'IFRAME') {
    try {
      return Boolean(target.contentDocument?.body);
    } catch {
      return false; // cross-origin frame cannot be manipulated
    }
  }
  return true;
}

export function segmentAndSummarize(paragraphs, summarizeFn, maxSegments = 6) {
  const clean = (Array.isArray(paragraphs) ? paragraphs : [])
    .map(item => String(item || '').replace(/\s+/g, ' ').trim())
    .filter(item => item.length >= 45);
  if (!clean.length) return [];
  if (clean.length <= 25) return summarizeFn(clean);
  // Long documents: segment evenly, summarize each chunk, then synthesize up to 5 points.
  const chunkSize = Math.ceil(clean.length / maxSegments);
  const candidates = [];
  for (let i = 0; i < clean.length; i += chunkSize) {
    const partial = summarizeFn(clean.slice(i, i + chunkSize));
    candidates.push(...partial);
  }
  return summarizeFn([...new Set(candidates)]);
}
