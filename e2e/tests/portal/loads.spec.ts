import { expect, test } from '@playwright/test';

test('the patient portal loads and reaches the API', async ({ page }) => {
  await page.goto('/');

  await expect(page).toHaveTitle(/Wardline$/);
  await expect(page.getByText('Wardline patient portal')).toBeVisible();
  await expect(page.getByRole('heading').first()).toBeVisible();
  expect((await page.request.get('/health/ready')).ok()).toBe(true);
});
