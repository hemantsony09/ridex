// One bad case per rule of scripts/validate-dist.mjs, on a tiny fake build.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const page = (title, { head = '', body = '' } = {}) => `<!doctype html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
const ld = (node) => `<script type="application/ld+json">${JSON.stringify({ '@graph': [node] })}</script>`;

async function run(changes = {}) {
  const { validate } = await import('../scripts/validate-dist.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-'));
  const files = {
    'robots.txt': 'User-agent: *\nDisallow: /api/\n',
    'sitemap.xml': '<urlset><url><loc>https://goridex.in/features.html</loc></url></urlset>',
    'index.html': page('Home', { head: ld({ '@type': 'Organization' }) }),
    'features.html': page('Features'),
    'blog.html': page('Journal'),
    'contact.html': page('Contact'),
    'blog/a.html': page('A', { body: '<a href="/x">x</a><a href="mailto:a@b.in">m</a><img src="/uploads/ok.png">' }),
    'uploads/ok.png': png,
    ...changes,
  };
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  try {
    return validate(dir).join('\n');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}
const post = (body) => ({ 'blog/a.html': page('A', { body }) });

test('a good build passes', async () => {
  assert.strictEqual(await run(), '');
  assert.strictEqual(await run({ 'uploads/.gitkeep': '', 'contact.html': page('Contact', { body: '<main><form id="lead-form"></form><script type="module" src="/_astro/a.js"></script></main>' }) }), '');
});

const bad = {
  'a sitemap URL blocked for every bot': [{ 'robots.txt': 'User-agent: *\nDisallow: /feat\n' }, /blocks \/features\.html for \*, Googlebot, Bingbot/],
  'a sitemap URL blocked for one bot': [{ 'robots.txt': 'User-agent: *\nDisallow:\n\nUser-agent: Bingbot\nDisallow: /*.html$\n' }, /for Bingbot,/],
  'noindex on a main page': [{ 'contact.html': page('Contact', { head: '<meta name="robots" content="noindex">' }) }, /Contact page is set to "noindex"/],
  'a duplicate title': [{ 'blog.html': page('Features') }, /same title/],
  'schema that is not JSON': [{ 'blog.html': page('Journal', { head: '<script type="application/ld+json">{oops</script>' }) }, /not valid JSON/],
  'a schema type outside the allow list': [{ 'blog.html': page('Journal', { head: ld({ '@type': 'Article', review: { '@type': 'Review' } }) }) }, /"Review", which is not allowed/],
  'a script in a post': [post('<script src="/ui.js"></script>'), /<script> tag/],
  'an event handler in a post': [post('<p onclick="x()">x</p>'), /event handler/],
  'an iframe in a post': [post('<iframe></iframe>'), /<iframe> tag/],
  'inline style in a post': [post('<p style="color:red">x</p>'), /inline styling/],
  'a javascript link in a post': [post('<a href="java&#9;script:alert(1)">x</a>'), /Only web, email/],
  'a wrong image type': [{ 'uploads/a.gif': 'GIF89a' }, /a\.gif is not a JPG/],
  'a renamed image': [{ 'uploads/ok.png': 'GIF89a' }, /does not contain the image type/],
  'an image over 5 MB': [{ 'uploads/big.png': Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]) }, /larger than 5 MB/],
  'a dotfile in uploads': [{ 'uploads/.x.svg': '<svg/>' }, /\.x\.svg is not a JPG/],
  'a non-image in a dot folder of uploads': [{ 'uploads/.d/a.js': 'x' }, /a\.js is not a JPG/],
  'a robot name that crawlers read as *': [{ 'robots.txt': 'User-agent: * x\nDisallow: /\n' }, /robot name "\* x"/],
  'a script in <main> outside the journal': [{ 'features.html': page('Features', { body: '<main><script src="/ui.js"></script></main>' }) }, /features\.html contains a <script>/],
  'a missing image': [post('<img src="/uploads/no.png">'), /does not exist/],
};
for (const [name, [changes, message]] of Object.entries(bad)) {
  test(`fails on ${name}`, async () => assert.match(await run(changes), message));
}
