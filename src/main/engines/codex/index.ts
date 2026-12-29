import type { AuthStatus, EngineAdapter, PermissionLevel, RunRequest, SpawnSpec } from '../types';
import { createParser } from './parser';

const SANDBOX: Record<PermissionLevel, string[]> = {
  'read-only': ['-s', 'read-only'],
  'auto-edit': ['-s', 'workspace-write'],
  'full-auto': ['--dangerously-bypass-approvals-and-sandbox'],
};

export const codex: EngineAdapter = {
  id: 'codex',
  displayName: 'Codex',
  binary: 'codex',
  installHint: 'Install the Codex CLI: npm install -g @openai/codex',
  authStatusArgs: ['login', 'status'],
  loginArgs: ['login'],

  buildCommand(req: RunRequest, binaryPath: string): SpawnSpec {
    const model = req.model ? ['-m', req.model] : [];
    // `exec resume` keeps the original sandbox and directory; it accepts no -s/-C.
    const args = req.resumeId
      ? ['exec', 'resume', '--json', ...model, req.resumeId, '--', req.prompt]
      : [
          'exec',
          '--json',
          '--skip-git-repo-check',
          '-C',
          req.cwd,
          ...model,
          ...SANDBOX[req.permission],
          '--',
          req.prompt,
        ];
    return { command: binaryPath, args, cwd: req.cwd, env: {} };
  },

  createParser,

  parseAuthStatus(stdout: string, exitCode: number | null): AuthStatus {
    const text = stdout.trim();
    const m = /Logged in using (?:an? )?(.+?)(?:\s+-\s+.*)?$/im.exec(text);
    if (exitCode === 0 && m) {
      const method = /api key/i.test(m[1]!) ? 'API key' : m[1]!.trim();
      return { loggedIn: true, method };
    }
    return { loggedIn: false, detail: text || `exit code ${exitCode}` };
  },
};
