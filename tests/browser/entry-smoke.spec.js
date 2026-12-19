import { expect, test } from '@playwright/test';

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
