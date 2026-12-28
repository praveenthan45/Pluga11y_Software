const SVG_NS = 'http://www.w3.org/2000/svg';
const IMAGE_OPT_OUT = '[data-uaw-ignore],[data-uaw-icon],[data-uaw-preserve-colors]';

// Machado et al. (2009) linear RGB matrices. Use these to estimate what
// distinctions are lost, then redistribute that difference to other channels.
// https://colorspace.r-forge.r-project.org/reference/cvd.html
const SIMULATION = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.011820, 0.042940, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.303900],
  ],
};

// Redistribute the error away from the affected channel. Blend the adjustment
// with the original to limit clipping in highly saturated illustrations.
// https://ixora.io/projects/colorblindness/color-blindness-simulation-research.html
const REDISTRIBUTE = {
  protanopia: [[0, 0, 0], [0.7, 1, 0], [0.7, 0, 1]],
  deuteranopia: [[1, 0.7, 0], [0, 0, 0], [0, 0.7, 1]],
  tritanopia: [[1, 0, 0.7], [0, 1, 0.7], [0, 0, 0]],
};
const STRENGTH = 0.65;
const identity = (row, col) => Number(row === col);

function correctionValues(mode) {
  // Combine I + strength × redistribution × (I − simulation) into one
  // matrix, so the browser only clamps the final pixels. Preserve alpha.
  const simulation = SIMULATION[mode];
  return REDISTRIBUTE[mode].flatMap((weights, row) => [
    ...simulation[row].map((_, col) => identity(row, col) + STRENGTH *
      weights.reduce((sum, weight, channel) => sum + weight * (identity(channel, col) - simulation[channel][col]), 0)),
    0, 0,
  ]).concat(0, 0, 0, 1, 0).map(value => Number(value.toFixed(6))).join(' ');
}

let nextFilterId = 0;

export function createImageColorVision(doc) {
  let definitions;
  const filters = new Map();
  function filterFor(mode) {
    if (mode === 'monochrome') return 'grayscale(1)';
    if (!Object.hasOwn(SIMULATION, mode)) return '';
    if (!filters.has(mode)) {
      if (!definitions) {
        definitions = doc.createElementNS(SVG_NS, 'svg');
        definitions.setAttribute('aria-hidden', 'true');
        definitions.setAttribute('focusable', 'false');
        definitions.setAttribute('data-uaw-ignore', '');
        definitions.setAttribute('width', '0');
        definitions.setAttribute('height', '0');
        definitions.style.position = 'absolute';
        doc.body.append(definitions);
      }
      const filter = doc.createElementNS(SVG_NS, 'filter');
      do { filter.id = `pluga11y-epub-color-${++nextFilterId}`; } while (doc.getElementById(filter.id));
      filter.setAttribute('color-interpolation-filters', 'linearRGB');
      const matrix = doc.createElementNS(SVG_NS, 'feColorMatrix');
      matrix.setAttribute('type', 'matrix');
      matrix.setAttribute('values', correctionValues(mode));
      filter.append(matrix);
      definitions.append(filter);
      filters.set(mode, `url("#${filter.id}")`);
    }
    return filters.get(mode);
  }

  return {
    apply(root, mode, override) {
      const filter = filterFor(mode);
      if (!filter) return;
      const images = root.querySelectorAll('img,svg');
      for (const image of images) {
        if (image.closest(IMAGE_OPT_OUT) || image.parentElement?.closest('svg')) continue;
        const previous = doc.defaultView.getComputedStyle(image).filter;
        override(image, 'filter', previous && previous !== 'none' ? `${previous} ${filter}` : filter);
      }
    },
    destroy() { definitions?.remove(); },
  };
}
