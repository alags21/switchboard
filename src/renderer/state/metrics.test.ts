import type { SessionEvent } from '@shared/events';
import type { SessionMeta } from '@shared/sessions';
import { byEngine, routeSwitches } from './metrics';

const meta = (id: string, over: Partial<SessionMeta>): SessionMeta => ({
  id,
  title: `Task ${id}`,
  engine: 'claude',
  mode: 'direct',
  cwd: 'C:\\work',
  permission: 'auto-edit',
  status: 'idle',
  createdAt: 0,
  updatedAt: 0,
  turns: 1,
  ...over,
});

let seq = 0;
const ev = (e: Record<string, unknown>, ts: number): SessionEvent =>
  ({ ...e, seq: ++seq, ts, turn: 1 }) as SessionEvent;

const run = (ts: number, durationMs: number, usage: Record<string, unknown>): SessionEvent[] => [
  ev({ type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: 'C:\\work', command: 'c' }, ts),
  ev({ type: 'tool.started', toolId: 't', name: 'Read', kind: 'read', summary: 'f' }, ts + 1),
  ev({ type: 'usage', cumulative: false, ...usage }, ts + 2),
  ev({ type: 'run.exited', status: 'ok', exitCode: 0 }, ts + durationMs),
];

describe('byEngine', () => {
  it('groups session totals by engine, with Auto separate from direct Claude Code', () => {
    const sessions = [
      meta('a', { engine: 'claude' }),
      meta('b', { engine: 'claude', mode: 'auto' }),
      meta('c', { engine: 'qwen' }),
      meta('d', { engine: 'claude' }),
    ];
    const events = {
      a: run(1000, 5000, { inputTokens: 100, outputTokens: 10, costUsd: 0.5 }),
      b: run(1000, 2000, { inputTokens: 7, outputTokens: 3 }),
      c: run(1000, 60_000, { inputTokens: 1000, outputTokens: 400 }),
      d: run(1000, 1000, { inputTokens: 50, outputTokens: 5, costUsd: 0.25 }),
    };
    const rows = byEngine(sessions, events);
    expect(rows).toEqual([
      {
        key: 'claude',
        sessions: 2,
        turns: 2,
        inputTokens: 150,
        outputTokens: 15,
        costUsd: 0.75,
        durationMs: 6000,
        toolCalls: 2,
      },
      {
        key: 'auto',
        sessions: 1,
        turns: 1,
        inputTokens: 7,
        outputTokens: 3,
        costUsd: 0,
        durationMs: 2000,
        toolCalls: 1,
      },
      {
        key: 'qwen',
        sessions: 1,
        turns: 1,
        inputTokens: 1000,
        outputTokens: 400,
        costUsd: 0,
        durationMs: 60_000,
        toolCalls: 1,
      },
    ]);
  });

  it('counts sessions whose events are not loaded, with zero totals', () => {
    expect(byEngine([meta('x', { engine: 'codex' })], {})).toEqual([
      { key: 'codex', sessions: 1, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, toolCalls: 0 },
    ]);
  });
});

describe('routeSwitches', () => {
  it('lists route changes from all sessions, newest first, with the session title', () => {
    const sessions = [meta('a', { mode: 'auto' }), meta('b', { mode: 'auto' })];
    const events = {
      a: [ev({ type: 'route.changed', backend: 'local', reason: 'probe failed (no connection)' }, 100)],
      b: [
        ev({ type: 'route.changed', backend: 'local', reason: 'stream broke (aborted)' }, 50),
        ev({ type: 'route.changed', backend: 'cloud', reason: 'connection back (120 ms)' }, 300),
      ],
    };
    expect(routeSwitches(sessions, events)).toEqual([
      { ts: 300, backend: 'cloud', reason: 'connection back (120 ms)', sessionId: 'b', title: 'Task b' },
      { ts: 100, backend: 'local', reason: 'probe failed (no connection)', sessionId: 'a', title: 'Task a' },
      { ts: 50, backend: 'local', reason: 'stream broke (aborted)', sessionId: 'b', title: 'Task b' },
    ]);
  });
});
