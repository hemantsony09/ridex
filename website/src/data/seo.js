// Per-page overrides edited in the CMS: src/content/seo/<page>.json. Blank fields keep the page's own text.
const files = import.meta.glob('../content/seo/*.json', { eager: true, import: 'default' });

export const pageSeo = (page) => files[`../content/seo/${page}.json`] ?? {};

// The CMS stores extra JSON-LD as text. Text that is not JSON objects is returned as `invalid`,
// so it reaches the page and scripts/validate-dist.mjs fails the build with a plain message.
export function parseSchema(text) {
  if (!text?.trim()) return { nodes: [] };
  try {
    const data = JSON.parse(text);
    const nodes = Array.isArray(data) ? data : (data?.['@graph'] ?? [data]);
    if (!nodes.every((n) => n && typeof n === 'object' && !Array.isArray(n))) return { nodes: [], invalid: text };
    return { nodes: nodes.map(({ '@context': _context, ...node }) => node) };
  } catch {
    return { nodes: [], invalid: text };
  }
}
