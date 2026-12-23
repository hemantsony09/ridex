import { cmsPages } from '../../data/pages.js';

export const GET = ({ site }) => new Response(`${JSON.stringify(cmsPages(site), null, 2)}\n`);
