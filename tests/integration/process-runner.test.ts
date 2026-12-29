// ProcessRunner against real child processes.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess, isAlive } from '../../src/main/process/runner';

const FAKE = join(__dirname, '..', 'fake-cli');
const node = process.execPath;

function collect() {
  const lines: string[] = [];
  const stderr: string[] = [];
  return { lines, stderr, onLine: (l: string) => lines.push(l), onStderr: (l: string) => stderr.push(l) };
}

const HOSTILE = [
  'plain',
  'has spaces',
  'quote " inside',
  "single ' quote",
  'amp & pipe | caret ^ percent %PATH% bang !x!',
  'lt < gt > parens ( )',
  'unicode é→✓ 日本',
  'line one\nline two',
  '-h starts with a dash',
  'trailing backslash \\',
  '',
];

describe('runProcess', () => {
  it('streams stdout lines, closes stdin, sets cwd and reports the exit code', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-run-'));
    const c = collect();
    const run = runProcess(
      { command: node, args: [join(FAKE, 'echo-args.mjs'), 'a', 'b c'], cwd: dir, env: { FAKE_EXIT: '7' } },
      c,
    );
    const result = await run.done;
    expect(result.exitCode).toBe(7);
    const objs = c.lines.map((l) => JSON.parse(l));
    expect(objs[0]).toEqual({ type: 'args', args: ['a', 'b c'] });
    expect(objs.find((o) => o.type === 'cwd').cwd.toLowerCase()).toBe(dir.toLowerCase());
    expect(objs.find((o) => o.type === 'stdin')).toEqual({ type: 'stdin', closed: true, data: '' });
    expect(c.stderr).toContain('a diagnostic on stderr');
  });

  it('passes hostile arguments through unchanged to a node script', async () => {
    const c = collect();
    await runProcess({ command: node, args: [join(FAKE, 'echo-args.mjs'), ...HOSTILE], cwd: tmpdir(), env: {} }, c)
      .done;
    expect(JSON.parse(c.lines[0]!).args).toEqual(HOSTILE);
  });

  it.runIf(process.platform === 'win32')('runs a .cmd shim (like npm CLIs) with hostile arguments intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-cmd-'));
    const shim = join(dir, 'fake tool.cmd');
    writeFileSync(shim, `@echo off\r\n"${node}" "${join(FAKE, 'echo-args.mjs')}" %*\r\n`);
    const c = collect();
    const result = await runProcess(
      { command: shim, args: HOSTILE.filter((a) => !a.includes('\n')), cwd: dir, env: {} },
      c,
    ).done;
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(c.lines[0]!).args).toEqual(HOSTILE.filter((a) => !a.includes('\n')));
  });

  it('cancel kills the whole process tree and reports cancelled', async () => {
    const c = collect();
    const run = runProcess({ command: node, args: [join(FAKE, 'spawn-grandchild.mjs')], cwd: tmpdir(), env: {} }, c);
    await expect.poll(() => c.lines.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const { parent, grandchild } = JSON.parse(c.lines[0]!);
    expect(isAlive(grandchild)).toBe(true);
    run.cancel();
    const result = await run.done;
    expect(result.cancelled).toBe(true);
    await expect.poll(() => isAlive(parent) || isAlive(grandchild), { timeout: 10_000 }).toBe(false);
  });

  it('reports a missing executable as an error instead of throwing', async () => {
    const result = await runProcess(
      { command: join(tmpdir(), 'definitely-missing-tool.exe'), args: [], cwd: tmpdir(), env: {} },
      collect(),
    ).done;
    expect(result.exitCode).toBeNull();
    expect(result.error).toBeTruthy();
  });

  it('calls onSilence when the process prints nothing for the given time', async () => {
    const c = collect();
    let silentMs = 0;
    const run = runProcess(
      { command: node, args: ['-e', 'setTimeout(() => {}, 3000)'], cwd: tmpdir(), env: {} },
      { ...c, silenceMs: 500, onSilence: (ms) => (silentMs = ms) },
    );
    await expect.poll(() => silentMs, { timeout: 5000 }).toBeGreaterThanOrEqual(500);
    run.cancel();
    await run.done;
  });
});
