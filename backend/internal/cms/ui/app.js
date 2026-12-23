'use strict';

const $ = (id) => document.getElementById(id);
const postForm = $('post-form');
const pageForm = $('page-form');
let post = {};
let pages = [];
let robotsVersion = 0;
let dirty = false;

const say = (text) => { $('message').textContent = text; };

async function api(url, body, method = 'GET') {
  const options = { method };
  if (body instanceof FormData) Object.assign(options, { method: 'POST', body });
  else if (body) Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const res = await fetch(url, options);
  if (res.status === 401) throw new Error('Your session ended. Sign in in a new tab, then try again here.');
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(data.detail);
  return data;
}

// Every action reports its error in the status line.
const run = (action) => async (event) => {
  event?.preventDefault();
  say('');
  try {
    await action(event);
  } catch (err) {
    say(err.message);
  }
};

const leave = () => !dirty || confirm('Discard unsaved changes?');

function show(id) {
  for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== id;
}

function fill(form, values) {
  for (const el of form.elements) {
    if (!(el.name in values)) continue;
    if (el.type === 'checkbox') el.checked = values[el.name];
    else el.value = values[el.name];
  }
}

function read(form) {
  const out = {};
  for (const el of form.elements) {
    if (el.name) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  }
  return out;
}

// ---- posts ----

async function listPosts() {
  const posts = await api('/api/posts');
  $('post-list').replaceChildren(...posts.map((p) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = p.title;
    button.addEventListener('click', run(async () => openPost(await api(`/api/posts/${p.id}`))));
    li.append(button, ` ${p.published_on} (${p.status})`);
    return li;
  }));
  show('posts');
}

async function openPost(p) {
  post = p;
  postForm.reset();
  fill(postForm, { ...p, position: p.position || '' });
  postForm.elements.slug.readOnly = p.locked;
  $('preview').replaceChildren();
  dirty = false;
  $('delete-post').hidden = !p.id;
  show('editor');
  await listImages();
}

async function listImages() {
  const urls = await api('/api/images');
  $('images').replaceChildren(...urls.map((url) => new Option(url)));
}

const slugify = (text) => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100);

// The web address follows the title until it is edited or the post exists.
postForm.elements.title.addEventListener('input', () => {
  const { slug, title } = postForm.elements;
  if (!post.id && !slug.dataset.edited) slug.value = slugify(title.value);
});
postForm.elements.slug.addEventListener('input', (e) => { e.target.dataset.edited = '1'; });

$('new-post').addEventListener('click', run(async () => {
  delete postForm.elements.slug.dataset.edited;
  await openPost({ status: 'draft', published_on: new Date().toLocaleDateString('en-CA'), version: 0, locked: false });
}));

postForm.addEventListener('submit', run(async () => {
  const body = read(postForm);
  body.id = post.id || 0;
  body.version = post.version;
  body.position = Number(body.position) || 0;
  post = await api('/api/posts', body);
  fill(postForm, { ...post, position: post.position || '' });
  postForm.elements.slug.readOnly = post.locked;
  $('delete-post').hidden = false;
  dirty = false;
  say('Saved.');
}));

$('delete-post').addEventListener('click', run(async () => {
  if (!confirm(`Delete "${post.title}" for good? Its page leaves the website.`)) return;
  await api(`/api/posts/${post.id}`, undefined, 'DELETE');
  dirty = false;
  await listPosts();
  say('Deleted.');
}));

$('delete-image').addEventListener('click', run(async () => {
  const url = $('images').value;
  if (!url || !confirm('Delete this picture for good?')) return;
  await api(`/api/images/${url.split('/').pop()}`, undefined, 'DELETE');
  if (postForm.elements.cover.value === url) {
    postForm.elements.cover.value = '';
    dirty = true;
  }
  await listImages();
  say('Picture deleted.');
}));

$('preview-button').addEventListener('click', run(async () => {
  // The server renders with raw HTML disabled, so this markup is safe to insert.
  $('preview').innerHTML = (await api('/api/preview', { body: postForm.elements.body.value })).html;
}));

