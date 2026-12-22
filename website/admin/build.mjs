// Builds the self-hosted editor into admin/dist: nothing is loaded from a CDN or Google at runtime.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = (p) => fileURLToPath(new URL(p, import.meta.url));
// The packages' "exports" hide package.json, so find their folders on the search path.
const pkg = (name) => require.resolve.paths(name).map((dir) => path.join(dir, name)).find((dir) => fs.existsSync(dir));
const version = (name) => JSON.parse(fs.readFileSync(path.join(pkg(name), 'package.json'))).version;

const out = root('dist');
const vendor = path.join(out, 'vendor');
const cms = pkg('@sveltia/cms');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(vendor, 'fonts'), { recursive: true });
for (const f of ['index.html', 'config.yml']) fs.copyFileSync(root(f), path.join(out, f));
fs.copyFileSync(path.join(cms, 'LICENSE.txt'), path.join(vendor, 'LICENSE.txt'));
fs.copyFileSync(path.join(cms, 'dist', 'sveltia-cms.js'), path.join(vendor, 'sveltia-cms.js'));
fs.cpSync(path.join(cms, 'dist', 'chunks'), path.join(vendor, 'chunks'), { recursive: true, filter: (f) => !f.endsWith('.map') });
fs.cpSync(path.join(cms, 'locales'), path.join(vendor, 'locales'), { recursive: true });

// Libraries the CMS would otherwise fetch from unpkg while editing (titles to web addresses, pasting,
// photo details). It asks for them as ./npm/<name>@<version from its package.json>/<file>.
const LIBRARIES = {
  '@sindresorhus/transliterate': ['index.js', 'replacements.js', 'locale-replacements.js'],
  turndown: ['lib/turndown.browser.es.js'],
  immutable: ['dist/immutable.es.js'],
  exifr: ['dist/lite.esm.mjs'],
};
const { dependencies } = JSON.parse(fs.readFileSync(path.join(cms, 'package.json')));
for (const [name, files] of Object.entries(LIBRARIES)) {
  const target = path.join(vendor, 'npm', `${name}@${dependencies[name].replace(/^\D/, '')}`);
  for (const f of files) fs.cpSync(path.join(pkg(name), f), path.join(target, f));
}

function font(_url, family, variable, wanted, file) {
  const name = `${variable ? '@fontsource-variable' : '@fontsource'}/${family}`;
  if (version(name) !== wanted) throw new Error(`The CMS wants ${name}@${wanted}: update package.json.`);
  const target = `${family}-${file}`;
  fs.copyFileSync(path.join(pkg(name), 'files', target), path.join(vendor, 'fonts', target));
  return `vendor/fonts/${target}`;
}

for (const f of fs.readdirSync(vendor, { recursive: true }).filter((name) => name.endsWith('.js'))) {
  const file = path.join(vendor, f);
  const code = fs.readFileSync(file, 'utf8')
    .replace(/https:\/\/cdn\.jsdelivr\.net\/fontsource\/fonts\/([a-z0-9-]+)(:vf)?@([\d.]+)\/([\w-]+\.woff2)/g, font)
    .replace(/https:\/\/unpkg\.com\/@sveltia\/cms@[\d.]+\/locales/g, 'vendor/locales')
    .replaceAll('`https://unpkg.com/${e}`', '`./npm/${e}`')
    // Optional extras (emoji picker, maps, PDF and HEIC tools, AI, translation) stay switched off.
    .replace(/https:\/\/(unpkg\.com|cdn\.jsdelivr\.net|[\w.-]*\.googleapis\.com|[\w.-]*\.gstatic\.com)/g, 'https://blocked.invalid')
    .replace(/\n\/\/# sourceMappingURL=.*$/gm, '');
  fs.writeFileSync(file, code);
}
console.log(`Editor built in ${out}`);
