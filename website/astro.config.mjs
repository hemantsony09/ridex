import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://goridex.in',
  // nginx serves /name.html and sends CSP default-src 'self': emit no inline CSS or JS.
  build: { format: 'file', inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
});
