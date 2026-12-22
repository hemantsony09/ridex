// Checks the build output (run `npm run build` first).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist');
const pages = fs.readdirSync(dist, { recursive: true }).filter((f) => f.endsWith('.html'));
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
// URL path -> file, as nginx try_files resolves it.
const file = (p) => path.join(dist, p === '/' ? 'index.html' : p);

test('no inline script or style (CSP default-src self) and nothing third-party is loaded', () => {
  for (const f of pages) {
    const html = read(f);
    assert.doesNotMatch(html, /<style[\s>]|\sstyle=|\son[a-z]+=/i, f);
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc=|application\/ld\+json/, f);
    assert.doesNotMatch(html, /<(script|img|iframe)\b[^>]*\ssrc="(https?:)?\/\//, f);
    assert.doesNotMatch(html, /<link\b[^>]*rel="(stylesheet|preload|modulepreload)"[^>]*href="(https?:)?\/\//, f);
  }
});

test('internal links, assets and sitemap entries resolve', () => {
  for (const f of pages) {
    for (const [, url] of read(f).matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
      const [target, hash] = url.split('#');
      assert.ok(fs.existsSync(file(target.split('?')[0])), `${f}: ${url}`);
      if (hash) assert.match(fs.readFileSync(file(target), 'utf8'), new RegExp(`id="${hash}"`), `${f}: ${url}`);
    }
  }
  const locs = [...read('sitemap.xml').matchAll(/<loc>https:\/\/goridex\.in(.*?)<\/loc>/g)].map((m) => m[1]);
  const indexable = pages.filter((f) => !/name="robots" content="noindex"/.test(read(f)))
    .map((f) => (f === 'index.html' ? '/' : '/' + f.replaceAll('\\', '/')));
  assert.deepStrictEqual(locs.sort(), indexable.sort());
});

test('every page has a unique title and description; JSON-LD parses', () => {
  const seen = new Set();
  for (const f of pages) {
    const html = read(f);
    for (const re of [/<title>(.*?)<\/title>/, /<meta name="description" content="(.*?)">/]) {
      const value = html.match(re)[1];
      assert.ok(!seen.has(value), `${f}: duplicate ${value}`);
      seen.add(value);
    }
    for (const [, json] of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) JSON.parse(json);
  }
});

test('manifest icons exist and inline SVG mask ids are unique per page', () => {
  for (const { src } of JSON.parse(read('manifest.json')).icons) assert.ok(fs.existsSync(file(src)), src);
  for (const f of pages) {
    const ids = [...read(f).matchAll(/<mask id="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(ids.length, f);
    assert.strictEqual(new Set(ids).size, ids.length, f);
  }
});
