import { test, expect, _electron as electron } from '@playwright/test';

test('the app opens a secure window with the shell and a working preload API', async () => {
  const app = await electron.launch({ args: ['.'], env: { ...process.env, SWITCHBOARD_E2E: '1' } });
  try {
    const window = await app.firstWindow();
    await expect(window).toHaveTitle('Switchboard');
    await expect(window.getByRole('heading', { name: 'Switchboard' })).toBeVisible();

    const info = await window.evaluate(() => window.switchboard.appInfo());
    expect(info.name).toBe('Switchboard');
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);

    // The renderer must not have Node access.
    const hasRequire = await window.evaluate(() => typeof (globalThis as { require?: unknown }).require);
    expect(hasRequire).toBe('undefined');
  } finally {
    await app.close();
  }
});
