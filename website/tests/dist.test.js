// Checks the built site. Without DIST it checks the build output (run `npm run build` first),
// whose pages are Go templates. CI sets DIST to the pages the backend renders (cms render).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dist = path.resolve(process.env.DIST ?? path.join(__dirname, '..', 'dist'));
const rendered = { skip: !process.env.DIST && 'needs pages rendered by the backend (CI sets DIST)' };
const pages = fs.readdirSync(dist, { recursive: true }).filter((f) => f.endsWith('.html'));
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
// URL path -> file, as nginx try_files resolves it: $uri, $uri.html, $uri/index.html.
const file = (p) => [p, `${p}.html`, `${p}/index.html`].map((f) => path.join(dist, f))
  .find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? path.join(dist, p);

test('no inline script or style (CSP default-src self) and nothing third-party is loaded', () => {
  for (const f of pages) {
    const html = read(f);
    assert.doesNotMatch(html, /<style[\s>]|\sstyle=|\son[a-z]+=/i, f);
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc=|application\/ld\+json/, f);
    assert.doesNotMatch(html, /<(script|img|iframe)\b[^>]*\ssrc="(https?:)?\/\//, f);
    assert.doesNotMatch(html, /<link\b[^>]*rel="(stylesheet|preload|modulepreload)"[^>]*href="(https?:)?\/\//, f);
  }
});

test('internal links, assets and sitemap entries resolve', rendered, () => {
  for (const f of pages) {
    for (const [, url] of read(f).matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
      const [target, hash] = url.split('#');
      assert.doesNotMatch(target, /\.html|.\/$/, `${f}: ${url} is not the clean address`);
      assert.ok(fs.existsSync(file(target.split('?')[0])), `${f}: ${url}`);
      if (hash) assert.match(fs.readFileSync(file(target), 'utf8'), new RegExp(`id="${hash}"`), `${f}: ${url}`);
    }
  }
  const locs = [...read('sitemap.xml').matchAll(/<loc>https:\/\/goridex\.in(.*?)<\/loc>/g)].map((m) => m[1]);
  const indexable = pages.filter((f) => !/name="robots" content="noindex"/.test(read(f)))
    .map((f) => (f === 'index.html' ? '/' : '/' + f.replaceAll('\\', '/').replace(/\.html$/, '')));
  assert.deepStrictEqual(locs.sort(), indexable.sort());
  for (const f of pages) {
    for (const [, url] of read(f).matchAll(/"(https:\/\/goridex\.in\/[^"]*)"/g)) assert.doesNotMatch(url, /\.html/, f);
  }
});

test('every page has a unique title and description; JSON-LD parses', rendered, () => {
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

test('manifest icons exist and inline SVG mask ids are unique per page', rendered, () => {
  for (const { src } of JSON.parse(read('manifest.json')).icons) assert.ok(fs.existsSync(file(src)), src);
  for (const f of pages) {
    const ids = [...read(f).matchAll(/<mask id="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(ids.length, f);
    assert.strictEqual(new Set(ids).size, ids.length, f);
  }
});

test('drafts stay unpublished, posts have lastmod and robots.txt keeps the API blocked', rendered, () => {
  // The posts that were rendered: the backend's fixtures in CI.
  const source = path.resolve(process.env.BLOG_DIR ?? path.join(__dirname, '..', '..', 'backend', 'internal', 'cms', 'fixtures'));
  for (const name of fs.readdirSync(source)) {
    const draft = /^draft:\s*true\s*$/m.test(fs.readFileSync(path.join(source, name), 'utf8').split('---')[1]);
    const slug = name.replace(/\.md$/, '');
    if (draft) assert.doesNotMatch(read('sitemap.xml') + read('index.html') + read('blog.html'), new RegExp(`/blog/${slug}["<]`));
    assert.strictEqual(fs.existsSync(file(`/blog/${slug}`)), !draft, slug);
  }
  for (const [entry] of read('sitemap.xml').matchAll(/<url><loc>[^<]*\/blog\/.*?<\/url>/g)) assert.match(entry, /<lastmod>\d{4}-\d\d-\d\d<\/lastmod>/);
  assert.match(read('robots.txt'), /^User-agent: \*\n(.*\n)*?Disallow: \/api\/\n[\s\S]*Sitemap: https:\/\/goridex\.in\/sitemap\.xml$/m);
});

test('the build has a template for every page in cms/pages.json', { skip: !!process.env.DIST && 'build output only' }, () => {
  const { pages: fixed, post, notFound } = JSON.parse(read('cms/pages.json'));
  for (const name of [post, notFound, ...Object.values(fixed).map((p) => p.template)]) assert.ok(fs.existsSync(path.join(dist, 'cms', name)), name);
  for (const { template } of Object.values(fixed)) assert.match(read(`cms/${template}`), /<title>\{\{\.Title\}\}<\/title>/, template);
  assert.doesNotMatch(read('404.html'), /\{\{/);
});
