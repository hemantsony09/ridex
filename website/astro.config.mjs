import { defineConfig } from 'astro/config';
import { satteri } from '@astrojs/markdown-satteri';

// Table column alignment is emitted as style="", which the CSP blocks: use the align attribute.
const alignCells = {
  name: 'csp-table-align',
  element: {
    filter: ['th', 'td'],
    visit(node, ctx) {
      const align = /text-align:\s*(left|center|right)/.exec(node.properties.style ?? '')?.[1];
      if (!align) return;
      ctx.setProperty(node, 'style', undefined);
      ctx.setProperty(node, 'align', align);
    },
  },
};

// Astro imports a markdown image with a relative URL, and Vite then runs whatever it names at build
// time (./evil.js?...&y=.png). Content is untrusted, so only uploaded pictures are allowed.
const uploadsOnly = () => {
  const definitions = new Map();
  const references = new Set();
  const check = (url) => {
    if (/^\/uploads\/[\w./-]+\.(jpe?g|png|webp)$/.test(url) && !url.includes('..')) return;
    // Exit: Astro only logs a render error and carries on building.
    console.error(`The website was not published. A blog post uses the picture "${url}". Upload the picture in the editor instead.`);
    process.exit(1);
  };
  return {
    name: 'uploads-only-images',
    image: (node) => check(node.url),
    imageReference: (node) => { references.add(node.identifier); },
    definition: (node) => { if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url); },
    after: () => { for (const id of references) if (definitions.has(id)) check(definitions.get(id)); },
  };
};

export default defineConfig({
  site: 'https://goridex.in',
  // Pages are written as name.html; nginx (deploy/setup.sh) serves them at /name, so links leave .html out. It sends CSP default-src 'self': emit no inline CSS or JS.
  build: { format: 'file', inlineStylesheets: 'never' },
  // Shiki highlighting emits inline styles too.
  markdown: { syntaxHighlight: false, processor: satteri({ mdastPlugins: [uploadsOnly], hastPlugins: [alignCells] }) },
  vite: { build: { assetsInlineLimit: 0 } },
});
