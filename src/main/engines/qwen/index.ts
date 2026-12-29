import type { AuthStatus, EngineAdapter, PermissionLevel, RunRequest, SpawnSpec } from '../types';
import { createParser } from './parser';

const APPROVAL_MODE: Record<PermissionLevel, string> = {
  'read-only': 'plan',
  'auto-edit': 'auto-edit',
  'full-auto': 'yolo',
};

export const qwen: EngineAdapter = {
  id: 'qwen',
  displayName: 'Local (Qwen Code)',
  binary: 'qwen',
  installHint: 'Install Qwen Code: npm install -g @qwen-code/qwen-code',
  authStatusArgs: [],
  loginArgs: [],

  buildCommand(req: RunRequest, binaryPath: string): SpawnSpec {
    const args = ['-o', 'stream-json', '--approval-mode', APPROVAL_MODE[req.permission]];
    if (req.model) args.push('-m', req.model);
    if (req.resumeId) args.push('--resume', req.resumeId);
    // Qwen rejects a prompt after `--`; `--prompt=` keeps a prompt starting with "-" from being read as a flag.
    args.push(`--prompt=${req.prompt}`);
    return { command: binaryPath, args, cwd: req.cwd, env: {} };
  },

  createParser,

  parseAuthStatus(): AuthStatus {
    return { loggedIn: true, method: 'local endpoint' };
  },
};
