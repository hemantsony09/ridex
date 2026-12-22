import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// A CMS may save an empty optional field as "" or null.
const optional = (type) => z.preprocess((v) => (v === '' || v === null ? undefined : v), type.optional());

export const collections = {
  blog: defineCollection({
    // The file name is the address: a "slug" in the post could otherwise move it outside /blog/.
    loader: glob({
      pattern: '*.md',
      base: './src/content/blog',
      generateId: ({ entry }) => {
        const id = entry.replace(/\.md$/, '');
        if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Rename the post "${entry}": use only small letters, numbers and "-".`);
        return id;
      },
    }),
    schema: z.object({
      title: z.string(),
      description: z.string(),
      tag: z.string(),
      date: z.coerce.date(),
      updated: optional(z.coerce.date()),
      order: optional(z.number().int().positive()),
      draft: optional(z.boolean()),
      cover: optional(z.string()),
      coverAlt: optional(z.string()),
      seoTitle: optional(z.string()),
      seoDescription: optional(z.string()),
      noindex: optional(z.boolean()),
      schema: optional(z.string()),
    }),
  }),
};
