import type { APIRoute } from 'astro';
import { DEFAULT_LOCALE, LOCALES, LOCALE_META, localizedPath } from '../i18n';

/** Indexable pages (locale-neutral paths). `/app` and the test pages are left out on purpose. */
const PAGES = ['/', '/docs/', '/brand/'];

export const GET: APIRoute = ({ site }) => {
  const origin = (site ?? new URL('https://getkalea.pages.dev')).origin;
  const abs = (locale: (typeof LOCALES)[number], path: string) =>
    origin + localizedPath(locale, path);
  const urls = PAGES.flatMap((path) =>
    LOCALES.map((locale) => {
      const alternates = [
        ...LOCALES.map(
          (l) =>
            `    <xhtml:link rel="alternate" hreflang="${LOCALE_META[l].hreflang}" href="${abs(l, path)}"/>`,
        ),
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${abs(DEFAULT_LOCALE, path)}"/>`,
      ].join('\n');
      return `  <url>\n    <loc>${abs(locale, path)}</loc>\n${alternates}\n  </url>`;
    }),
  ).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
