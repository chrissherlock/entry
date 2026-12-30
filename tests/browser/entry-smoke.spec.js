import { expect, test } from './fixtures/test.js';

test('starts an isolated Entry instance and serves the browser application', async ({ page, request }) => {
  const live = await request.get('/livez');
  expect(live.status(), 'Entry liveness endpoint should respond successfully').toBe(200);
  expect(await live.json()).toMatchObject({ ok: true, status: 'live' });

  const ready = await request.get('/readyz');
  expect(ready.status(), 'fresh isolated Entry catalog should become ready').toBe(200);
  expect(await ready.json()).toMatchObject({ ok: true, status: 'ready' });

  const response = await page.goto('/');
  expect(response, 'root navigation should return an HTTP response').not.toBeNull();
  expect(response.status(), 'Entry browser shell should load successfully').toBe(200);
  await expect(page).toHaveTitle(/Entry\.Books/);
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeVisible();
});

test('ERP portal skip link moves keyboard focus to the main landmark', async ({ page }) => {
  const response = await page.goto('/erp');
  expect(response, 'ERP portal navigation should return an HTTP response').not.toBeNull();
  expect(response.status(), 'ERP portal should load successfully').toBe(200);

  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  const main = page.locator('#main-content');

  await expect(skipLink).toHaveAttribute('href', '#main-content');
  await page.keyboard.press('Tab');
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/#main-content$/);
  await expect(main).toBeFocused();
});
