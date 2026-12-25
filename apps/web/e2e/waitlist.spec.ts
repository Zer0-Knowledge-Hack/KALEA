import { expect, test, type Page } from '@playwright/test';

/** The endpoint is a Pages Function, which the dev server does not run. */
async function answer(page: Page, status: number) {
  const sent: unknown[] = [];
  await page.route('**/api/waitlist', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status, json: {} });
  });
  return sent;
}

test.describe('Waitlist', () => {
  test('sends the email, country and language, then confirms', async ({ page }) => {
    const sent = await answer(page, 200);
    await page.goto('/es/');
    await page.getByLabel('Correo de trabajo').fill('ana@example.com');
    await page.getByLabel('País').last().selectOption('BO');
    await page.getByRole('button', { name: 'Sumarme a la lista' }).click();
    await expect(page.locator('[data-waitlist-status]')).toContainText('Ya estás en la lista');
    await expect(page.locator('[data-waitlist]')).toBeHidden();
    expect(sent).toEqual([{ email: 'ana@example.com', country: 'BO', website: '', locale: 'es' }]);
  });

  test('asks for the missing data without sending anything', async ({ page }) => {
    const sent = await answer(page, 200);
    await page.goto('/');
    await page.getByLabel('Work email').fill('not-an-email');
    await page.getByRole('button', { name: 'Join the waitlist' }).click();
    await expect(page.locator('[data-waitlist-status]')).toContainText('Enter a valid email');
    await expect(page.getByLabel('Work email')).toBeFocused();
    expect(sent).toEqual([]);
  });

  test('keeps the form and says so when the email was not saved', async ({ page }) => {
    await answer(page, 503);
    await page.goto('/');
    await page.getByLabel('Work email').fill('ana@example.com');
    await page.locator('[data-waitlist] select').selectOption('OTHER');
    await page.getByRole('button', { name: 'Join the waitlist' }).click();
    await expect(page.locator('[data-waitlist-status]')).toContainText('could not save');
    await expect(page.getByLabel('Work email')).toHaveValue('ana@example.com');
  });

  for (const path of ['/', '/es/', '/pt-br/', '/docs/'])
    test(`${path} leads to the waitlist, not to GitHub issues`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('a[href*="#waitlist"]').first()).toBeAttached();
      await expect(page.locator('a[href$="/issues"]')).toHaveCount(0);
    });
});
