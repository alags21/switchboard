import type { AuthStatus, EngineAdapter, PermissionLevel, RunRequest, SpawnSpec } from '../types';
import { createParser } from './parser';

const PERMISSION_MODE: Record<PermissionLevel, string> = {
  'read-only': 'plan',
  'auto-edit': 'auto',
  'full-auto': 'bypassPermissions',
};

const AUTH_METHODS: Record<string, string> = { 'claude.ai': 'Claude subscription', console: 'Anthropic Console' };

export const claude: EngineAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  binary: 'claude',
  installHint: 'Install Claude Code: https://docs.claude.com/en/docs/claude-code/setup',
  authStatusArgs: ['auth', 'status'],
  loginArgs: ['auth', 'login'],

  buildCommand(req: RunRequest, binaryPath: string): SpawnSpec {
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-prompts',
      'none',
      '--permission-mode',
      PERMISSION_MODE[req.permission],
    ];
    if (req.resumeId) args.push('--resume', req.resumeId);
    else if (req.newSessionId) args.push('--session-id', req.newSessionId);
    if (req.model) args.push('--model', req.model);
    args.push('--', req.prompt);
    return { command: binaryPath, args, cwd: req.cwd, env: {} };
  },

  createParser,

  parseAuthStatus(stdout: string, exitCode: number | null): AuthStatus {
    try {
      const j = JSON.parse(stdout) as Record<string, unknown>;
      if (typeof j.loggedIn !== 'boolean') throw new Error('no loggedIn');
      const expires = typeof j.loginExpiresAt === 'string' ? Date.parse(j.loginExpiresAt) : NaN;
      return {
        loggedIn: j.loggedIn,
        ...(typeof j.authMethod === 'string' ? { method: AUTH_METHODS[j.authMethod] ?? j.authMethod } : {}),
        ...(typeof j.email === 'string' ? { account: j.email } : {}),
        ...(Number.isFinite(expires) ? { expiresAt: expires } : {}),
      };
    } catch {
      return { loggedIn: false, detail: stdout.trim() || `exit code ${exitCode}` };
    }
  },
};
