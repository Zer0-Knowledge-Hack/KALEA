import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';
import tailwindcss from '@tailwindcss/vite';

// Static output: the landing ships as HTML, only the Preact islands load JavaScript.
export default defineConfig({
  // Production origin (Cloudflare Pages): absolute canonical, hreflang and sitemap URLs.
  site: 'https://getkalea.pages.dev',
  output: 'static',
  // The four reference pages were merged into the single documentation page.
  redirects: Object.fromEntries(
    ['', '/es', '/pt-br'].flatMap((l) =>
      ['how-it-works', 'api', 'guide', 'architecture'].map((s) => [`${l}/${s}`, `${l}/docs/`]),
    ),
  ),
  // Port 3000 matches the API's default WEB_ORIGIN for CORS.
  server: { port: 3000 },
  // Landing locales (keep in sync with src/i18n/locales.ts): English unprefixed at `/`,
  // `/es/` and `/pt-br/` from src/pages/es and src/pages/pt-br. `/app` stays English.
  i18n: {
    locales: ['en', 'es', 'pt-br'],
    defaultLocale: 'en',
    routing: { prefixDefaultLocale: false },
  },
  // Off in the E2E tests: the toolbar adds its own headings to the page, sometimes before a test looks for them.
  devToolbar: { enabled: !process.env.E2E },
  integrations: [preact()],
  vite: {
    plugins: [tailwindcss()],
  },
});
