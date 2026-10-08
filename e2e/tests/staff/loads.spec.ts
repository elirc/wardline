import { expect, test } from '@playwright/test';

test('the staff app loads and reaches the API', async ({ page }) => {
  await page.goto('/');

  // Each screen puts its own name in front.
  await expect(page).toHaveTitle(/Wardline$/);
  // Any screen will do: once sign-in exists, a visitor without a session lands there.
  await expect(page.getByRole('heading').first()).toBeVisible();
  // Through the web server, the way every screen calls the API.
  expect((await page.request.get('/health/ready')).ok()).toBe(true);
});
