// Checks the built editor (run `npm run build` first).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'admin', 'dist');
const files = fs.readdirSync(dist, { recursive: true }).filter((f) => fs.statSync(path.join(dist, f)).isFile());
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');

test('the editor loads nothing from unpkg, jsDelivr or Google', () => {
  for (const f of files.filter((name) => !name.endsWith('.woff2'))) {
    assert.doesNotMatch(read(f), /\/\/(unpkg\.com|cdn\.jsdelivr\.net|[\w.-]*\.(googleapis|gstatic)\.com)/, f);
  }
});

test('the page has only its local script and every font it asks for is there', () => {
  const html = read('index.html');
  assert.deepStrictEqual(html.match(/<script\b[^>]*>[^<]*<\/script>/g), ['<script src="vendor/sveltia-cms.js"></script>']);
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=|https?:\/\//i);
  const fonts = [...read('vendor/sveltia-cms.js').matchAll(/url\((vendor\/fonts\/[^)]+)\)/g)];
  assert.ok(fonts.length >= 4);
  for (const [, font] of fonts) assert.ok(fs.existsSync(path.join(dist, font)), font);
});
