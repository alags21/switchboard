import { test, expect, _electron as electron } from '@playwright/test';

test('the app opens a secure window with the shell and a working preload API', async () => {
  const app = await electron.launch({ args: ['.'], env: { ...process.env, SWITCHBOARD_E2E: '1' } });
  try {
    const page = await app.firstWindow();
    await expect(page).toHaveTitle('Switchboard');
    await expect(page.getByRole('heading', { name: 'Switchboard' })).toBeVisible();

    const info = await page.evaluate(() => window.switchboard.appInfo());
    expect(info.name).toBe('Switchboard');
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);

    // The renderer must not have Node access.
    const hasRequire = await page.evaluate(() => typeof (globalThis as { require?: unknown }).require);
    expect(hasRequire).toBe('undefined');
  } finally {
    await app.close();
  }
});
