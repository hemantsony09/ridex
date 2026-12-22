// Runs deploy/receive.sh against a temporary web root. Needs bash and GNU tar (Linux or Git Bash).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '..', 'deploy', 'receive.sh').replaceAll('\\', '/');

// A hand-written tar, so links and unsafe names can be made on any system.
function tarGz(entries) {
  const blocks = [];
  for (const { name, data = '', type = '0', link = '' } of entries) {
    const body = Buffer.from(data);
    const header = Buffer.alloc(512);
    const put = (text, at) => header.write(text, at);
    put(name, 0); put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
    put(`${body.length.toString(8).padStart(11, '0')}\0`, 124); put('00000000000\0', 136);
    put('        ', 148); put(type, 156); put(link, 157); put('ustar\u000000', 257);
    put(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const site = (text, ...extra) => tarGz([
  { name: 'index.html', data: text },
  { name: 'sitemap.xml', data: '<urlset/>' },
  { name: 'robots.txt', data: 'User-agent: *\nDisallow: /api/\n\nUser-agent: BadBot\nDisallow: /\n' },
  ...extra,
]);

function server(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'root'));
  // Git Bash copies instead of linking unless told otherwise.
  const env = { ...process.env, RIDEXWEB_ROOT: 'root', MSYS: 'winsymlinks:sys' };
  delete env.SSH_ORIGINAL_COMMAND;
  const sh = (args, options) => spawnSync('bash', args, { cwd: dir, env, encoding: 'utf8', ...options });
  return {
    dir,
    run: (command, input, more = {}) => sh([script, ...(command ? [command] : [])], { input, env: { ...env, ...more } }),
    live: () => sh(['-c', 'cat root/current/index.html']).stdout,
    releases: () => fs.readdirSync(path.join(dir, 'root', 'releases')).length,
  };
}

test('publishes, keeps five releases and rolls back', (t) => {
  const web = server(t);
  for (let i = 1; i <= 7; i++) {
    const result = web.run('publish', site(`v${i}`));
    assert.strictEqual(result.status, 0, result.stderr);
  }
  assert.strictEqual(web.live(), 'v7');
  assert.strictEqual(web.releases(), 5);

  assert.strictEqual(web.run('rollback').status, 0);
  assert.strictEqual(web.live(), 'v6');
  assert.strictEqual(web.releases(), 4);
});

test('the forced command allows nothing but publish and rollback', (t) => {
  const web = server(t);
  assert.match(web.run('', undefined, { SSH_ORIGINAL_COMMAND: 'rm -rf /' }).stderr, /only publish and rollback/);
  assert.match(web.run('publish', undefined, { SSH_ORIGINAL_COMMAND: 'bash' }).stderr, /only publish and rollback/);
  assert.match(web.run('').stderr, /only publish and rollback/);
});

const bad = {
  'a symlink': [site('x', { name: 'evil', type: '2', link: '/etc' }), /links and special files/],
  'a hard link': [site('x', { name: 'evil', type: '1', link: 'index.html' }), /links and special files/],
  'a .. path': [site('x', { name: 'a/../../evil', data: 'x' }), /absolute paths and \.\./],
  'an absolute path': [site('x', { name: '/tmp/evil', data: 'x' }), /absolute paths and \.\./],
  'no sitemap': [tarGz([{ name: 'index.html', data: 'x' }]), /sitemap\.xml is missing/],
  'a robots.txt hiding the site': [tarGz([{ name: 'index.html', data: 'x' }, { name: 'sitemap.xml', data: 'x' },
    { name: 'robots.txt', data: 'User-agent: Bingbot\r\nUser-agent: *\r\nDisallow: / # all\r\n' }]), /blocks the whole site/],
  'a robots.txt hiding the site as "* x"': [tarGz([{ name: 'index.html', data: 'x' }, { name: 'sitemap.xml', data: 'x' },
    { name: 'robots.txt', data: 'User-agent: * x\nDisallow: /\n' }]), /blocks the whole site/],
  'something that is not an archive': [Buffer.from('hello'), /not a valid/],
};

test('rejects unsafe or broken uploads and leaves the live site alone', (t) => {
  const web = server(t);
  assert.strictEqual(web.run('publish', site('good')).status, 0);
  for (const [name, [input, message]] of Object.entries(bad)) {
    const result = web.run('publish', input);
    assert.notStrictEqual(result.status, 0, name);
    assert.match(result.stderr, message, name);
  }
  assert.match(web.run('publish', site('big'), { RIDEXWEB_MAX: '100' }).stderr, /too large/);
  assert.match(web.run('publish', site('x'.repeat(100000)), { RIDEXWEB_MAX: '5000' }).stderr, /unpacked archive is too large/);
  assert.match(web.run('publish', site('x'), { RIDEXWEB_MAX_ENTRIES: '2' }).stderr, /too many entries/);
  assert.match(web.run('rollback').stderr, /no previous release/);
  assert.strictEqual(web.live(), 'good');
  assert.strictEqual(web.releases(), 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(web.dir, 'root')).filter((f) => f.startsWith('.incoming')), []);
});
