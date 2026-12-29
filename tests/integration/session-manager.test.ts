// SessionManager with real processes: engine CLIs are replaced by a fake executable that replays recorded fixtures.
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager, type StartRequest } from '../../src/main/sessions/manager';
import { SessionStore, type SessionMeta } from '../../src/main/sessions/store';
import type { SessionEvent } from '../../src/shared/events';
import type { EngineId } from '../../src/shared/events';

const FAKE = join(__dirname, '..', 'fake-cli', 'fake-engine.mjs');
const FIX = join(__dirname, '..', 'fixtures');

/** Writes an executable named like the engine that runs the fake engine. */
function fakeBinary(dir: string, name: string): string {
  if (process.platform === 'win32') {
    const p = join(dir, `${name}.cmd`);
    writeFileSync(p, `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`);
    return p;
  }
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

interface Harness {
  mgr: SessionManager;
  events: Map<string, SessionEvent[]>;
  metas: SessionMeta[];
  dir: string;
  record: string;
  setEnv(env: Record<string, string>): void;
}

function harness(opts: { installed?: EngineId[]; stallMs?: number; autoUrl?: string | null } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sb-mgr-'));
  const bins = Object.fromEntries(
    (opts.installed ?? ['claude', 'codex', 'qwen']).map((id) => [id, fakeBinary(dir, id)]),
  );
  const events = new Map<string, SessionEvent[]>();
  const metas: SessionMeta[] = [];
  const record = join(dir, 'record.jsonl');
  let extraEnv: Record<string, string> = { FAKE_RECORD: record };
  const mgr = new SessionManager({
    store: new SessionStore(join(dir, 'sessions')),
    resolveBinary: (id) => bins[id] ?? null,
    extraEnv: () => extraEnv,
    autoEnv: () => (opts.autoUrl === null ? null : { ANTHROPIC_BASE_URL: opts.autoUrl ?? 'http://127.0.0.1:9999' }),
    stallMs: opts.stallMs ?? 60_000,
    onEvent: (id, e) => events.set(id, [...(events.get(id) ?? []), e]),
    onMeta: (m) => metas.push(m),
  });
  return { mgr, events, metas, dir, record, setEnv: (env) => (extraEnv = { FAKE_RECORD: record, ...env }) };
}

const req = (over: Partial<StartRequest> = {}): StartRequest => ({
  engine: 'claude',
  mode: 'direct',
  prompt: 'Fix the bug in calc.py so test_calc.py passes',
  cwd: tmpdir(),
  permission: 'auto-edit',
  ...over,
});

const recorded = (h: Harness) =>
  existsSync(h.record)
    ? readFileSync(h.record, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { args: string[]; env: { ANTHROPIC_BASE_URL: string | null } })
    : [];

describe('SessionManager', () => {
  it('runs a Claude fixture end to end: stamped events, engine session id, idle at the end', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'run.jsonl') });
    const meta = h.mgr.start(req());
    expect(meta.status).toBe('running');
    expect(meta.title).toBe('Fix the bug in calc.py so test_calc.py passes');
    const done = await h.mgr.waitForTurn(meta.id);
    expect(done.status).toBe('idle');
    // The session_id in the fixture's system/init line.
    expect(done.engineSessionId).toBe('d4b8eb07-c881-4baf-a01f-b8d7fa61b3e9');
    const evs = h.events.get(meta.id)!;
    expect(evs[0]).toMatchObject({ type: 'run.started', engine: 'claude', mode: 'direct', turn: 1 });
    expect(evs.at(-1)).toMatchObject({ type: 'run.exited', status: 'ok', exitCode: 0 });
    expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1));
    expect(evs.every((e) => e.turn === 1 && typeof e.ts === 'number')).toBe(true);
    expect(evs.some((e) => e.type === 'tool.started')).toBe(true);
    // Persisted too.
    expect(h.mgr.events(meta.id)).toHaveLength(evs.length);
  });

  it('assigns a session id to a new Claude conversation and resumes it on a follow-up turn', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'run.jsonl') });
    const meta = h.mgr.start(req());
    const first = await h.mgr.waitForTurn(meta.id);
    const newId = recorded(h)[0]!.args[recorded(h)[0]!.args.indexOf('--session-id') + 1];
    expect(newId).toMatch(/^[0-9a-f-]{36}$/);

    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'resume.jsonl') });
    h.mgr.followUp(meta.id, 'Now add a docstring');
    const second = await h.mgr.waitForTurn(meta.id);
    expect(second.turns).toBe(2);
    const args = recorded(h)[1]!.args;
    expect(args[args.indexOf('--resume') + 1]).toBe(first.engineSessionId);
    expect(args.at(-1)).toBe('Now add a docstring');
    expect(h.events.get(meta.id)!.filter((e) => e.turn === 2)[0]).toMatchObject({ type: 'run.started' });
  });

  it('refuses a follow-up while a turn is running', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'run.jsonl'), FAKE_HANG: '1' });
    const meta = h.mgr.start(req());
    expect(() => h.mgr.followUp(meta.id, 'more')).toThrow(/running/i);
    h.mgr.cancel(meta.id);
    await h.mgr.waitForTurn(meta.id);
  });

  it('turns non-JSON stdout and stderr into diagnostics', async () => {
    const h = harness();
    h.setEnv({
      FAKE_FIXTURE: join(FIX, 'codex', 'run.jsonl'),
      FAKE_NOISE: 'Reading additional input',
      FAKE_STDERR: 'mcp warning',
    });
    const meta = h.mgr.start(req({ engine: 'codex' }));
    await h.mgr.waitForTurn(meta.id);
    const diags = h.events.get(meta.id)!.filter((e) => e.type === 'diagnostic') as { text: string }[];
    expect(diags.map((d) => d.text)).toEqual(expect.arrayContaining(['Reading additional input', 'mcp warning']));
  });

  it('reports a non-zero exit without a result as an error with the stderr tail', async () => {
    const h = harness();
    h.setEnv({
      FAKE_FIXTURE: join(FIX, 'qwen', 'badresume.jsonl'),
      FAKE_STDERR: 'No saved session found',
      FAKE_EXIT: '1',
    });
    const meta = h.mgr.start(req({ engine: 'qwen' }));
    const done = await h.mgr.waitForTurn(meta.id);
    expect(done.status).toBe('error');
    expect(done.lastError).toContain('No saved session found');
    expect(h.events.get(meta.id)!.at(-1)).toMatchObject({ type: 'run.exited', status: 'error', exitCode: 1 });
  });

  it('cancel stops the process and marks the session cancelled', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl'), FAKE_HANG: '1' });
    const meta = h.mgr.start(req());
    await expect.poll(() => (h.events.get(meta.id) ?? []).some((e) => e.type === 'session.started')).toBe(true);
    h.mgr.cancel(meta.id);
    const done = await h.mgr.waitForTurn(meta.id);
    expect(done.status).toBe('cancelled');
    expect(h.events.get(meta.id)!.at(-1)).toMatchObject({ type: 'run.exited', status: 'cancelled' });
  });

  it('flags a silent run as stalled without killing it', async () => {
    const h = harness({ stallMs: 300 });
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl'), FAKE_HANG: '1' });
    const meta = h.mgr.start(req());
    await expect
      .poll(() => (h.events.get(meta.id) ?? []).some((e) => e.type === 'run.stalled'), { timeout: 5000 })
      .toBe(true);
    expect(h.mgr.get(meta.id)?.status).toBe('running');
    h.mgr.cancel(meta.id);
    await h.mgr.waitForTurn(meta.id);
  });

  it('runs local (qwen) sessions one at a time and queues the rest', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'qwen', 'run.jsonl'), FAKE_DELAY_MS: '20' });
    const a = h.mgr.start(req({ engine: 'qwen' }));
    const b = h.mgr.start(req({ engine: 'qwen' }));
    expect(a.status).toBe('running');
    expect(b.status).toBe('queued');
    await h.mgr.waitForTurn(a.id);
    const bDone = await h.mgr.waitForTurn(b.id);
    expect(bDone.status).toBe('idle');
    const bStart = h.events.get(b.id)!.find((e) => e.type === 'run.started')!.ts;
    const aEnd = h.events.get(a.id)!.find((e) => e.type === 'run.exited')!.ts;
    expect(bStart).toBeGreaterThanOrEqual(aEnd);
  });

  it('cloud sessions run in parallel', () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl'), FAKE_HANG: '1' });
    const a = h.mgr.start(req());
    const b = h.mgr.start(req({ engine: 'codex' }));
    expect([a.status, b.status]).toEqual(['running', 'running']);
    h.mgr.shutdown();
  });

  it('rejects a missing engine with its install hint, and a missing folder', () => {
    const h = harness({ installed: ['claude'] });
    expect(() => h.mgr.start(req({ engine: 'codex' }))).toThrow(/Install the Codex CLI/);
    expect(() => h.mgr.start(req({ cwd: join(tmpdir(), 'no-such-folder-xyz') }))).toThrow(/folder/i);
  });

  it('auto mode runs Claude Code through the router URL', async () => {
    const h = harness({ autoUrl: 'http://127.0.0.1:8095' });
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl') });
    const meta = h.mgr.start(req({ mode: 'auto' }));
    await h.mgr.waitForTurn(meta.id);
    expect(recorded(h)[0]!.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:8095');
    expect(h.events.get(meta.id)![0]).toMatchObject({ type: 'run.started', mode: 'auto' });
  });

  it('adds route changes to running Auto sessions only', async () => {
    const h = harness();
    h.setEnv({ FAKE_FIXTURE: join(FIX, 'claude', 'partial.jsonl'), FAKE_HANG: '1' });
    const auto = h.mgr.start(req({ mode: 'auto' }));
    const direct = h.mgr.start(req());
    h.mgr.routeChanged({ backend: 'local', reason: 'probe failed (no connection)' });
    expect(h.events.get(auto.id)!.filter((e) => e.type === 'route.changed')).toEqual([
      expect.objectContaining({ type: 'route.changed', backend: 'local', reason: 'probe failed (no connection)' }),
    ]);
    expect(h.events.get(direct.id)!.some((e) => e.type === 'route.changed')).toBe(false);
    h.mgr.shutdown();
    await h.mgr.waitForTurn(auto.id);
  });

  it('auto mode is only for Claude Code and needs the router', () => {
    expect(() => harness().mgr.start(req({ mode: 'auto', engine: 'codex' }))).toThrow(/Claude Code/);
    expect(() => harness({ autoUrl: null }).mgr.start(req({ mode: 'auto' }))).toThrow(/router/i);
  });
});
