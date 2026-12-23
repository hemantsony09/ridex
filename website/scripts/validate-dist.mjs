// Checks the built site before it can be deployed. Messages are written for the person editing content.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'parse5';

const ORIGIN = 'https://goridex.in/';
const MAX_IMAGE = 5 * 1024 * 1024;
const BOTS = ['*', 'Googlebot', 'Bingbot'];
const MUST_INDEX = { 'index.html': 'Home', 'features.html': 'Features', 'blog.html': 'Journal', 'contact.html': 'Contact' };
const TYPES = new Set(['Organization', 'MobileApplication', 'SoftwareApplication', 'BreadcrumbList', 'ListItem', 'ItemList',
  'Article', 'BlogPosting', 'NewsArticle', 'Blog', 'WebSite', 'WebPage', 'AboutPage', 'ContactPage', 'CollectionPage',
  'FAQPage', 'Question', 'Answer', 'HowTo', 'HowToSection', 'HowToStep', 'HowToSupply', 'HowToTool',
  'ImageObject', 'VideoObject', 'Person', 'Event', 'Place', 'PostalAddress', 'ContactPoint', 'Offer']);

function elements(node, inBody = false, inMain = false, out = []) {
  for (const child of (node.content ?? node).childNodes ?? []) {
    if (!child.tagName) continue;
    const body = inBody || child.tagName === 'body';
    const main = inMain || child.tagName === 'main';
    const attrs = Object.fromEntries(child.attrs.map((a) => [a.name, a.value]));
    out.push({ tag: child.tagName, attrs, inBody: body, inMain: main, text: (child.childNodes ?? []).map((c) => c.value ?? '').join('') });
    elements(child, body, main, out);
  }
  return out;
}

// RFC 9309: the bot's own groups, else "*"; the longest matching rule wins and Allow wins a tie.
export function isBlocked(robots, bot, urlPath) {
  const groups = [];
  let open = false;
  for (const line of robots.split('\n')) {
    const [, key, value] = line.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i) ?? [];
    const field = key?.toLowerCase();
    if (field === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1).agents.push(value.toLowerCase());
      open = true;
    } else if (field === 'allow' || field === 'disallow') {
      open = false;
      if (value) groups.at(-1)?.rules.push({ allow: field === 'allow', value });
    }
  }
  const own = groups.filter((g) => g.agents.includes(bot.toLowerCase()));
  const rules = (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  const matches = rules.filter(({ value }) => {
    const pattern = value.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    return new RegExp(`^${pattern}`).test(urlPath);
  });
  matches.sort((a, b) => b.value.length - a.value.length || b.allow - a.allow);
  return matches.length > 0 && !matches[0].allow;
}

function typeProblems(value, problems = []) {
  if (value && typeof value === 'object') {
    for (const type of [value['@type'] ?? []].flat()) {
      if (!TYPES.has(type)) problems.push(`uses the schema type "${type}", which is not allowed. Allowed types: ${[...TYPES].join(', ')}.`);
    }
    Object.values(value).forEach((v) => typeProblems(v, problems));
  }
  return problems;
}

function checkJsonLd(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return [`has a Schema field that is not valid JSON (${err.message}).`];
  }
  const nodes = data?.['@graph'];
  if (!Array.isArray(nodes) || !nodes.every((n) => n && typeof n === 'object' && n['@type'])) {
    return ['has a Schema field where an entry is not a JSON object with an "@type".'];
  }
  return typeProblems(data);
}

// The layout puts scripts only in <head>, so anything active in <main> (on blog pages, anywhere in
// <body>) came from content.
function checkContent({ tag, attrs, inBody }) {
  const problems = [];
  if (inBody && ['script', 'iframe', 'frame', 'object', 'embed', 'form', 'meta', 'base', 'link'].includes(tag)) problems.push(`contains a <${tag}> tag. Remove it.`);
  if (tag === 'style' || 'style' in attrs) problems.push('contains inline styling (a <style> tag or style="..."). Remove it.');
  const handler = Object.keys(attrs).find((n) => n.startsWith('on'));
  if (handler) problems.push(`contains an event handler (${handler}="..."). Remove it.`);
  for (const name of ['href', 'src', 'action', 'formaction']) {
    if (!(name in attrs)) continue;
    let protocol;
    try {
      protocol = new URL(attrs[name], ORIGIN).protocol;
    } catch {
      protocol = 'invalid';
    }
    if (!['http:', 'https:', 'mailto:'].includes(protocol)) problems.push(`links to "${attrs[name]}". Only web, email (mailto:) and relative links are allowed.`);
  }
  return problems;
}

