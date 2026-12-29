// End-to-end: the built app with fake engine CLIs (tests/fake-cli/fake-engine.mjs) replaying recorded fixtures.
// Uses the data-testids from docs/UI.md ("Stable test ids") and the E2E environment variables from its "E2E setup".
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE = join(__dirname, '..', 'fake-cli', 'fake-engine.mjs');
const FIX = join(__dirname, '..', 'fixtures');
const ENGINES = ['claude', 'codex', 'qwen'] as const;

/**
 * Writes an executable named like the engine that runs the fake engine (as in tests/integration/session-manager.test.ts).
 * It also answers the startup probes itself (`--version`, `claude auth status`, `codex login status`), so engine
 * detection sees an installed, signed-in CLI instead of replaying the fixture (or hanging with FAKE_HANG).
 */
function fakeBinary(dir: string, name: string): void {
  if (process.platform === 'win32') {
    writeFileSync(
      join(dir, `${name}.cmd`),
      [
        '@echo off',
        'if "%~1"=="--version" goto version',
        'if "%~1 %~2"=="auth status" goto auth',
        'if "%~1 %~2"=="login status" goto login',
        `"${process.execPath}" "${FAKE}" %*`,
        'exit /b %errorlevel%',
        ':version',
        'echo 9.9.9 (fake)',
        'exit /b 0',
        ':auth',
        'echo {"loggedIn":true,"authMethod":"claude.ai","email":"e2e@example.com"}',
        'exit /b 0',
        ':login',
        'echo Logged in using ChatGPT',
        'exit /b 0',
        '',
      ].join('\r\n'),
    );
    return;
  }
  const p = join(dir, name);
  writeFileSync(
    p,
    [
      '#!/bin/sh',
      'case "$1" in --version) echo "9.9.9 (fake)"; exit 0;; esac',
      'case "$1 $2" in',
      `  "auth status") echo '{"loggedIn":true,"authMethod":"claude.ai","email":"e2e@example.com"}'; exit 0;;`,
      '  "login status") echo "Logged in using ChatGPT"; exit 0;;',
      'esac',
      `exec "${process.execPath}" "${FAKE}" "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(p, 0o755);
}

let root: string;
let binDir: string;
let userData: string;
let project: string;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sb-e2e-'));
  binDir = join(root, 'bin');
  userData = join(root, 'user-data');
  project = join(root, 'project');
  for (const d of [binDir, userData, project]) mkdirSync(d);
  for (const id of ENGINES) fakeBinary(binDir, id);
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(env: Record<string, string> = {}, bin = binDir): Promise<Page> {
  app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      SWITCHBOARD_E2E: '1',
      SWITCHBOARD_USER_DATA: userData,
      SWITCHBOARD_BIN_DIR: bin,
      SWITCHBOARD_NO_ROUTER: '1',
      FAKE_FIXTURE: join(FIX, 'claude', 'run.jsonl'),
      FAKE_DELAY_MS: '10',
      ...env,
    },
  });
  return app.firstWindow();
}

const T = { timeout: 15_000 };
const byId = (page: Page, id: string) => page.getByTestId(id);

/** UI.md names the Dispatch screen but no test id for its navigation entry, so it is found by its label. */
async function openDispatch(page: Page): Promise<void> {
  await page.getByText('Dispatch', { exact: true }).first().click(T);
  await expect(byId(page, 'screen-dispatch')).toBeVisible(T);
}

async function dispatch(page: Page, prompt: string, engine: (typeof ENGINES)[number] = 'claude'): Promise<void> {
  await openDispatch(page);
  await byId(page, 'dispatch-prompt').fill(prompt);
  await byId(page, 'dispatch-cwd').fill(project);
  const card = page.locator(`[data-testid="engine-card"][data-engine="${engine}"]`);
  await card.click(T);
  await expect(card).toHaveAttribute('aria-pressed', 'true', T);
  await byId(page, 'btn-start').click();
  await expect(byId(page, 'screen-sessions')).toBeVisible(T);
}

test('dispatches a Claude task and shows its timeline, files, subagent and end state', async () => {
  const page = await launch();
  const prompt = 'Fix the bug in calc.py so test_calc.py passes';
  await dispatch(page, prompt);

  await expect(byId(page, 'session-row')).toHaveCount(1, T);
  const view = byId(page, 'session-view');
  await expect(view).toBeVisible(T);
  await expect(view).toContainText('Fix the bug in calc.py', T);

  const tl = byId(page, 'timeline');
  await expect(tl.getByTestId('tl-prompt')).toHaveCount(1, T);
  await expect(tl.getByTestId('tl-prompt')).toContainText(prompt);
  await expect(tl.locator('[data-testid="tl-tool"][data-kind="agent"]').first()).toBeVisible(T);
  await expect(tl.locator('[data-testid="tl-tool"][data-kind="edit"]').first()).toBeVisible(T);
  await expect(tl.getByTestId('tl-message').first()).toBeVisible(T);

  await expect(byId(page, 'session-status')).toHaveText('idle', T);
  await expect(tl.getByTestId('tl-exit')).toHaveAttribute('data-status', 'ok', T);

  const files = byId(page, 'panel-files');
  await expect(files.locator('[data-testid="file-row"][data-path$="calc.py"]')).toHaveCount(1, T);

  const subs = byId(page, 'panel-subagents').getByTestId('subagent-row');
  await expect(subs).toHaveCount(1, T);
  await expect(subs).toContainText('Read calc.py, report add()');
  await expect(subs).toContainText('done', T);
});

test('sends a follow-up turn from the composer', async () => {
  // partial.jsonl is a complete one-answer turn with a session id, so it works for both turns.
  const page = await launch({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl') });
  await dispatch(page, 'What is 2 + 2?');
  await expect(byId(page, 'session-status')).toHaveText('idle', T);

  const tl = byId(page, 'timeline');
  await expect(tl.getByTestId('tl-prompt')).toHaveCount(1, T);
  await byId(page, 'composer-input').fill('And 2 + 3?');
  await byId(page, 'btn-send').click(T);

  await expect(tl.getByTestId('tl-prompt')).toHaveCount(2, T);
  await expect(tl.getByTestId('tl-prompt').nth(1)).toContainText('And 2 + 3?');
  await expect(tl.getByTestId('tl-exit')).toHaveCount(2, T);
  await expect(byId(page, 'session-status')).toHaveText('idle', T);
  await expect(tl.getByTestId('tl-exit').nth(1)).toHaveAttribute('data-status', 'ok');
});

test('cancels a running task', async () => {
  const page = await launch({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl'), FAKE_HANG: '1' });
  await dispatch(page, 'Count to a million');
  await expect(byId(page, 'session-status')).toHaveText('running', T);

  await byId(page, 'btn-cancel').click(T);
  await expect(byId(page, 'session-status')).toHaveText('cancelled', T);
  await expect(byId(page, 'timeline').getByTestId('tl-exit')).toHaveAttribute('data-status', 'cancelled', T);
});

test('disables the engine card of a CLI that is not installed, with the reason', async () => {
  const partialBin = join(root, 'bin-no-codex');
  mkdirSync(partialBin);
  fakeBinary(partialBin, 'claude');
  fakeBinary(partialBin, 'qwen');
  const page = await launch({}, partialBin);
  await openDispatch(page);

  const codex = page.locator('[data-testid="engine-card"][data-engine="codex"]');
  await expect(codex).toBeVisible(T);
  await expect(codex).toBeDisabled(T);
  await expect(codex).toContainText(/install/i, T);
  await expect(page.locator('[data-testid="engine-card"][data-engine="claude"]')).toBeEnabled(T);
});

test('keeps a finished session after a restart and loads its timeline', async () => {
  let page = await launch({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl') });
  const prompt = 'What is 2 + 2?';
  await dispatch(page, prompt);
  await expect(byId(page, 'session-status')).toHaveText('idle', T);
  const row = byId(page, 'session-row');
  await expect(row).toHaveCount(1, T);
  const sessionId = await row.getAttribute('data-session-id');
  expect(sessionId).toBeTruthy();
  await app!.close();
  app = undefined;

  page = await launch({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl') });
  const again = page.locator(`[data-testid="session-row"][data-session-id="${sessionId}"]`);
  await expect(again).toBeVisible(T);
  await again.click();
  const tl = byId(page, 'timeline');
  await expect(tl.getByTestId('tl-prompt')).toContainText(prompt, T);
  await expect(tl.getByTestId('tl-message').first()).toContainText('Four', T);
  await expect(tl.getByTestId('tl-exit')).toHaveAttribute('data-status', 'ok', T);
  await expect(byId(page, 'session-status')).toHaveText('idle', T);
});
