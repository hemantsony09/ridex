// Brand geometry from the owner's RIDEX kit. Never stretch or recolour beyond these functions.
export const GREEN = '#0F2E27';
export const GOLD = '#C9A96A';
export const IVORY = '#F3EEE2';
export const ROAD_A = 'M42 -52C42 -10 -42 10 -42 52';
export const ROAD_B = 'M-42 -52C-42 -10 42 10 42 52';
export const WORD = 'M2 40V2H18A10 10 0 0 1 18 22H2M16 22L30 40M52 0V40M74 2H86A18 18 0 0 1 86 38H74ZM126 2H150M126 20H146M126 38H150M170 0Q196 20 170 40M198 0Q172 20 198 40';

// Mask ids must be unique per instance on a page.
let n = 0;
export const uid = () => `rx${++n}`;

const BOX = 'maskUnits="userSpaceOnUse" x="-70" y="-70" width="140" height="140"';
const WHITE = '<rect x="-70" y="-70" width="140" height="140" fill="#fff"/>';
const dash = (d) => `<path d="${d}" fill="none" stroke="#000" stroke-width="2.5" stroke-dasharray="8 6"/>`;

// c: colour of road B (ivory on dark, green on light; CSS variables are fine inline in HTML).
export function symbol(c, id = uid()) {
  return `<mask id="${id}a" ${BOX}>${WHITE}<path d="${ROAD_B}" fill="none" stroke="#000" stroke-width="32"/>${dash(ROAD_A)}</mask>`
    + `<mask id="${id}b" ${BOX}>${WHITE}${dash(ROAD_B)}</mask>`
    + `<path mask="url(#${id}a)" d="${ROAD_A}" fill="none" stroke="${GOLD}" stroke-width="22"/>`
    + `<path mask="url(#${id}b)" d="${ROAD_B}" fill="none" stroke="${c}" stroke-width="22"/>`;
}

export const lockup = (c, id) => `<g transform="translate(63 62)">${symbol(c, id)}</g>`
  + `<path transform="translate(140 38) scale(1.2)" fill="none" stroke="${c}" stroke-width="4" d="${WORD}"/>`;
