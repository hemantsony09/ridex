// Moves the page templates from dist/ to dist/cms/, so the web server never serves them as
// files. dist/cms/ is what the backend reads (SITE_DIR); the rest of dist/ is the web root.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const cms = path.join(dist, 'cms');
const { pages, post, notFound } = JSON.parse(fs.readFileSync(path.join(cms, 'pages.json'), 'utf8'));

for (const template of [post, ...Object.values(pages).map((p) => p.template)]) {
  fs.mkdirSync(path.dirname(path.join(cms, template)), { recursive: true });
  fs.renameSync(path.join(dist, template), path.join(cms, template));
}
// The 404 is static: the web root and the backend both serve it.
fs.copyFileSync(path.join(dist, notFound), path.join(cms, notFound));
for (const folder of ['blog', 'features']) fs.rmdirSync(path.join(dist, folder));
