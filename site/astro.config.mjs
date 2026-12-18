// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Keep in sync with base_iri in knowledge/index.md when changing domains.
export default defineConfig({
  site: 'https://lws-contrib.pages.dev',
  integrations: [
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
          label: 'Implementations',
          items: [{ autogenerate: { directory: 'implementations' } }],
        },
      ],
    }),
  ],
});
