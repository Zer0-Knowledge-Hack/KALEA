import { test, expect, type Route } from '@playwright/test';

test.describe('Kalea Landing Page & Quote Demo', () => {
  test('renders navigation and hero section', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Kalea/i);

    // Verify nav and main sections
    await expect(page.locator('#site-nav')).toBeVisible();
    await expect(page.locator('main')).toBeVisible();
  });

  test('interacts with the quote widget island and computes live rate', async ({ page }) => {
    await page.goto('/');

    // Locate quote section and ensure it is scrolled into viewport to trigger hydration
    const quoteSection = page.locator('#quote');
    await expect(quoteSection).toBeVisible();
    await quoteSection.scrollIntoViewIfNeeded();

    // Verify amount input renders and is interactive
    const amountInput = page.getByTestId('quote-amount-input');
    await expect(amountInput).toBeVisible();

    // Fill with valid amount
    await amountInput.fill('500');

    // Computed output must not be empty or placeholder "—"
    const usdcOutput = page.getByTestId('quote-usdc-amount');
    // A skeleton shows while the quote loads; with the API down it ends after the request fails or times out.
    await expect(usdcOutput).toBeVisible({ timeout: 15_000 });
    await expect(usdcOutput).not.toHaveText('—');
    await expect(usdcOutput).not.toHaveText('');

    // Assert rate row displays a valid 1 USDC = X conversion
    const rateRow = quoteSection.locator('dl dd').first();
    await expect(rateRow).toContainText('1 USDC =');
  });

  // Answers the public demo quote as the API does, with the given reference rate source.
  // fiatCurrency is BOB because Bolivia is the widget's default corridor.
  const mockDemoQuote =
    (
      rateSource: 'reflector' | 'coingecko' | 'yadio' | 'demo',
      extra: Record<string, unknown> = {},
    ) =>
    async (route: Route) => {
      const input = route.request().postDataJSON();
      await route.fulfill({
        json: {
          demo: true,
          quote: {
            side: input.side,
            country: input.country,
            fiatCurrency: 'BOB',
            rail: input.rail,
            rate: 9.79,
            fiatAmount: 1000,
            usdcAmount: 102.14,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            rateSource,
            rateAsOf: new Date().toISOString(),
            ...extra,
          },
        },
      });
    };

  test('credits CoinGecko next to a live reference rate', async ({ page }) => {
    await page.route('**/v1/demo/quote', mockDemoQuote('coingecko'));
    await page.goto('/');
    await page.locator('#quote').scrollIntoViewIfNeeded();

    const source = page.getByTestId('quote-rate-source');
    await expect(source).toContainText('Mid-market reference from CoinGecko, updated');
    const link = source.getByRole('link', { name: 'Powered by CoinGecko' });
    await expect(link).toHaveAttribute('href', 'https://www.coingecko.com/en/api');
  });

  test('credits Yadio, with a link, next to its rate', async ({ page }) => {
    await page.route('**/v1/demo/quote', mockDemoQuote('yadio'));
    await page.goto('/');
    await page.locator('#quote').scrollIntoViewIfNeeded();

    const source = page.getByTestId('quote-rate-source');
    await expect(source).toContainText('Free-market reference from Yadio, updated');
    await expect(source.getByRole('link', { name: 'yadio.io' })).toHaveAttribute(
      'href',
      'https://yadio.io',
    );
  });

  for (const { path, sourceText, checkedText } of [
    {
      path: '/',
      sourceText: 'Reference from the Reflector Stellar oracles',
      checkedText: 'checked by',
    },
    {
      path: '/es/',
      sourceText: 'Referencia de los oráculos de Reflector en Stellar',
      checkedText: 'verificada por',
    },
    {
      path: '/pt-br/',
      sourceText: 'Referência dos oráculos do Reflector na Stellar',
      checkedText: 'verificada por',
    },
  ])
    test(`credits Reflector and Yadio when Yadio checks the rate (${path})`, async ({ page }) => {
      await page.route('**/v1/demo/quote', mockDemoQuote('reflector', { rateCheckedBy: 'yadio' }));
      await page.goto(path);
      await page.locator('#quote').scrollIntoViewIfNeeded();

      const source = page.getByTestId('quote-rate-source');
      await expect(source).toContainText(sourceText);
      await expect(source).toContainText(checkedText);
      await expect(source.getByRole('link', { name: 'reflector.network' })).toHaveAttribute(
        'href',
        'https://reflector.network',
      );
      await expect(source.getByRole('link', { name: 'yadio.io' })).toHaveAttribute(
        'href',
        'https://yadio.io',
      );
    });

  test('labels a demo reference rate as demo', async ({ page }) => {
    await page.route('**/v1/demo/quote', mockDemoQuote('demo'));
    await page.goto('/');
    await page.locator('#quote').scrollIntoViewIfNeeded();

    const source = page.getByTestId('quote-rate-source');
    await expect(source).toHaveText('Demo reference rate, not live market data');
    await expect(source.getByRole('link')).toHaveCount(0);
  });

  test('shows no rate source line on local demo pricing', async ({ page }) => {
    await page.route('**/v1/demo/quote', (route) => route.abort());
    await page.goto('/');
    await page.locator('#quote').scrollIntoViewIfNeeded();

    await expect(page.getByTestId('quote-usdc-amount')).not.toHaveText('—');
    await expect(page.getByTestId('quote-rate-source')).toHaveCount(0);
  });

  // The message is the same whether the API or the local demo pricing rejects the amount.
  for (const from of ['API', 'local demo pricing'])
    test(`explains the minimum amount in the page language (${from})`, async ({ page }) => {
      await page.route('**/v1/demo/quote', (route) =>
        from === 'API'
          ? route.fulfill({
              status: 400,
              json: { error: { code: 'invalid_amount', message: 'Amount is too small' } },
            })
          : route.abort(),
      );
      await page.goto('/es/');
      const quote = page.locator('#quote');
      await quote.scrollIntoViewIfNeeded();
      // Text typed before the island hydrates never reaches its state.
      await expect(quote.locator('astro-island[ssr]')).toHaveCount(0);
      await page.getByTestId('quote-amount-input').fill('1');
      await expect(quote.getByRole('alert')).toHaveText(
        'Monto muy bajo: la orden debe entregar al menos 1 USDC. Ingresa un monto mayor.',
      );
    });

  test('displays coverage, developers and pricing sections', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('#coverage')).toBeVisible();
    await expect(page.locator('#developers')).toBeVisible();
    await expect(page.locator('#pricing')).toBeVisible();
  });
});

