import { expect, test } from '@playwright/test';

const LOCALES = [
  { locale: 'en', path: '/' },
  { locale: 'es', path: '/es/' },
  { locale: 'pt-br', path: '/pt-br/' },
];

test.describe('Search and link previews', () => {
  for (const { locale, path } of LOCALES) {
    test(`${path} has a short summary and its own share image`, async ({ page, request }) => {
      await page.goto(path);
      const meta = (selector: string) => page.locator(selector).getAttribute('content');

      // Longer texts are cut in search results and link previews.
      expect((await page.title()).length).toBeLessThanOrEqual(60);
      const description = await meta('meta[name="description"]');
      expect(description!.length).toBeLessThanOrEqual(160);
      expect(await meta('meta[property="og:description"]')).toBe(description);

      const image = await meta('meta[property="og:image"]');
      expect(image).toMatch(new RegExp(`/og/${locale}\\.png$`));
      expect(await meta('meta[name="twitter:image"]')).toBe(image);
      const response = await request.get(new URL(image!).pathname);
      expect(response.headers()['content-type']).toBe('image/png');
      const png = await response.body();
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    });

    test(`${path} labels the priced corridors as testnet, not live`, async ({ page }) => {
      await page.goto(path);
      const row = page.locator('#coverage li', { hasText: 'BOB' });
      const status = row.getByText('Testnet', { exact: true });
      await expect(status).toBeVisible();
      const [outer, inner] = [await row.boundingBox(), await status.boundingBox()];
      expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1);
    });
  }

  test('an unknown address answers 404 with links to every language', async ({ page }) => {
    const response = await page.goto('/es/no-such-page/');
    expect(response!.status()).toBe(404);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    for (const { path } of LOCALES)
      await expect(page.locator(`main a[href="${path}"]`)).toBeVisible();
  });

  test('the escrow explorer has a link preview and stays out of search', async ({ request }) => {
    const html = await (await request.get('/solana/index.html')).text();
    expect(html).toContain('property="og:image"');
    expect(html).toMatch(/name="robots" content="noindex"/);
    // A crawler that may not fetch the page never sees its noindex or its preview.
    expect(await (await request.get('/robots.txt')).text()).not.toContain('Disallow: /solana');
  });
});
