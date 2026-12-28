const MEDIUM = '(?:(?:an?|the|this)\\s+)?(?:illustration|image|picture|photo(?:graph)?|drawing|painting|artwork|engraving|print)';
const TITLE_OPENING = new RegExp(`^${MEDIUM}\\s*[:,–—-]?\\s*(?:(?:is|was)\\s+)?(?:titled|entitled|called|named|captioned)\\b\\s*[:–—-]?\\s*`, 'i');
const QUOTED_TITLE = /^(?:"[^"]+"|“[^”]+”|'(?:[^']|'(?=\p{L}))+'|‘(?:[^’]|’(?=\p{L}))+’|`[^`]+`)/u;
const SCENE_INTRO = /^(?:(?:which\s+)?(?:shows?|showing|depicts?|depicting|features?|featuring|portrays?|portraying|illustrates?|illustrating|presents?|presenting|of|with)\b\s*)/i;
const UNQUOTED_SCENE = /\s+(?:(?:which\s+)?(?:shows?|showing|depicts?|depicting|features?|featuring|portrays?|portraying|illustrates?|illustrating|presents?|presenting))\s+/i;
const MEDIA_OPENING = new RegExp(`^${MEDIUM}\\s+`, 'i');

// Remove a caption's title framing without removing real text described in the scene.
// An isolated title cannot substitute for a description of the visible content.
export function directEpubDescription(value) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:alt text|image description|description|ai)\s*:\s*)+/i, '');
  // Some providers wrap the entire caption in quotes.
  if (/^["`]/.test(text) && text.endsWith(text[0])) text = text.slice(1, -1).trim();
  const titleOpening = TITLE_OPENING.exec(text);
  if (titleOpening) {
    const remainder = text.slice(titleOpening[0].length);
    const quoted = QUOTED_TITLE.exec(remainder);
    if (quoted) {
      text = remainder.slice(quoted[0].length).replace(/^[\s.,;:–—-]+/, '').replace(SCENE_INTRO, '');
    } else {
      const scene = UNQUOTED_SCENE.exec(remainder);
      if (!scene) return '';
      text = remainder.slice(scene.index + scene[0].length);
    }
  } else {
    const medium = MEDIA_OPENING.exec(text);
    if (medium) {
      const scene = text.slice(medium[0].length);
      if (SCENE_INTRO.test(scene)) text = scene.replace(SCENE_INTRO, '');
    }
  }
  text = text.trim();
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}
