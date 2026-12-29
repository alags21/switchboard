import { defineConfig } from '@playwright/test';

// E2E tests launch the built app (npm run build first); see tests/e2e/.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
});
