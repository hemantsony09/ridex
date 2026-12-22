import { getCollection } from 'astro:content';

export const getPosts = async () => (await getCollection('blog')).sort((a, b) => a.data.order - b.data.order);
export const readingTime = (post) => `${Math.max(1, Math.round(post.body.split(/\s+/).length / 200))} min read`;
export const longDate = (date) => date.toLocaleDateString('en-IN', { dateStyle: 'long', timeZone: 'UTC' });
