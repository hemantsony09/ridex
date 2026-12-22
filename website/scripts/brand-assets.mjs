// Regenerates the logo files, icons, share image and manifest: node scripts/brand-assets.mjs
// sharp comes with Astro.
import { writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { GREEN, GOLD, IVORY, ROAD_A, ROAD_B, symbol, lockup } from '../src/data/brand.mjs';

const out = (p) => new URL(`../public/${p}`, import.meta.url);
const svg = (w, h, box, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${box}" role="img" aria-label="RIDEX">${body}</svg>\n`;

const road = (d, c, w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}"/>`;
const icon = svg(512, 512, '0 0 512 512', `<rect width="512" height="512" fill="${GREEN}"/><g transform="translate(256 256) scale(3)">${road(ROAD_A, GOLD, 22)}${road(ROAD_B, GREEN, 32)}${road(ROAD_B, IVORY, 22)}</g>`);
const share = svg(1200, 630, '0 0 1200 630', `<rect width="1200" height="630" fill="${GREEN}"/><g transform="translate(200 191) scale(2)">${lockup(IVORY, 's')}</g>`);

for (const [name, c] of [['on-dark', IVORY], ['on-light', GREEN]]) {
  writeFileSync(out(`brand/ridex-logo-${name}.svg`), svg(400, 124, '0 0 400 124', lockup(c, 'l')));
  writeFileSync(out(`brand/ridex-symbol-${name}.svg`), svg(512, 512, '-62 -62 124 124', symbol(c, 'm')));
}
writeFileSync(out('favicon.svg'), icon);

const png = (source, size) => sharp(Buffer.from(source)).resize(size.w, size.h).png().toBuffer();
const square = (s) => png(icon, { w: s, h: s });
for (const s of [180, 192, 512]) writeFileSync(out(`icons/icon-${s}.png`), await square(s));
writeFileSync(out('apple-touch-icon.png'), await square(180));
writeFileSync(out('og-image.png'), await png(share, { w: 1200, h: 630 }));

// favicon.ico: an ICO container holding PNG images.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map(square));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
images.forEach((img, i) => {
  const at = 6 + 16 * i;
  head.writeUInt8(sizes[i], at);
  head.writeUInt8(sizes[i], at + 1);
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(img.length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += img.length;
});
writeFileSync(out('favicon.ico'), Buffer.concat([head, ...images]));

writeFileSync(out('manifest.json'), JSON.stringify({
  name: 'RIDEX', short_name: 'RIDEX', start_url: '/', display: 'browser',
  background_color: GREEN, theme_color: GREEN,
  icons: [192, 512].map((s) => ({ src: `/icons/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })),
}, null, 2) + '\n');
