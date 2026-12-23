import { features } from '../data/features.js';
import { getPosts, isoDate } from '../data/posts.js';
import { pageSeo } from '../data/seo.js';

// Public, indexable pages only (not 404, drafts or noindex). lastmod only where a real date exists.
export async function GET({ site }) {
  const posts = await getPosts();
  const modified = (post) => post.data.updated ?? post.data.date;
  const latest = posts.length ? new Date(Math.max(...posts.map(modified))) : undefined;
  const pages = [
    ['/', 'home'], ['/features', 'features'], ...features.map((f) => [`/features/${f.slug}`, `feature-${f.slug}`]),
    ['/blog', 'blog', latest], ['/contact', 'contact'], ['/privacy', 'privacy'], ['/terms', 'terms'],
  ];
  const entries = [
    ...pages.filter(([, key]) => !pageSeo(key).noindex).map(([path, , date]) => [path, date]),
    ...posts.filter((p) => !p.data.noindex).map((p) => [`/blog/${p.id}`, modified(p)]),
  ];
  const urls = entries.map(([path, date]) => `  <url><loc>${new URL(path, site).href}</loc>${date ? `<lastmod>${isoDate(date)}</lastmod>` : ''}</url>`).join('\n');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
}
