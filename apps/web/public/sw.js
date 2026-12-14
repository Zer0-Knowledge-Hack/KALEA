/*
 * Kalea service worker.
 * - Same-origin GET only. API calls go to another origin and are never intercepted, so keys, tokens and
 *   transactional or financial responses are never cached.
 * - Pages: network first (4 s), then the last public copy, then /offline.html.
 * - Static assets (/_astro, /brand, /icons, fonts, images): cache first, versioned by hashed file names.
 * - /app (merchant dashboard) and /solana are never cached.
 * Bump VERSION to invalidate every cache.
 */
const VERSION = 'v1';
const STATIC = `kalea-static-${VERSION}`;
const PAGES = `kalea-pages-${VERSION}`;
const PRECACHE = [
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];
const NEVER = [/^\/app(\/|$)/, /^\/es\/app/, /^\/solana(\/|$)/, /^\/v1(\/|$)/];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(STATIC).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC, PAGES]);
      for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

const timeout = (ms) =>
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

async function pageStrategy(request) {
  const cache = await caches.open(PAGES);
  try {
    const res = await Promise.race([fetch(request), timeout(4000)]);
    // Only successful, non-redirected public HTML is kept.
    if (res.ok && res.type === 'basic' && !res.redirected) cache.put(request, res.clone());
    return res;
  } catch {
    return (
      (await cache.match(request)) || (await caches.match('/offline.html')) || Response.error()
    );
  }
}

async function assetStrategy(request) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || NEVER.some((re) => re.test(url.pathname))) return;
  if (url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') {
    event.respondWith(pageStrategy(request));
  } else if (
    /^\/(_astro|brand|icons)\//.test(url.pathname) ||
    /\.(?:woff2?|png|svg|jpg|jpeg|webp|avif|ico|webmanifest)$/.test(url.pathname)
  ) {
    event.respondWith(assetStrategy(request));
  }
});