const MAGIC = { '.jpg': 'ffd8ff', '.jpeg': 'ffd8ff', '.png': '89504e470d0a1a0a', '.webp': '52494646' };
function imageProblem(file) {
  const ext = path.extname(file).toLowerCase();
  if (!MAGIC[ext]) return 'is not a JPG, PNG or WebP image.';
  if (fs.statSync(file).size > MAX_IMAGE) return 'is larger than 5 MB. Upload a smaller version.';
  const head = fs.readFileSync(file).subarray(0, 12);
  if (!head.toString('hex').startsWith(MAGIC[ext]) || (ext === '.webp' && head.toString('latin1', 8) !== 'WEBP')) {
    return 'does not contain the image type its file name says. Export it again as JPG, PNG or WebP.';
  }
  return null;
}

export function validate(dist) {
  const errors = new Set();
  const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
  const files = fs.readdirSync(dist, { recursive: true }).map((f) => f.replaceAll('\\', '/'));
  // Everything under uploads/ is published, dotfiles included, so it must all be pictures.
  const images = new Map(files.filter((f) => f.startsWith('uploads/') && f !== 'uploads/.gitkeep' && !fs.statSync(path.join(dist, f)).isDirectory())
    .map((f) => [f, `Uploaded file /${f}`]));
  const titles = new Map();

  const robots = read('robots.txt');
  // Crawlers read "* anything" as "*", which would slip past the checks below.
  for (const [, agent] of robots.matchAll(/^[ \t]*user-agent[ \t]*:([^#\r\n]*)/gim)) {
    if (!/^(\*|[A-Za-z_-]+)$/.test(agent.trim())) errors.add(`robots.txt has the robot name "${agent.trim()}". Use * or a name made of letters, - and _.`);
  }
  for (const [, loc] of read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)) {
    const { pathname } = new URL(loc);
    const blocked = BOTS.filter((bot) => isBlocked(robots, bot, pathname));
    if (blocked.length) errors.add(`robots.txt blocks ${pathname} for ${blocked.join(', ')}, but that page is in the sitemap. Change the robots rules.`);
  }

  for (const [f, name] of Object.entries(MUST_INDEX)) {
    if (!files.includes(f)) errors.add(`The ${name} page is missing from the build.`);
  }

  for (const f of files.filter((name) => name.endsWith('.html'))) {
    const all = elements(parse(read(f)));
    const page = `Page /${f}`;
    const title = all.find((el) => el.tag === 'title' && !el.inBody)?.text.trim();
    if (!title) errors.add(`${page} has no title.`);
    else if (titles.has(title)) errors.add(`${page} has the same title as /${titles.get(title)}: "${title}". Give each page its own title.`);
    else titles.set(title, f);

    if (MUST_INDEX[f] && all.some((el) => el.tag === 'meta' && el.attrs.name === 'robots' && /noindex|none/i.test(el.attrs.content))) {
      errors.add(`The ${MUST_INDEX[f]} page is set to "noindex", which would remove it from search results. Turn noindex off.`);
    }
    for (const el of all) {
      if (el.tag === 'script' && el.attrs.type === 'application/ld+json') checkJsonLd(el.text).forEach((p) => errors.add(`${page} ${p}`));
      // The site's own exceptions in <main>: the lead form, and scripts Astro bundled from a page.
      const own = !f.startsWith('blog/') && ((f === 'contact.html' && el.tag === 'form' && el.attrs.id === 'lead-form' && !('action' in el.attrs))
        || (el.tag === 'script' && el.attrs.type === 'module' && el.attrs.src?.startsWith('/_astro/')));
      if ((f.startsWith('blog/') || el.inMain) && !own) checkContent(el).forEach((p) => errors.add(`${page} ${p}`));
      const src = (el.tag === 'img' && el.attrs.src) || (el.tag === 'meta' && el.attrs.property === 'og:image' && el.attrs.content);
      if (!src) continue;
      const url = new URL(src, ORIGIN + f);
      const target = decodeURIComponent(url.pathname.slice(1));
      if (url.origin + '/' !== ORIGIN) errors.add(`${page} uses the image "${src}" from another website. Upload it to this site instead.`);
      else if (!files.includes(target)) errors.add(`${page} uses the image "${src}", which does not exist.`);
      else if (!images.has(target)) images.set(target, `${page}: image /${target}`);
    }
  }
  for (const [file, label] of images) {
    const problem = imageProblem(path.join(dist, file));
    if (problem) errors.add(`${label} ${problem}`);
  }
  return [...errors];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Takes the rendered site (cms render <dir>): `npm run validate -- <dir>`.
  const errors = validate(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)));
  if (errors.length) {
    const report = `The website was not published. Please fix:\n\n${errors.map((e) => `- ${e}`).join('\n')}\n`;
    console.error(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
    process.exit(1);
  }
  console.log('Website checks passed.');
}
