import { getCollection } from 'astro:content';
import { features } from '../data/features.js';

// Public, indexable pages only (not 404).
export async function GET({ site }) {
  const posts = await getCollection('blog');
  const paths = [
    '/', '/features.html', ...features.map((f) => `/features/${f.slug}.html`),
    '/blog.html', ...posts.map((p) => `/blog/${p.id}.html`),
    '/contact.html', '/privacy.html', '/terms.html',
  ];
  const urls = paths.map((p) => `  <url><loc>${new URL(p, site).href}</loc></url>`).join('\n');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
}
