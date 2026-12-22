// Builds a copy of the website with hostile content, which must not get through.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const astro = path.join(root, 'node_modules', 'astro', 'bin', 'astro.mjs');

function build(t, files) {
  // Inside the project, so packages resolve. Caches are kept in the copy, away from the real ones.
  const dir = fs.mkdtempSync(path.join(root, '.build-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['src', 'public', 'astro.config.mjs', 'package.json']) {
    fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, 'test.config.mjs'),
    "import base from './astro.config.mjs';\nexport default { ...base, cacheDir: './.cache', vite: { ...base.vite, cacheDir: './.vite' } };\n");
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  const result = spawnSync(process.execPath, [astro, 'build', '--config', 'test.config.mjs'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  return { status: result.status, output: result.stdout + result.stderr, dir };
}

const post = (body, extra = '') => `---\ntitle: Hostile\ndescription: Hostile post\ntag: Test\ndate: 2026-01-01\n${extra}---\n\n${body}\n`;
// Leaves a file behind if the build ever imports and runs it.
const marker = "import fs from 'node:fs';\nfs.writeFileSync('ran.txt', 'x');\nexport default {};\n";

for (const [name, body] of [
  ['an image that names a script', '![x](./marker.js?x&y=.png)'],
  ['a reference image', '![x][r]\n\n[r]: ./marker.js?x&y=.png'],
  ['an image path climbing out of uploads', '![x](/uploads/../../marker.png)'],
]) {
  test(`the build fails on ${name}`, (t) => {
    const result = build(t, { 'src/content/blog/hostile.md': post(body), 'src/content/blog/marker.js': marker });
    assert.notStrictEqual(result.status, 0, result.output);
    assert.match(result.output, /A blog post uses the picture/);
    assert.ok(!fs.existsSync(path.join(result.dir, 'ran.txt')));
  });
}

test('the build fails on a post file name outside a-z, 0-9 and -', (t) => {
  const result = build(t, { 'src/content/blog/Bad_Name.md': post('x') });
  assert.notStrictEqual(result.status, 0, result.output);
  assert.match(result.output, /Rename the post/);
});

test('a slug in a post cannot move it away from /blog/ and its checks', async (t) => {
  const result = build(t, { 'src/content/blog/hostile.md': post('<script src="/ui.js"></script>', 'slug: ../elsewhere\n') });
  assert.strictEqual(result.status, 0, result.output);
  const { validate } = await import('../scripts/validate-dist.mjs');
  assert.match(validate(path.join(result.dir, 'dist')).join('\n'), /blog\/hostile\.html contains a <script>/);
});

test('the build fails on a robot name that crawlers read as *', (t) => {
  const result = build(t, { 'src/content/robots.json': '{ "rules": [{ "userAgent": "* x", "disallow": ["/"] }] }' });
  assert.notStrictEqual(result.status, 0, result.output);
  assert.match(result.output, /robot name/);
});
