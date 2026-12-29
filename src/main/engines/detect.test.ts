import { detectEngine, type Exec } from './detect';
import { claude } from './claude';
import { codex } from './codex';
import { qwen } from './qwen';

/** A fake exec that answers by argument list. */
const fakeExec =
  (answers: Record<string, { stdout: string; exitCode: number | null }>): Exec =>
  async (_cmd, args) =>
    answers[args.join(' ')] ?? { stdout: '', exitCode: 1 };

describe('detectEngine', () => {
  it('reports a missing CLI with the install hint', async () => {
    const info = await detectEngine(claude, { resolve: () => null, exec: fakeExec({}) });
    expect(info).toEqual({ id: 'claude', installed: false, installHint: claude.installHint });
  });

  it('reports path, version and sign-in status for Claude Code', async () => {
    const info = await detectEngine(claude, {
      resolve: () => 'C:\\Users\\user\\.local\\bin\\claude.exe',
      exec: fakeExec({
        '--version': { stdout: '2.1.358 (Claude Code)\n', exitCode: 0 },
        'auth status': {
          stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b.c' }),
          exitCode: 0,
        },
      }),
    });
    expect(info).toEqual({
      id: 'claude',
      installed: true,
      path: 'C:\\Users\\user\\.local\\bin\\claude.exe',
      version: '2.1.358',
      auth: { loggedIn: true, method: 'Claude subscription', account: 'a@b.c' },
    });
  });

  it('reads codex version and a signed-out status', async () => {
    const info = await detectEngine(codex, {
      resolve: () => 'codex.cmd',
      exec: fakeExec({
        '--version': { stdout: 'codex-cli 0.162.1\n', exitCode: 0 },
        'login status': { stdout: 'Not logged in\n', exitCode: 1 },
      }),
    });
    expect(info.installed).toBe(true);
    expect(info.version).toBe('0.162.1');
    expect(info.auth?.loggedIn).toBe(false);
  });

  it('does not run an auth command for engines without login', async () => {
    const calls: string[] = [];
    const info = await detectEngine(qwen, {
      resolve: () => 'qwen.cmd',
      exec: async (_c, args) => {
        calls.push(args.join(' '));
        return { stdout: '0.33.1\n', exitCode: 0 };
      },
    });
    expect(calls).toEqual(['--version']);
    expect(info.auth).toEqual({ loggedIn: true, method: 'local endpoint' });
  });

  it('survives a CLI that fails to report its version', async () => {
    const info = await detectEngine(codex, {
      resolve: () => 'codex.cmd',
      exec: async () => {
        throw new Error('spawn failed');
      },
    });
    expect(info.installed).toBe(true);
    expect(info.version).toBeUndefined();
    expect(info.auth?.loggedIn).toBe(false);
  });
});