// Pictures are downsized in the browser to 2400px; this also turns WebP into JPEG.
async function shrink(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  const toBlob = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (file.type === 'image/png') {
    const png = await toBlob('image/png');
    if (png.size <= 5 << 20) return png;
  }
  // JPEG has no transparency: put white behind.
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return toBlob('image/jpeg');
}

$('upload').addEventListener('change', run(async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  say('Uploading...');
  const data = new FormData();
  data.append('image', await shrink(file), 'picture');
  const { url } = await api('/api/images', data);
  await listImages();
  $('images').value = url;
  event.target.value = '';
  say('Picture uploaded. Insert it or use it as the cover.');
}));

$('insert-image').addEventListener('click', () => {
  const url = $('images').value;
  if (!url) return;
  const body = postForm.elements.body;
  const description = prompt('Describe the picture for people who cannot see it:') ?? '';
  body.setRangeText(`\n![${description.replace(/[[\]]/g, '')}](${url})\n`, body.selectionStart, body.selectionEnd, 'end');
  dirty = true;
});

$('use-cover').addEventListener('click', () => {
  postForm.elements.cover.value = $('images').value;
  dirty = true;
});

// ---- pages ----

function openPage() {
  const page = pages[$('page-select').selectedIndex];
  pageForm.reset();
  fill(pageForm, page);
  pageForm.elements.title.placeholder = page.default_title;
  pageForm.elements.noindex.disabled = page.must_index;
  dirty = false;
}

async function listPages() {
  pages = await api('/api/pages');
  $('page-select').replaceChildren(...pages.map((p) => new Option(p.path, p.key)));
  openPage();
  show('pages');
}

$('page-select').addEventListener('change', () => {
  openPage();
  say('');
});

pageForm.addEventListener('submit', run(async () => {
  const index = $('page-select').selectedIndex;
  const { key, version } = pages[index];
  const saved = await api('/api/pages', { ...read(pageForm), key, version });
  Object.assign(pages[index], saved);
  fill(pageForm, saved);
  dirty = false;
  say('Saved.');
}));

// ---- robots ----

function addRule(rule = {}) {
  const node = $('rule').content.firstElementChild.cloneNode(true);
  node.querySelector('[name=userAgent]').value = rule.userAgent ?? '*';
  node.querySelector('[name=allow]').value = (rule.allow ?? []).join('\n');
  node.querySelector('[name=disallow]').value = (rule.disallow ?? []).join('\n');
  node.querySelector('.remove').addEventListener('click', () => {
    node.remove();
    dirty = true;
  });
  $('rules').append(node);
}

async function listRobots() {
  const robots = await api('/api/robots');
  robotsVersion = robots.version;
  $('rules').replaceChildren();
  robots.rules.forEach(addRule);
  dirty = false;
  show('robots');
}

$('add-rule').addEventListener('click', () => addRule());

$('robots-form').addEventListener('submit', run(async () => {
  const lines = (node, name) => node.querySelector(`[name=${name}]`).value.split('\n').map((v) => v.trim()).filter(Boolean);
  const rules = [...$('rules').children].map((node) => ({
    userAgent: node.querySelector('[name=userAgent]').value,
    allow: lines(node, 'allow'),
    disallow: lines(node, 'disallow'),
  }));
  robotsVersion = (await api('/api/robots', { rules, version: robotsVersion })).version;
  dirty = false;
  say('Saved.');
}));

// ---- navigation ----

const views = { posts: listPosts, pages: listPages, robots: listRobots };
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', run(async () => {
    if (!leave()) return;
    dirty = false;
    await views[button.dataset.view]();
  }));
}

for (const form of [postForm, pageForm, $('robots-form')]) {
  form.addEventListener('input', (e) => { if (e.target.id !== 'upload' && e.target.id !== 'images') dirty = true; });
}
addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

$('logout').addEventListener('click', run(async () => {
  if (!leave()) return;
  await api('/logout', {});
  dirty = false;
  location.assign('/login');
}));

run(listPosts)();
