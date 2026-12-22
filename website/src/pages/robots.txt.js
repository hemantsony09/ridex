import robots from '../content/robots.json';

const clean = (value) => String(value ?? '').replace(/[\r\n#]/g, '').trim();

// A crawler obeys only its most specific group, so every group keeps the API blocked.
export function GET({ site }) {
  const rules = [...(robots.rules ?? [])];
  if (!rules.some((r) => clean(r.userAgent) === '*')) rules.unshift({ userAgent: '*' });
  const groups = rules.filter((r) => clean(r.userAgent)).map((r) => {
    // "* x" would be read by crawlers as "*", so only plain names are written.
    if (!/^(\*|[A-Za-z_-]+)$/.test(String(r.userAgent).trim())) {
      throw new Error(`robots.json has the robot name "${r.userAgent}". Use * or a name made of letters, - and _.`);
    }
    const lines = (field, values) => (values ?? []).map(clean).filter(Boolean).map((v) => `${field}: ${v}`);
    const disallow = lines('Disallow', r.disallow).filter((line) => line !== 'Disallow: /api/');
    return [`User-agent: ${clean(r.userAgent)}`, ...lines('Allow', r.allow), 'Disallow: /api/', ...disallow].join('\n');
  });
  return new Response(`${groups.join('\n\n')}\n\nSitemap: ${new URL('/sitemap.xml', site).href}\n`);
}
