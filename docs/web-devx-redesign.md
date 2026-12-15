# Web redesign: B2B developer experience, single docs page, PWA and SEO

Scope: `apps/web` only. No API, contract or shared-package behavior changed.

## Information architecture

- **Home** (`/`, `/es/`, `/pt-br/`): six anchored sections in the header: Product, How it works, Coverage, Developers, Pricing, FAQ. The header highlights the section in view (`aria-current`), sections use `scroll-margin-top` so the fixed header never covers titles.
- **Docs** (`/docs/`, `/es/docs/`, `/pt-br/docs/`): one page with its own header, breadcrumbs, search, a grouped sidebar (the group in view expands), copy-code and copy-section-link buttons.
- The former `/how-it-works/`, `/api/`, `/guide/` and `/architecture/` pages were merged into the docs page and redirect to `/docs/`.
- Consumer-app chrome (phone frame, balance card, greeting, bottom tab bar) was removed.

## Docs content (from the code, not invented)

Introduction, concepts, getting started, API reference (15 real endpoints with samples captured from the running app), architecture, coverage and networks, FAQ and limitations. Status labels: Available, Demo/simulated, Testnet, Coming soon, Not implemented. Webhooks, SDK, idempotency keys, pagination and balance top-up are documented as not implemented.

All copy lives in `src/i18n/docs-{en,es,pt-br}.ts`; `DocsDictionary` derives from English, so a missing key fails `astro check`.

## Loading and error states

- Quote widget: skeletons with final dimensions (no layout shift), 8 s timeout, offline and rate-limit notices, falls back to the labelled local demo price.
- Docs live request: spinner, disabled button (no duplicate sends), success, API error, timeout and offline messages.
- Animations respect `prefers-reduced-motion`; the endless street animation is now finite.

## PWA

`public/manifest.webmanifest`, icons (192, 512, maskable 512) generated from the brand app icon, `public/sw.js`, `public/offline.html`, `src/scripts/pwa.ts`.

- Same-origin GET only. API calls (another origin), `/v1`, `/app` and `/solana` are never intercepted, and requests with an `Authorization` header are skipped, so keys, tokens and transactional responses are never cached.
- Pages: network first (4 s), then last public copy, then the offline page. Assets: cache first.
- A new service worker shows an "update available" prompt; the first install does not reload the page.
- Install prompt: shown only when the browser reports the app installable, not when installed, dismissal is remembered.
- Offline banner: states that API features are unavailable and that nothing shown is live.

## SEO

`site` set to `https://getkalea.pages.dev` (change if the production origin differs). Canonical, hreflang (also `x-default`), keywords on the home, Open Graph and Twitter tags, `robots.txt`, `sitemap.xml` with alternates, JSON-LD Organization and WebSite on the home and BreadcrumbList on docs (no ratings, prices or invented company data). `/app` is `noindex` and disallowed.