test.describe('Mobile experience (375px)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('has no horizontal scroll and no app-style bottom bar', async ({ page }) => {
    await page.goto('/');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.locator('#tab-bar')).toHaveCount(0);
  });

  test('opens the menu panel with the language switcher', async ({ page }) => {
    await page.goto('/');
    await page.locator('#site-nav [data-nav-toggle]').click();
    const menu = page.locator('#nav-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Español' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Pricing' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('shows the scroll-to-top button after scrolling and returns to the top', async ({
    page,
  }) => {
    await page.goto('/');
    const button = page.getByRole('button', { name: 'Back to top' });
    await expect(button).toBeHidden();
    await page.evaluate(() => window.scrollTo(0, 2000));
    await expect(button).toBeVisible();
    await button.click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(50);
  });

  test('API example switches tabs and copies the request', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    const section = page.locator('#developers');
    await section.scrollIntoViewIfNeeded();
    await expect(section.locator('#code-request')).toContainText('X-API-Key');
    await section.getByRole('button', { name: 'Copy' }).first().click();
    await expect(section.getByRole('button', { name: 'Copied' })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('"country": "BR"');
    await section.getByRole('tab', { name: 'Response' }).click();
    await expect(section.locator('#code-response')).toBeVisible();
    await expect(section.locator('#code-request')).toBeHidden();
  });
});

test.describe('Product explanation and desktop navigation', () => {
  test('explains the product with real examples and no consumer-app chrome', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Welcome to Kalea')).toHaveCount(0);
    await expect(page.locator('#about')).toContainText('Kalea never holds local fiat');
    await expect(page.locator('#examples li').filter({ hasText: 'Wallet in Brazil' })).toHaveCount(
      1,
    );
  });

  test('hero links go to the waitlist and the documentation page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Explore the API' }).first()).toHaveAttribute(
      'href',
      '/docs/#api-overview',
    );
    await expect(page.getByRole('link', { name: 'Join the waitlist' }).first()).toHaveAttribute(
      'href',
      /#waitlist$/,
    );
  });

  test('main navigation scrolls to the six sections and marks the active one', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const nav = page.locator('#site-nav');
    for (const [name, id] of [
      ['Product', 'product'],
      ['How it works', 'how-it-works'],
      ['Coverage', 'coverage'],
      ['Developers', 'developers'],
      ['Pricing', 'pricing'],
      ['FAQ', 'faq'],
    ]) {
      await nav.getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`#${id}$`));
      await expect(nav.locator(`[data-section-link="${id}"]`).first()).toHaveAttribute(
        'aria-current',
        'true',
      );
      // The fixed header must not cover the section title.
      await expect
        .poll(() =>
          page.evaluate((i) => document.getElementById(i)!.getBoundingClientRect().top >= 60, id),
        )
        .toBe(true);
    }
    await expect(nav.getByRole('link', { name: 'Documentation' })).toHaveAttribute(
      'href',
      '/docs/',
    );
  });

  test('keeps the desktop menu fixed while scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.evaluate(() => window.scrollTo(0, 3000));
    await page.evaluate(() => window.scrollTo(0, 3400));
    const nav = page.locator('#site-nav');
    await expect(nav).toBeInViewport();
    await expect(nav.getByRole('link', { name: 'Pricing' })).toBeVisible();
  });
});
