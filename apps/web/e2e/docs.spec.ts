import { test, expect } from '@playwright/test';

const LOCALES = ['', '/es', '/pt-br'];

test.describe('Documentation page', () => {
  for (const locale of LOCALES) {
    test(`renders ${locale}/docs/ without overflow or script errors`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${locale}/docs/`);
      await expect(page.locator('main h1')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }

  test('old reference URLs redirect to the single docs page', async ({ page }) => {
    await page.goto('/api/');
    await expect(page).toHaveURL(/\/docs\/$/);
  });

  test('has the expected sections and a grouped sidebar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/docs/');
    for (const id of [
      'intro',
      'how-flow',
      'guide-introduction',
      'api-overview',
      'arch-overview',
      'coverage',
      'faq',
      'limitations',
    ])
      await expect(page.locator(`#${id}`)).toHaveCount(1);
    await page.goto('/docs/#arch-security');
    await expect
      .poll(() =>
        page.locator('aside [data-toc-link][aria-current="location"]').first().textContent(),
      )
      .toContain('Security');
    await expect(page.locator('aside [data-toc-group][data-open]').first()).toContainText(
      'Architecture',
    );
  });

  test('language switcher keeps the docs page', async ({ page }) => {
    await page.goto('/docs/');
    await page.locator('#site-nav a[hreflang="es"]').click();
    await expect(page).toHaveURL(/\/es\/docs\/$/);
    await expect(page.locator('main h1')).toContainText('Documentación de Kalea');
  });

  test('lists real endpoints, expands one and copies a JavaScript example', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/docs/');
    await expect(page.locator('details.endpoint')).toHaveCount(20);
    const quotes = page.locator('#ep-quotes');
    await quotes.locator('summary').click();
    await expect(quotes).toContainText('integratorFeeUsdc');
    await quotes.getByRole('tab', { name: 'JavaScript' }).click();
    await quotes
      .locator('[data-codetabs] [data-tabpanel]:visible')
      .getByRole('button', { name: 'Copy' })
      .click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("fetch('http://localhost:8787/v1/quotes'");
  });

  test('copies a link to a section', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/docs/');
    const heading = page.locator('#api-authentication > h2');
    await heading.hover();
    await heading.getByRole('button', { name: 'Copy link to this section' }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toMatch(/\/docs\/#api-authentication$/);
  });

  test('search finds an error code and an endpoint', async ({ page }) => {
    await page.goto('/docs/');
    await page.keyboard.press('/');
    await page.keyboard.type('insufficient_balance');
    const results = page.locator('#docs-search-results');
    await expect(results.locator('a').first()).toContainText('insufficient_balance');
    await page.locator('#docs-search').fill('orders cancel');
    await expect(results.locator('a').first()).toContainText('/cancel');
  });

  test('documents Idempotency-Key and omits features the API still lacks', async ({ page }) => {
    await page.goto('/docs/');
    expect(await page.locator('main').innerText()).toMatch(/Idempotency-Key/i);
    await expect(page.locator('#api-sdk')).toContainText('There is no SDK');
    await expect(page.locator('#limitations')).toContainText('No SDK and no pagination');
  });

  for (const path of ['/docs/', '/es/docs/', '/pt-br/docs/'])
    test(`${path} documents the webhooks and how to verify them`, async ({ page }) => {
      await page.goto(path);
      const section = page.locator('#api-webhooks');
      await expect(section).toContainText('order.payment_reminder');
      await expect(section).toContainText('actionRequiredBy');
      await expect(section).toContainText('timingSafeEqual');
      await expect(page.locator('a[href$="#api-webhooks"]').first()).toBeAttached();
    });

  test('live demo request shows an error state when the API is unreachable', async ({ page }) => {
    await page.goto('/docs/');
    await page.locator('#explorer-base').fill('http://127.0.0.1:9');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.locator('[data-explorer-note]')).toContainText('Could not reach the API');
    await expect(page.getByRole('button', { name: 'Send request' })).toBeEnabled();
  });

  test('interactive diagrams and checklist', async ({ page }) => {
    await page.goto('/docs/');
    const flow = page.locator('#how-flow');
    await flow.getByRole('button', { name: /Quote/ }).click();
    await expect(flow.locator('[data-flow-panel]:visible')).toContainText('all-in price');
    const states = page.locator('#how-states');
    await states.getByRole('button', { name: 'fiat_sent', exact: true }).click();
    await expect(states.locator('[data-state-result]')).toContainText('disputed');
    await page.locator('#guide-production input[type="checkbox"]').first().check();
    await expect(page.locator('#guide-production [data-checklist-count]')).toContainText('1 /');
  });
});

test.describe('Docs on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test('sidebar becomes a page menu', async ({ page }) => {
    await page.goto('/docs/');
    await page.getByText('Page menu').click();
    await expect(page.getByRole('link', { name: 'Limitations' }).first()).toBeVisible();
  });
});
