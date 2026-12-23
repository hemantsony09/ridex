// Head text and structured data of every fixed page, written to cms/pages.json for
// backend/internal/cms. The CMS can override title and description per page.
// Keys, paths and titles match `Pages` in backend/internal/cms/content.go.
import { features } from './features.js';

export function cmsPages(site) {
  const abs = (path) => new URL(path, site).href;
  const crumbs = (...trail) => ({
    '@type': 'BreadcrumbList',
    itemListElement: [['Home', '/'], ...trail].map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: abs(path) })),
  });
  const page = (path, template, title, description, ...jsonLd) => ({ path, template, title, description, jsonLd });
  const simple = (path, name, title, description) => page(path, `${path.slice(1)}.html`, title, description, crumbs([name, path]));

  const app = 'RIDEX is an Android app for car and motorcycle riders: public or private group rides with join codes, a live map, location sharing, a community feed and ride recording.';
  const org = abs('/#organization');
  return {
    post: 'blog/_post.html',
    notFound: '404.html',
    pages: {
      home: page('/', 'index.html', 'RIDEX: Group Ride App for Cars and Motorcycles in India', app,
        { '@type': 'Organization', '@id': org, name: 'RIDEX', url: abs('/'), logo: abs('/icons/icon-512.png') },
        { '@type': 'MobileApplication', name: 'RIDEX', url: abs('/'), operatingSystem: 'Android', applicationCategory: 'SocialNetworkingApplication', description: app, publisher: { '@id': org } }),
      features: simple('/features', 'Features', 'RIDEX Features: Group Rides, Live Map, Feed and Recording', 'What the RIDEX Android app does today: group rides with join codes, a live map, location sharing, friends, a feed, profiles, ride recording, replay and a car garage.'),
      blog: simple('/blog', 'Blog', 'RIDEX Blog: Group Riding and Road Trip Guides', 'Practical guides for car and motorcycle group rides in India: planning, riding in formation and checks before you set off.'),
      contact: simple('/contact', 'Early access', 'Early Access and Contact | RIDEX', 'Join the RIDEX early-access list for car and motorcycle group rides, or send us a question about the Android app.'),
      privacy: simple('/privacy', 'Privacy Policy', 'RIDEX Privacy Policy (Draft)', 'What data RIDEX collects, including location, how it is used, who can see it, how long it is kept and how to delete your account.'),
      terms: simple('/terms', 'Terms of Use', 'RIDEX Terms of Use (Draft)', 'The terms for using the RIDEX car and motorcycle community app and website, including road safety, acceptable use and account rules.'),
      ...Object.fromEntries(features.map((f) => [`feature-${f.slug}`, page(`/features/${f.slug}`, `features/${f.slug}.html`,
        `${f.pageTitle} | RIDEX`, f.description, crumbs(['Features', '/features'], [f.title, `/features/${f.slug}`]))])),
    },
  };
}
