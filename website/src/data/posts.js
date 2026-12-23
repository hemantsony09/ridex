import { getCollection } from 'astro:content';

// Every page and the sitemap read posts through this, so drafts are never published.
// Newest first; `order` only breaks ties between posts of the same day.
export const getPosts = async () => {
  const posts = (await getCollection('blog', ({ data }) => !data.draft)).sort((a, b) =>
    b.data.date - a.data.date || (a.data.order ?? Infinity) - (b.data.order ?? Infinity) || a.id.localeCompare(b.id));
  // `art` picks the stock photo (src/data/photos.js) for posts without an image.
  return posts.map((post, i) => ({ ...post, art: post.data.order ?? posts.length - i }));
};
export const readingTime = (post) => `${Math.max(1, Math.round(post.body.split(/\s+/).length / 200))} min read`;
export const longDate = (date) => date.toLocaleDateString('en-IN', { dateStyle: 'long', timeZone: 'UTC' });
export const isoDate = (date) => date.toISOString().slice(0, 10);
