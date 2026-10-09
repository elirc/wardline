import { defineConfig, devices } from '@playwright/test';

// The tests expect the whole system to be running already: `docker compose up --wait`. They
// start nothing themselves, so the same files work against Compose and against `pnpm dev`.
const staff = process.env.STAFF_WEB_URL ?? 'http://localhost:5180';
const portal = process.env.PORTAL_WEB_URL ?? 'http://localhost:5181';
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'tests',
  // Journeys change the seeded data, and one journey may depend on what another left behind.
  fullyParallel: false,
  workers: 1,
  forbidOnly: ci,
  // A second try would meet what the first one left in the database, and would hide a test
  // that fails now and then.
  retries: 0,
  reporter: ci ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'staff', testMatch: 'staff/**/*.spec.ts', use: { baseURL: staff } },
    { name: 'portal', testMatch: 'portal/**/*.spec.ts', use: { baseURL: portal } },
  ],
});
