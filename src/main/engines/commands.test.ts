// Command builders, written from docs/ENGINES.md before the implementation.
import { claude } from './claude';
import { codex } from './codex';
import { qwen } from './qwen';
import type { RunRequest } from './types';

const base: RunRequest = { prompt: 'Fix the bug', cwd: 'C:\\work\\demo', permission: 'auto-edit' };

describe('Claude Code command', () => {
  it('starts a new conversation with stream-json, no prompts, the given session id and the prompt last', () => {
    const spec = claude.buildCommand({ ...base, newSessionId: '11111111-2222-3333-4444-555555555555' }, 'claude');
    expect(spec.command).toBe('claude');
    expect(spec.cwd).toBe('C:\\work\\demo');
    expect(spec.args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-prompts',
      'none',
      '--permission-mode',
      'auto',
      '--session-id',
      '11111111-2222-3333-4444-555555555555',
      '--',
      'Fix the bug',
    ]);
  });

  it('resumes with --resume instead of --session-id', () => {
    const args = claude.buildCommand({ ...base, resumeId: 'abc', newSessionId: 'ignored' }, 'claude').args;
    expect(args).toContain('--resume');
    expect(args[args.indexOf('--resume') + 1]).toBe('abc');
    expect(args).not.toContain('--session-id');
  });

  it.each([
    ['read-only', 'plan'],
    ['auto-edit', 'auto'],
    ['full-auto', 'bypassPermissions'],
  ] as const)('maps %s to --permission-mode %s', (permission, mode) => {
    const args = claude.buildCommand({ ...base, permission }, 'claude').args;
    expect(args[args.indexOf('--permission-mode') + 1]).toBe(mode);
    expect(args[args.indexOf('--permission-prompts') + 1]).toBe('none');
  });

  it('passes a model and keeps a dash-leading prompt after --', () => {
    const args = claude.buildCommand({ ...base, model: 'opus', prompt: '-h is not a flag' }, '/bin/claude').args;
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
    expect(args.slice(-2)).toEqual(['--', '-h is not a flag']);
  });

  it('uses the resolved binary path', () => {
    expect(claude.buildCommand(base, 'C:\\Users\\user\\.local\\bin\\claude.exe').command).toBe(
      'C:\\Users\\user\\.local\\bin\\claude.exe',
    );
  });
});

describe('Codex command', () => {
  it('runs exec with JSON, the project directory, the sandbox and the prompt last', () => {
    const spec = codex.buildCommand(base, 'codex');
    expect(spec.args).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      'C:\\work\\demo',
      '-s',
      'workspace-write',
      '--',
      'Fix the bug',
    ]);
    expect(spec.cwd).toBe('C:\\work\\demo');
  });

  it.each([
    ['read-only', ['-s', 'read-only']],
    ['auto-edit', ['-s', 'workspace-write']],
    ['full-auto', ['--dangerously-bypass-approvals-and-sandbox']],
  ] as const)('maps %s to %j', (permission, flags) => {
    const args = codex.buildCommand({ ...base, permission }, 'codex').args;
    const promptAt = args.indexOf('--');
    expect(args.slice(promptAt - flags.length, promptAt)).toEqual(flags);
  });

  it('resumes with exec resume <id>, JSON on, prompt last', () => {
    const spec = codex.buildCommand({ ...base, resumeId: 'thread-1', model: 'gpt-x' }, 'codex');
    expect(spec.args.slice(0, 3)).toEqual(['exec', 'resume', '--json']);
    expect(spec.args).toContain('thread-1');
    expect(spec.args.slice(-2)).toEqual(['--', 'Fix the bug']);
    expect(spec.cwd).toBe('C:\\work\\demo');
  });

  it('passes a model with -m', () => {
    const args = codex.buildCommand({ ...base, model: 'gpt-x' }, 'codex').args;
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-x');
  });
});

describe('Qwen Code command', () => {
  it('runs with stream-json, the approval mode and the prompt as --prompt=', () => {
    const spec = qwen.buildCommand(base, 'qwen');
    expect(spec.args).toEqual(['-o', 'stream-json', '--approval-mode', 'auto-edit', '--prompt=Fix the bug']);
    expect(spec.cwd).toBe('C:\\work\\demo');
  });

  it.each([
    ['read-only', 'plan'],
    ['auto-edit', 'auto-edit'],
    ['full-auto', 'yolo'],
  ] as const)('maps %s to --approval-mode %s', (permission, mode) => {
    const args = qwen.buildCommand({ ...base, permission }, 'qwen').args;
    expect(args[args.indexOf('--approval-mode') + 1]).toBe(mode);
  });

  it('resumes with --resume and keeps a dash-leading prompt intact', () => {
    const args = qwen.buildCommand({ ...base, resumeId: 'sess-9', prompt: '-h test' }, 'qwen').args;
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-9');
    expect(args.at(-1)).toBe('--prompt=-h test');
  });
});

describe('auth status parsing', () => {
  it('reads claude auth status JSON', () => {
    const status = claude.parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        email: 'someone@example.com',
        loginExpiresAt: '2027-01-25T05:09:24.610Z',
      }),
      0,
    );
    expect(status).toEqual({
      loggedIn: true,
      method: 'Claude subscription',
      account: 'someone@example.com',
      expiresAt: Date.parse('2027-01-25T05:09:24.610Z'),
    });
  });

  it('treats unreadable claude output as logged out with the text as detail', () => {
    const status = claude.parseAuthStatus('command not found', 1);
    expect(status.loggedIn).toBe(false);
    expect(status.detail).toContain('command not found');
  });

  it('reads codex login status text', () => {
    expect(codex.parseAuthStatus('Logged in using ChatGPT\n', 0)).toEqual({ loggedIn: true, method: 'ChatGPT' });
    expect(codex.parseAuthStatus('Logged in using an API key - sk-...abc\n', 0)).toMatchObject({
      loggedIn: true,
      method: 'API key',
    });
    expect(codex.parseAuthStatus('Not logged in\n', 1).loggedIn).toBe(false);
  });

  it('qwen needs no login', () => {
    expect(qwen.parseAuthStatus('', 0)).toEqual({ loggedIn: true, method: 'local endpoint' });
  });
});
