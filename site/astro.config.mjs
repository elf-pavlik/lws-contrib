// @ts-check
import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Canonical record URLs live under https://w3id.org/lws/ (303-redirected to
// the Worker at https://w3id.lws-contrib.workers.dev/).
export default defineConfig({
  site: 'https://w3id.org/lws/',
  trailingSlash: 'never',
  integrations: [
    sitemap({
      serialize(item) {
        const { pathname } = new URL(item.url);
        const clean = pathname === '/' ? '/' : pathname.replace(/\.html$/, '').replace(/\/$/, '');
        return { ...item, url: `https://w3id.org/lws${clean}` };
      },
    }),
    starlight({
      title: 'LWS',
      description:
        'Software implementations of the Linked Web Storage protocol, from the LWS Implementations list.',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/lws-contrib',
        },
      ],
      sidebar: [
        {
          label: 'Catalog records',
          items: [{ autogenerate: { directory: '' } }],
        },
      ],
    }),
  ],
});
