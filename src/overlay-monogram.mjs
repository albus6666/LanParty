// A small geometric alphabet drawn for the overlay. Shared shapes keep Cyrillic
// and Latin nicknames consistent without downloading a font at runtime.
const latin = {
  A: 'M1 15 5 1h2l4 14M3 10h6', B: 'M1 15V1h6l3 3-3 4H1m6 0 4 3-3 4H1',
  C: 'M11 2 8 1H4L1 4v8l3 3h4l3-1', D: 'M1 1h6l4 4v6l-4 4H1Z',
  E: 'M11 1H1v14h10M1 8h8', F: 'M11 1H1v14M1 8h8',
  G: 'M11 3 8 1H4L1 4v8l3 3h7V8H6', H: 'M1 1v14M11 1v14M1 8h10',
  I: 'M2 1h8M6 1v14M2 15h8', J: 'M3 1h8v11l-3 3H4l-3-3',
  K: 'M1 1v14M11 1 4 8l7 7M1 8h3', L: 'M1 1v14h10',
  M: 'M1 15V1l5 7 5-7v14', N: 'M1 15V1l10 14V1',
  O: 'M4 1h4l3 3v8l-3 3H4l-3-3V4Z', P: 'M1 15V1h7l3 3v2L8 9H1',
  Q: 'M4 1h4l3 3v7l-4 4H4l-3-3V4ZM7 11l5 5', R: 'M1 15V1h7l3 3v2L8 9H1m6 0 4 6',
  S: 'M11 2 8 1H4L1 4v2l3 2h4l3 2v2l-3 3H4l-3-1', T: 'M1 1h10M6 1v14',
  U: 'M1 1v11l3 3h4l3-3V1', V: 'M1 1l5 14L11 1',
  W: 'M1 1v14l5-7 5 7V1', X: 'M1 1l10 14M11 1 1 15',
  Y: 'M1 1l5 7 5-7M6 8v7', Z: 'M1 1h10L1 15h10',
  0: 'M4 1h4l3 3v8l-3 3H4l-3-3V4ZM3 12l6-8', 1: 'M2 5 6 1v14M2 15h9',
  2: 'M1 4l3-3h4l3 3v2L1 15h10', 3: 'M1 1h7l3 3-4 4 4 4-3 3H1M4 8h3',
  4: 'M8 15V1L1 10h10', 5: 'M11 1H1v7h7l3 3v1l-3 3H1',
  6: 'M10 1H4L1 4v8l3 3h4l3-3v-2L8 7H1', 7: 'M1 1h10L4 15',
  8: 'M4 1h4l3 3-3 4 3 4-3 3H4l-3-3 3-4-3-4ZM4 8h4',
  9: 'M11 9H4L1 6V4l3-3h4l3 3v8l-3 3H2'
};
const glyphs = { ...latin, ...Object.fromEntries(Object.entries({
  А:'A', В:'B', Е:'E', К:'K', М:'M', Н:'H', О:'O', Р:'P', С:'C', Т:'T', Х:'X'
}).map(([letter, equivalent]) => [letter, latin[equivalent]])),
  Б:'M11 1H1v14h7l3-3v-2L8 7H1', Г:'M1 15V1h10', Д:'M0 15h12M2 15 4 1h5v14M0 15v2m12-2v2',
  Ё:latin.E+'M3 -2h.1M9 -2h.1', Ж:'M6 1v14M0 1l5 7-5 7M12 1 7 8l5 7M5 8h2',
  З:latin[3], И:'M1 1v14L11 1v14', Й:'M1 1v14L11 1v14M4 -2h4',
  Л:'M1 15 4 1h7v14', П:'M1 15V1h10v14', У:'M1 1l5 8m5-8L4 15H1',
  Ф:'M6 0v16M3 3h6l3 3v4l-3 3H3l-3-3V6Z', Ц:'M1 1v14h9V1m0 14h2v2',
  Ч:'M1 1v6l3 2h7M11 1v14', Ш:'M1 1v14h10V1M6 1v14',
  Щ:'M0 1v14h10V1M5 1v14m5 0h2v2', Ъ:'M0 1h4v14h4l3-3v-2L8 7H4',
  Ы:'M0 1v14h4l3-3v-2L4 7H0M11 1v14', Ь:'M1 1v14h7l3-3v-2L8 7H1',
  Э:'M1 2l3-1h4l3 3v8l-3 3H4l-3-1M4 8h7',
  Ю:'M0 1v14M0 8h4M7 1h2l3 3v8l-3 3H7l-3-3V4Z',
  Я:'M11 15V1H4L1 4v2l3 3h7M5 9l-4 6'
};
const ns = 'http://www.w3.org/2000/svg';
let monogramId = 0;
export function drawMonogram(name) {
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '-3 -4 18 24');
  svg.setAttribute('aria-hidden', 'true');
  const letters = [...name.trim().toUpperCase()].slice(0, 1);
  // Stable bright hues on the dark badge distinguish letters without reducing
  // contrast or changing color when people speak or reorder in the list.
  const hue = ((letters[0]?.codePointAt(0) || 0) * 137.508) % 360;
  svg.style.color = `hsl(${hue} 95% 76%)`;
  const cutId = `monogram-cut-${++monogramId}`;
  const defs = document.createElementNS(ns, 'defs');
  const clip = document.createElementNS(ns, 'clipPath'); clip.id = cutId;
  for (const [y, height] of [[-5, 12], [8.2, 15]]) {
    const rect = document.createElementNS(ns, 'rect');
    for (const [key, value] of Object.entries({ x: -5, y, width: 25, height })) rect.setAttribute(key, value);
    clip.append(rect);
  }
  defs.append(clip); svg.append(defs);
  for (const letter of letters) {
    if (glyphs[letter]) {
      const path = document.createElementNS(ns, 'path');
      path.classList.add('monogram-letter');
      path.setAttribute('d', glyphs[letter]);
      path.setAttribute('transform', 'skewX(-8)');
      path.setAttribute('clip-path', `url(#${cutId})`);
      svg.append(path);
    } else {
      // Keep emoji and other alphabets usable instead of showing missing boxes.
      const text = document.createElementNS(ns, 'text');
      text.setAttribute('x', '6'); text.setAttribute('y', '14'); text.setAttribute('text-anchor', 'middle');
      text.textContent = letter; svg.append(text);
    }
  }
  return svg;
}
