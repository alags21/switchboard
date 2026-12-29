// Runs against the packaged app when E2E_EXE points at it (CI sets it after `electron-builder --dir`).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, _electron as electron } from '@playwright/test';

const exe = process.env.E2E_EXE;

test.skip(!exe, 'E2E_EXE is not set (no packaged app to test)');

test('the packaged app starts, shows its screens, and reports a version', async () => {
  const app = await electron.launch({
    executablePath: exe!,
    env: {
      ...process.env,
      SWITCHBOARD_USER_DATA: mkdtempSync(join(tmpdir(), 'sb-packaged-')),
      SWITCHBOARD_BIN_DIR: mkdtempSync(join(tmpdir(), 'sb-nobin-')),
      SWITCHBOARD_NO_ROUTER: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page).toHaveTitle('Switchboard');
    const info = await page.evaluate(() => window.switchboard.appInfo());
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
    for (const view of ['dispatch', 'metrics', 'settings', 'sessions']) {
      await page.getByTestId(`nav-${view}`).click();
      await expect(page.getByTestId(`screen-${view}`)).toBeVisible();
    }
    // No engines in the empty bin dir: every engine card in Dispatch is disabled.
    await page.getByTestId('nav-dispatch').click();
    for (const engine of ['claude', 'codex', 'qwen']) {
      await expect(page.locator(`[data-testid="engine-card"][data-engine="${engine}"]`)).toBeDisabled({
        timeout: 15_000,
      });
    }
  } finally {
    await app.close();
  }
});
