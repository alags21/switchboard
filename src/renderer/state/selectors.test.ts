// Selector specs written from docs/UI.md ("Selectors") and docs/ENGINES.md, before the implementation. Event streams
// come from the recorded fixtures (through the existing engine parsers) plus small hand-built arrays. Every expected
// value below was read off the fixture JSON by hand, never computed by a selector.
import { filesTouched, subagents, sessionStats, timeline } from './selectors';
import type { AnyEvent, EngineEvent, EngineId, RunEvent, SessionEvent } from '../../shared/events';
import claudeRunRaw from '../../../tests/fixtures/claude/run.jsonl?raw';
import claudeResumeRaw from '../../../tests/fixtures/claude/resume.jsonl?raw';
import codexRunRaw from '../../../tests/fixtures/codex/run.jsonl?raw';
import codexResumeRaw from '../../../tests/fixtures/codex/resume.jsonl?raw';
import qwenRunRaw from '../../../tests/fixtures/qwen/run.jsonl?raw';
import qwenResumeRaw from '../../../tests/fixtures/qwen/resume.jsonl?raw';

// ---------------------------------------------------------------------------------------------------------------
// Helpers

const CWD = 'C:\\work\\demo';
const CALC = 'C:\\work\\demo\\calc.py';
const TEST_CALC = 'C:\\work\\demo\\test_calc.py';
const T0 = 1_800_000_000_000;

// Tool ids in tests/fixtures/claude/run.jsonl
const AGENT_TOOL = 'toolu_01TZuDAj6oHaCizD8riZy38W';
const SUB_READ = 'toolu_01BXqDepDDnLLHUR63rsf7ez';
const SUB_HANDBACK = 'toolu_0125pg25kJr784HSbdmckCMa';
const MAIN_READ = 'toolu_01Fhv6fUSmga6VGftADUh9PW';
const MAIN_EDIT = 'toolu_01BnsFA66F4KNtSgLL6nXk9c';
const MAIN_SHELL = 'toolu_011c7dMhYvKAYxJ6hAUVZKb7';

// The engine parsers live in the main-process project, which tsconfig.web.json may not import (composite projects,
// TS6307). Vite's import.meta.glob loads them at test time without pulling them into the web type-check.
interface EngineParser {
  parse(obj: unknown): EngineEvent[];
}
type CreateParser = (opts?: { resumed?: boolean }) => EngineParser;
const parserModules = import.meta.glob<CreateParser>('../../main/engines/*/parser.ts', {
  eager: true,
  import: 'createParser',
});
const parserFor = (engine: EngineId): CreateParser => {
  const create = parserModules[`../../main/engines/${engine}/parser.ts`];
  if (!create) throw new Error(`no parser for ${engine}`);
  return create;
};
const claudeParser = parserFor('claude');
const codexParser = parserFor('codex');
const qwenParser = parserFor('qwen');

function parseRaw(raw: string, parser: EngineParser): EngineEvent[] {
  return raw
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => parser.parse(JSON.parse(l) as unknown));
}

type Exit = Extract<RunEvent, { type: 'run.exited' }>;

interface RunSpec {
  prompt: string;
  events: AnyEvent[];
  engine?: EngineId;
  /** null: the run has not ended (no run.exited). */
  exit?: Partial<Omit<Exit, 'type'>> | null;
}

/** Stamps runs like the session manager does: run.started, the run's events, run.exited; seq from 1, ts rising. */
function session(runs: RunSpec[]): SessionEvent[] {
  const out: SessionEvent[] = [];
  let seq = 0;
  let ts = T0;
  runs.forEach((r, i) => {
    const turn = i + 1;
    const push = (e: AnyEvent) => {
      seq += 1;
      ts += 10;
      out.push({ ...e, seq, ts, turn } as SessionEvent);
    };
    const engine = r.engine ?? 'claude';
    push({ type: 'run.started', engine, mode: 'direct', prompt: r.prompt, cwd: CWD, command: engine });
    r.events.forEach(push);
    if (r.exit !== null) push({ type: 'run.exited', status: 'ok', exitCode: 0, ...r.exit });
  });
  return out;
}

/** Stamps a hand-built list as is: seq = index + 1, ts = T0 + seq * 1000, turn given per event (default 1). */
function stamp(events: (AnyEvent & { turn?: number })[]): SessionEvent[] {
  return events.map((e, i) => ({ turn: 1, ...e, seq: i + 1, ts: T0 + (i + 1) * 1000 }) as SessionEvent);
}

const seqOf = (events: SessionEvent[], pred: (e: SessionEvent) => boolean): number => {
  const found = events.filter(pred);
  expect(found.length).toBeGreaterThan(0);
  return found.at(-1)!.seq;
};

/** True if some field of the item holds this value (UI.md does not name the payload fields of non-tool items). */
const holds = (item: object, value: unknown): boolean => Object.values(item).includes(value);

const PROMPT_1 = 'Fix the bug in calc.py so test_calc.py passes';
const PROMPT_2 = 'Now add a docstring';

const claudeRun = () => session([{ prompt: PROMPT_1, events: parseRaw(claudeRunRaw, claudeParser()) }]);
const claudeTwoTurns = () =>
  session([
    { prompt: PROMPT_1, events: parseRaw(claudeRunRaw, claudeParser()) },
    { prompt: PROMPT_2, events: parseRaw(claudeResumeRaw, claudeParser({ resumed: true })) },
  ]);
const codexRun = () => session([{ prompt: PROMPT_1, engine: 'codex', events: parseRaw(codexRunRaw, codexParser()) }]);
const codexTwoTurns = () =>
  session([
    { prompt: PROMPT_1, engine: 'codex', events: parseRaw(codexRunRaw, codexParser()) },
    { prompt: PROMPT_2, engine: 'codex', events: parseRaw(codexResumeRaw, codexParser({ resumed: true })) },
  ]);
const qwenRun = () => session([{ prompt: PROMPT_1, engine: 'qwen', events: parseRaw(qwenRunRaw, qwenParser()) }]);

// ---------------------------------------------------------------------------------------------------------------

describe('filesTouched', () => {
  it('aggregates the Claude run into one entry for calc.py: 2 reads (one by the subagent), 1 edit', () => {
    const events = claudeRun();
    const editSeq = seqOf(events, (e) => e.type === 'file.touched' && e.op === 'edit');
    expect(filesTouched(events)).toEqual([
      { path: CALC, reads: 2, edits: 1, writes: 0, deletes: 0, lastOp: 'edit', lastSeq: editSeq, byAgent: true },
    ]);
  });

  it('counts touches over several turns (Claude run + resume: the resume edits calc.py again)', () => {
    const events = claudeTwoTurns();
    const lastSeq = seqOf(events, (e) => e.type === 'file.touched' && e.turn === 2);
    expect(filesTouched(events)).toEqual([
      { path: CALC, reads: 2, edits: 2, writes: 0, deletes: 0, lastOp: 'edit', lastSeq, byAgent: true },
    ]);
  });

  it('lists the Qwen run newest first: calc.py (read, then edited) before test_calc.py (read)', () => {
    const events = qwenRun();
    const calcSeq = seqOf(events, (e) => e.type === 'file.touched' && e.path === CALC);
    const testSeq = seqOf(events, (e) => e.type === 'file.touched' && e.path === TEST_CALC);
    expect(calcSeq).toBeGreaterThan(testSeq);
    expect(filesTouched(events)).toEqual([
      { path: CALC, reads: 1, edits: 1, writes: 0, deletes: 0, lastOp: 'edit', lastSeq: calcSeq, byAgent: false },
      { path: TEST_CALC, reads: 1, edits: 0, writes: 0, deletes: 0, lastOp: 'read', lastSeq: testSeq, byAgent: false },
    ]);
  });

  it('takes the Codex file_change as one edit, not by an agent', () => {
    const events = codexRun();
    const seq = seqOf(events, (e) => e.type === 'file.touched');
    expect(filesTouched(events)).toEqual([
      { path: CALC, reads: 0, edits: 1, writes: 0, deletes: 0, lastOp: 'edit', lastSeq: seq, byAgent: false },
    ]);
  });

  it('merges Windows paths that differ only in case, keeps POSIX paths apart, sorts by lastSeq newest first', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: CWD, command: 'claude' }, // 1
      { type: 'file.touched', path: 'C:\\Proj\\A.ts', op: 'read' }, // 2
      { type: 'file.touched', path: 'c:\\proj\\a.ts', op: 'edit', agentId: 'sub1' }, // 3
      { type: 'file.touched', path: '/home/u/B.txt', op: 'write' }, // 4
      { type: 'file.touched', path: '/home/u/b.txt', op: 'delete' }, // 5
      { type: 'file.touched', path: 'C:\\PROJ\\A.TS', op: 'read' }, // 6
      { type: 'file.touched', path: '/home/u/B.txt', op: 'edit' }, // 7
      { type: 'file.touched', path: '/home/u/B.txt', op: 'write' }, // 8
    ]);
    const files = filesTouched(events);
    expect(files).toHaveLength(3);

    expect(files[0]).toMatchObject({ path: '/home/u/B.txt', reads: 0, edits: 1, writes: 2, deletes: 0 });
    expect(files[0]).toMatchObject({ lastOp: 'write', lastSeq: 8, byAgent: false });

    expect(files[1]!.path.toLowerCase()).toBe('c:\\proj\\a.ts');
    expect(files[1]).toMatchObject({ reads: 2, edits: 1, writes: 0, deletes: 0, lastOp: 'read', lastSeq: 6 });
    // One touch (seq 3) came from a subagent.
    expect(files[1]!.byAgent).toBe(true);

    expect(files[2]).toMatchObject({ path: '/home/u/b.txt', reads: 0, edits: 0, writes: 0, deletes: 1 });
    expect(files[2]).toMatchObject({ lastOp: 'delete', lastSeq: 5, byAgent: false });
  });

  it('ignores every event other than file.touched', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: CWD, command: 'claude' },
      { type: 'tool.started', toolId: 't1', name: 'Read', kind: 'read', summary: CALC },
      { type: 'tool.finished', toolId: 't1', ok: true },
      { type: 'run.exited', status: 'ok', exitCode: 0 },
    ]);
    expect(filesTouched(events)).toEqual([]);
    expect(filesTouched([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('subagents', () => {
  it('reports the Claude run subagent as done, with its latest progress and its two tool calls', () => {
    const events = claudeRun();
    const startedSeq = seqOf(events, (e) => e.type === 'subagent.started');
    // tool_use input has no subagent_type in this recording, so no agentType.
    const list = subagents(events);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      agentId: AGENT_TOOL,
      description: 'Read calc.py, report add()',
      state: 'done',
      // The two system/task_progress lines: "Reading calc.py", then "Read calc.py, report add()".
      progress: 'Read calc.py, report add()',
      // Read + SubagentHandback inside the subagent.
      toolCalls: 2,
      startedSeq,
    });
    expect(list[0]!.agentType).toBeUndefined();
  });

  it('has no subagents for runs without one (Codex, Qwen)', () => {
    expect(subagents(codexRun())).toEqual([]);
    expect(subagents(qwenRun())).toEqual([]);
  });

  it('tracks running / done / failed, latest progress, tool calls by agentId, in order of starting', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: CWD, command: 'claude' }, // 1
      { type: 'tool.started', toolId: 'a1', name: 'Agent', kind: 'agent', summary: 'first' }, // 2
      { type: 'subagent.started', agentId: 'a1', description: 'first', agentType: 'Explore' }, // 3
      { type: 'tool.started', toolId: 'a2', name: 'Agent', kind: 'agent', summary: 'second' }, // 4
      { type: 'subagent.started', agentId: 'a2', description: 'second' }, // 5
      { type: 'tool.started', toolId: 'a3', name: 'Task', kind: 'agent', summary: 'third' }, // 6
      { type: 'subagent.started', agentId: 'a3', description: 'third', agentType: 'general-purpose' }, // 7
      { type: 'subagent.progress', agentId: 'a1', text: 'step one' }, // 8
      { type: 'tool.started', toolId: 'x1', name: 'Read', kind: 'read', summary: 'f', agentId: 'a1' }, // 9
      { type: 'tool.finished', toolId: 'x1', ok: true, agentId: 'a1' }, // 10
      { type: 'tool.started', toolId: 'x2', name: 'Grep', kind: 'search', summary: 'g', agentId: 'a1' }, // 11
      { type: 'tool.started', toolId: 'x3', name: 'Bash', kind: 'bash', summary: 'ls', agentId: 'a2' }, // 12
      { type: 'subagent.progress', agentId: 'a1', text: 'step two' }, // 13
      { type: 'tool.finished', toolId: 'a2', ok: false }, // 14
      { type: 'subagent.finished', agentId: 'a2', ok: false }, // 15
      { type: 'tool.finished', toolId: 'a3', ok: true }, // 16
      { type: 'subagent.finished', agentId: 'a3', ok: true }, // 17
      { type: 'tool.started', toolId: 'm1', name: 'Read', kind: 'read', summary: 'main' }, // 18 (main agent)
    ]);
    expect(subagents(events)).toEqual([
      {
        agentId: 'a1',
        description: 'first',
        agentType: 'Explore',
        state: 'running',
        progress: 'step two',
        toolCalls: 2,
        startedSeq: 3,
      },
      expect.objectContaining({ agentId: 'a2', description: 'second', state: 'failed', toolCalls: 1, startedSeq: 5 }),
      expect.objectContaining({
        agentId: 'a3',
        description: 'third',
        agentType: 'general-purpose',
        state: 'done',
        toolCalls: 0,
        startedSeq: 7,
      }),
    ]);
    const list = subagents(events);
    expect(list[1]!.agentType).toBeUndefined();
    expect(list[1]!.progress).toBeUndefined();
    expect(list[2]!.progress).toBeUndefined();
  });

  it('marks a subagent failed when its run ended without subagent.finished, but not one started after that', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: CWD, command: 'claude' }, // 1
      { type: 'tool.started', toolId: 'a1', name: 'Agent', kind: 'agent', summary: 'cut off' }, // 2
      { type: 'subagent.started', agentId: 'a1', description: 'cut off' }, // 3
      { type: 'subagent.progress', agentId: 'a1', text: 'working' }, // 4
      { type: 'run.exited', status: 'cancelled', exitCode: null }, // 5
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'again', cwd: CWD, command: 'claude', turn: 2 },
      { type: 'tool.started', toolId: 'b1', name: 'Agent', kind: 'agent', summary: 'live', turn: 2 }, // 7
      { type: 'subagent.started', agentId: 'b1', description: 'live', turn: 2 }, // 8
    ]);
    expect(subagents(events)).toEqual([
      expect.objectContaining({ agentId: 'a1', state: 'failed', progress: 'working', startedSeq: 3 }),
      expect.objectContaining({ agentId: 'b1', state: 'running', startedSeq: 8 }),
    ]);
  });

  it('keeps a finished subagent done after its run exits', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'direct', prompt: 'p', cwd: CWD, command: 'claude' },
      { type: 'subagent.started', agentId: 'a1', description: 'd' },
      { type: 'subagent.finished', agentId: 'a1', ok: true },
      { type: 'run.exited', status: 'ok', exitCode: 0 },
    ]);
    expect(subagents(events)).toEqual([expect.objectContaining({ agentId: 'a1', state: 'done' })]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('sessionStats', () => {
  it('sums the Claude run (usage from model_usage_since_last_result, not cumulative)', () => {
    const events = claudeRun();
    const started = events.find((e) => e.type === 'run.started')!;
    const exited = events.find((e) => e.type === 'run.exited')!;
    const stats = sessionStats(events);
    expect(stats).toMatchObject({
      inputTokens: 12,
      outputTokens: 1122,
      cacheReadTokens: 163189,
      cacheWriteTokens: 61282,
      // Agent, Read, SubagentHandback (both in the subagent), Read, Edit, PowerShell
      toolCalls: 6,
      failedToolCalls: 0,
      turns: 1,
      durationMs: exited.ts - started.ts,
    });
    expect(stats.costUsd).toBeCloseTo(0.2166644, 7);
    // The latest of the two rate_limit_event lines (utilization 0.21, then 0.22).
    expect(stats.limits).toMatchObject({ window: 'five_hour', utilization: 0.22, resetsAt: 1798533000000 });
  });

  it('sums non-cumulative usage and cost across turns (Claude run + resume)', () => {
    const events = claudeTwoTurns();
    const stats = sessionStats(events);
    expect(stats).toMatchObject({
      inputTokens: 12 + 6,
      outputTokens: 1122 + 247,
      cacheReadTokens: 163189 + 84290,
      cacheWriteTokens: 61282 + 423,
      toolCalls: 6 + 1,
      failedToolCalls: 0,
      turns: 2,
    });
    // Per-turn costUSD from model_usage_since_last_result (0.012603), not the running total_cost_usd.
    expect(stats.costUsd).toBeCloseTo(0.2166644 + 0.012603, 7);
  });

  it('reads the Codex run (cumulative usage, no cost, no cache writes)', () => {
    const stats = sessionStats(codexRun());
    expect(stats).toMatchObject({
      inputTokens: 135055,
      outputTokens: 433,
      cacheReadTokens: 127788,
      cacheWriteTokens: 0,
      costUsd: 0,
      // item_1, item_2, item_3 (file_change), item_4
      toolCalls: 4,
      failedToolCalls: 0,
      turns: 1,
    });
    expect(stats.limits).toBeUndefined();
  });

  it('reads the Qwen run (not cumulative without resume, no cost)', () => {
    expect(sessionStats(qwenRun())).toMatchObject({
      inputTokens: 38064,
      outputTokens: 464,
      cacheReadTokens: 28487,
      costUsd: 0,
      toolCalls: 4,
      failedToolCalls: 0,
      turns: 1,
    });
  });

  it('takes only the last cumulative usage within a run, and adds it to non-cumulative usage of other runs', () => {
    const events = stamp([
      { type: 'run.started', engine: 'codex', mode: 'direct', prompt: 'p', cwd: CWD, command: 'codex' },
      { type: 'usage', inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cumulative: true },
      { type: 'usage', inputTokens: 150, outputTokens: 20, cacheReadTokens: 70, cumulative: true },
      { type: 'run.exited', status: 'ok', exitCode: 0 },
      { type: 'run.started', engine: 'codex', mode: 'direct', prompt: 'q', cwd: CWD, command: 'codex', turn: 2 },
      { type: 'usage', inputTokens: 5, outputTokens: 1, cumulative: false, turn: 2 },
      { type: 'usage', inputTokens: 7, outputTokens: 2, costUsd: 0.5, cumulative: false, turn: 2 },
      { type: 'run.exited', status: 'ok', exitCode: 0, turn: 2 },
    ]);
    const stats = sessionStats(events);
    expect(stats).toMatchObject({ inputTokens: 150 + 5 + 7, outputTokens: 20 + 1 + 2, cacheReadTokens: 70 });
    expect(stats.costUsd).toBeCloseTo(0.5, 9);
  });

  // UI.md: "take the last cumulative per run, sum across runs". Codex run.jsonl reports 135055 in and resume.jsonl
  // 195391 in, both cumulative, one per run.
  // A cumulative usage report is the engine session's running total, so it replaces everything before it: Codex's
  // resume reports 195391 input tokens, more than the first run's 135055, which it already includes.
  it('takes the latest cumulative usage as the session total (Codex run + resume)', () => {
    const stats = sessionStats(codexTwoTurns());
    expect(stats).toMatchObject({
      inputTokens: 195391,
      outputTokens: 636,
      cacheReadTokens: 187782,
      toolCalls: 4 + 2,
      turns: 2,
    });
  });

  // Qwen: the first turn reports its own usage (38064 in), the resumed turn the session total (69184 = 38064 + 31120).
  it('does not double count per-turn usage that a later cumulative total includes (Qwen run + resume)', () => {
    const stats = sessionStats(
      session([
        { prompt: PROMPT_1, engine: 'qwen', events: parseRaw(qwenRunRaw, qwenParser()) },
        { prompt: PROMPT_2, engine: 'qwen', events: parseRaw(qwenResumeRaw, qwenParser({ resumed: true })) },
      ]),
    );
    expect(stats).toMatchObject({ inputTokens: 69184, outputTokens: 762, cacheReadTokens: 56483, turns: 2 });
  });

  it('adds per-turn usage reported after the latest cumulative total', () => {
    const stats = sessionStats(
      stamp([
        { type: 'usage', inputTokens: 100, outputTokens: 10, cumulative: true },
        { type: 'usage', inputTokens: 150, outputTokens: 15, cumulative: true },
        { type: 'usage', inputTokens: 7, outputTokens: 1, cumulative: false },
      ]),
    );
    expect(stats).toMatchObject({ inputTokens: 157, outputTokens: 16 });
  });

  it('counts failed tool calls, turns, duration per run, and keeps the latest limits event', () => {
    const events: SessionEvent[] = [
      {
        type: 'run.started',
        engine: 'claude',
        mode: 'direct',
        prompt: 'p',
        cwd: CWD,
        command: 'c',
        seq: 1,
        ts: 1000,
        turn: 1,
      },
      { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'bash', summary: 'false', seq: 2, ts: 1100, turn: 1 },
      { type: 'tool.finished', toolId: 't1', ok: false, exitCode: 1, seq: 3, ts: 1200, turn: 1 },
      { type: 'tool.started', toolId: 't2', name: 'Read', kind: 'read', summary: 'f', seq: 4, ts: 1300, turn: 1 },
      { type: 'tool.finished', toolId: 't2', ok: true, seq: 5, ts: 1400, turn: 1 },
      { type: 'limits', window: 'five_hour', utilization: 0.5, resetsAt: 9000, seq: 6, ts: 1500, turn: 1 },
      { type: 'run.exited', status: 'error', exitCode: 1, seq: 7, ts: 4000, turn: 1 },
      {
        type: 'run.started',
        engine: 'claude',
        mode: 'direct',
        prompt: 'q',
        cwd: CWD,
        command: 'c',
        seq: 8,
        ts: 10_000,
        turn: 2,
      },
      { type: 'tool.started', toolId: 't1', name: 'Edit', kind: 'edit', summary: 'f', seq: 9, ts: 10_100, turn: 2 },
      { type: 'tool.finished', toolId: 't1', ok: false, seq: 10, ts: 10_200, turn: 2 },
      {
        type: 'tool.started',
        toolId: 's1',
        name: 'Grep',
        kind: 'search',
        summary: 'x',
        agentId: 'a',
        seq: 11,
        ts: 10_300,
        turn: 2,
      },
      { type: 'limits', window: 'seven_day', utilization: 0.1, seq: 12, ts: 10_400, turn: 2 },
      { type: 'run.exited', status: 'ok', exitCode: 0, seq: 13, ts: 12_500, turn: 2 },
    ];
    const stats = sessionStats(events);
    expect(stats).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      toolCalls: 4,
      failedToolCalls: 2,
      turns: 2,
      durationMs: 4000 - 1000 + (12_500 - 10_000),
    });
    expect(stats.limits).toMatchObject({ window: 'seven_day', utilization: 0.1 });
  });

  it('returns zeros for an empty session', () => {
    const stats = sessionStats([]);
    expect(stats).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      toolCalls: 0,
      failedToolCalls: 0,
      turns: 0,
      durationMs: 0,
    });
    expect(stats.limits).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------------------------

type Item = ReturnType<typeof timeline>[number];
/** The tool item shape from UI.md (intersected, so this works whether TimelineItem is a union or one interface). */
type ToolItem = Item & {
  kind: 'tool';
  toolId: string;
  name: string;
  toolKind: string;
  summary: string;
  status: 'running' | 'ok' | 'failed';
  exitCode?: number;
  output?: string;
  agentId?: string;
  children: Item[];
};
const tools = (items: Item[]) => items.filter((i): i is ToolItem => i.kind === 'tool');

describe('timeline', () => {
  it('turns the Claude run into prompt, four main tool calls, the answer and the exit', () => {
    const events = claudeRun();
    const items = timeline(events);
    // No thinking item: the recorded thinking block is empty. No items for session.started, limits, file.touched,
    // subagent.*, usage, turn.finished.
    expect(items.map((i) => i.kind)).toEqual(['prompt', 'tool', 'tool', 'tool', 'tool', 'message', 'exit']);
    expect(items.map((i) => i.turn)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    const seqs = items.map((i) => i.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);

    expect(items[0]!.seq).toBe(1);
    expect(holds(items[0]!, PROMPT_1)).toBe(true);

    const main = tools(items);
    expect(
      main.map(({ toolId, name, toolKind, summary, status }) => ({ toolId, name, toolKind, summary, status })),
    ).toEqual([
      { toolId: AGENT_TOOL, name: 'Agent', toolKind: 'agent', summary: 'Read calc.py, report add()', status: 'ok' },
      { toolId: MAIN_READ, name: 'Read', toolKind: 'read', summary: CALC, status: 'ok' },
      { toolId: MAIN_EDIT, name: 'Edit', toolKind: 'edit', summary: CALC, status: 'ok' },
      { toolId: MAIN_SHELL, name: 'PowerShell', toolKind: 'bash', summary: 'python -m pytest -q', status: 'ok' },
    ]);
    for (const t of main) expect(t.agentId).toBeUndefined();
    expect(main[0]!.seq).toBe(seqOf(events, (e) => e.type === 'tool.started' && e.toolId === AGENT_TOOL));
    expect(main[3]!.output).toContain('1 passed, 1 warning in 0.02s');
    expect(main[1]!.output).toContain('return a - b');
    expect(main[3]!.exitCode).toBeUndefined();

    const message = items[5]!;
    expect(
      Object.values(message).some((v) => typeof v === 'string' && v.includes('returned `a - b` instead of `a + b`')),
    ).toBe(true);
    expect(items[6]).toMatchObject({ kind: 'exit', status: 'ok' });
  });

  it("nests the subagent's tool calls under the Agent tool item", () => {
    const items = timeline(claudeRun());
    const agent = tools(items).find((t) => t.toolId === AGENT_TOOL)!;
    expect(agent.children.map((c) => c.kind)).toEqual(['tool', 'tool']);
    const kids = tools(agent.children);
    expect(
      kids.map(({ toolId, name, toolKind, status, agentId }) => ({ toolId, name, toolKind, status, agentId })),
    ).toEqual([
      { toolId: SUB_READ, name: 'Read', toolKind: 'read', status: 'ok', agentId: AGENT_TOOL },
      { toolId: SUB_HANDBACK, name: 'SubagentHandback', toolKind: 'other', status: 'ok', agentId: AGENT_TOOL },
    ]);
    expect(kids[0]!.summary).toBe(CALC);
    expect(kids[1]!.output).toContain('Report delivered to your caller.');
    expect(agent.output).toContain('agentId: a7064babe2dfd3398');
    // Subagent tool calls never show at the top level.
    expect(tools(items).some((t) => t.toolId === SUB_READ || t.toolId === SUB_HANDBACK)).toBe(false);
    for (const t of tools(items)) if (t.toolId !== AGENT_TOOL) expect(t.children).toEqual([]);
  });

  it('shows one prompt per turn, from run.started, with the turn number', () => {
    const items = timeline(claudeTwoTurns());
    const prompts = items.filter((i) => i.kind === 'prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts.map((p) => p.turn)).toEqual([1, 2]);
    expect(holds(prompts[0]!, PROMPT_1)).toBe(true);
    expect(holds(prompts[1]!, PROMPT_2)).toBe(true);
    expect(items.filter((i) => i.kind === 'exit').map((i) => i.turn)).toEqual([1, 2]);
    // Turn 2 (resume.jsonl): prompt, the docstring Edit, the answer, the exit.
    expect(items.filter((i) => i.turn === 2).map((i) => i.kind)).toEqual(['prompt', 'tool', 'message', 'exit']);
  });

  it('merges Codex tool calls per turn even though item ids restart at item_0 every run', () => {
    const items = timeline(codexTwoTurns());
    const t1 = tools(items).filter((t) => t.turn === 1);
    const t2 = tools(items).filter((t) => t.turn === 2);
    expect(t1.map((t) => [t.toolId, t.toolKind, t.status])).toEqual([
      ['item_1', 'bash', 'ok'],
      ['item_2', 'bash', 'ok'],
      ['item_3', 'edit', 'ok'],
      ['item_4', 'bash', 'ok'],
    ]);
    expect(t2.map((t) => [t.toolId, t.toolKind, t.status])).toEqual([
      ['item_1', 'bash', 'ok'],
      ['item_2', 'edit', 'ok'],
    ]);
    expect(t1[0]!.exitCode).toBe(0);
    expect(t1[0]!.output).toContain('test_calc.py');
    expect(t1[0]!.summary).toContain('rg --files');
    expect(t2[0]!.exitCode).toBe(0);
    expect(t2[0]!.summary).toContain("Get-Content calc.py'");
    expect(t2[0]!.output).toContain('return a + b');
    expect(t1[2]!.name).toBe('file_change');
    expect(t1[2]!.summary).toBe(CALC);
    expect(t1[3]!.output).toContain('1 passed');
    // Turn 1: prompt, the first agent_message, four tools, the final agent_message, the exit.
    expect(items.filter((i) => i.turn === 1).map((i) => i.kind)).toEqual([
      'prompt',
      'message',
      'tool',
      'tool',
      'tool',
      'tool',
      'message',
      'exit',
    ]);
  });

  it('shows Qwen thinking blocks as thinking items', () => {
    const items = timeline(qwenRun());
    expect(items.map((i) => i.kind)).toEqual([
      'prompt',
      'thinking',
      'tool',
      'tool',
      'thinking',
      'tool',
      'thinking',
      'tool',
      'thinking',
      'message',
      'exit',
    ]);
    expect(tools(items).map((t) => t.name)).toEqual(['read_file', 'read_file', 'edit', 'run_shell_command']);
  });

  it('builds every item kind from a hand-built run and hides the events that produce no items', () => {
    const events = stamp([
      { type: 'run.started', engine: 'claude', mode: 'auto', prompt: 'do it', cwd: CWD, command: 'claude' }, // 1
      { type: 'session.started', engineSessionId: 's1', model: 'm', cwd: CWD }, // 2
      { type: 'thinking', text: 'let me think' }, // 3
      { type: 'message', text: 'on it' }, // 4
      { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'bash', summary: 'make' }, // 5
      { type: 'tool.started', toolId: 't2', name: 'Agent', kind: 'agent', summary: 'look around' }, // 6
      { type: 'subagent.started', agentId: 't2', description: 'look around', agentType: 'Explore' }, // 7
      { type: 'message', text: 'child says hi', agentId: 't2' }, // 8
      { type: 'tool.started', toolId: 't3', name: 'Read', kind: 'read', summary: 'a.ts', agentId: 't2' }, // 9
      { type: 'file.touched', path: 'a.ts', op: 'read', toolId: 't3', agentId: 't2' }, // 10
      { type: 'tool.finished', toolId: 't3', ok: true, output: 'contents', agentId: 't2' }, // 11
      { type: 'subagent.progress', agentId: 't2', text: 'reading' }, // 12
      { type: 'tool.finished', toolId: 't1', ok: false, exitCode: 2, output: 'boom' }, // 13
      { type: 'subagent.finished', agentId: 't2', ok: true }, // 14
      { type: 'tool.finished', toolId: 't2', ok: true, output: 'report' }, // 15
      { type: 'usage', inputTokens: 1, outputTokens: 1, cumulative: false }, // 16
      { type: 'limits', window: 'five_hour', utilization: 0.3 }, // 17
      { type: 'diagnostic', level: 'warn', text: 'mcp warning' }, // 18
      { type: 'error', message: 'bad thing', fatal: false }, // 19
      { type: 'run.stalled', silentMs: 300_000 }, // 20
      { type: 'route.changed', backend: 'local', reason: 'cloud too slow' }, // 21
      { type: 'raw', data: { type: 'mystery' } }, // 22
      { type: 'turn.finished', ok: false, result: 'done' }, // 23
      { type: 'tool.started', toolId: 't4', name: 'Grep', kind: 'search', summary: 'needle' }, // 24
      { type: 'run.exited', status: 'error', exitCode: 1, message: 'exited with code 1' }, // 25
    ]);
    const items = timeline(events);
    expect(items.map((i) => [i.kind, i.seq])).toEqual([
      ['prompt', 1],
      ['thinking', 3],
      ['message', 4],
      ['tool', 5],
      ['tool', 6],
      ['diagnostic', 18],
      ['error', 19],
      ['stalled', 20],
      ['route', 21],
      ['tool', 24],
      ['exit', 25],
    ]);
    expect(items.every((i) => i.turn === 1)).toBe(true);
    expect(holds(items[0]!, 'do it')).toBe(true);
    expect(holds(items[1]!, 'let me think')).toBe(true);
    expect(holds(items[2]!, 'on it')).toBe(true);
    expect(holds(items[5]!, 'mcp warning')).toBe(true);
    expect(holds(items[6]!, 'bad thing')).toBe(true);
    expect(holds(items[7]!, 300_000)).toBe(true);
    expect(holds(items[8]!, 'local')).toBe(true);
    expect(holds(items[8]!, 'cloud too slow')).toBe(true);
    expect(items[10]).toMatchObject({ kind: 'exit', status: 'error' });

    const [bash, agent, grep] = tools(items);
    expect(bash).toMatchObject({
      kind: 'tool',
      toolId: 't1',
      name: 'Bash',
      toolKind: 'bash',
      summary: 'make',
      status: 'failed',
      exitCode: 2,
      output: 'boom',
      children: [],
    });
    expect(bash!.agentId).toBeUndefined();
    expect(agent).toMatchObject({ toolId: 't2', toolKind: 'agent', status: 'ok', output: 'report' });
    expect(agent!.children.map((c) => [c.kind, c.seq])).toEqual([
      ['message', 8],
      ['tool', 9],
    ]);
    expect(holds(agent!.children[0]!, 'child says hi')).toBe(true);
    expect(agent!.children[1]).toMatchObject({
      kind: 'tool',
      toolId: 't3',
      toolKind: 'read',
      status: 'ok',
      output: 'contents',
      agentId: 't2',
    });
    // Never finished: still running.
    expect(grep).toMatchObject({ toolId: 't4', status: 'running', children: [] });
    expect(grep!.output).toBeUndefined();
    expect(grep!.exitCode).toBeUndefined();
  });

  it('does not merge a tool.finished from another turn with the same toolId', () => {
    const events = stamp([
      { type: 'run.started', engine: 'codex', mode: 'direct', prompt: 'one', cwd: CWD, command: 'codex' }, // 1
      { type: 'tool.started', toolId: 'item_1', name: 'command_execution', kind: 'bash', summary: 'sleep' }, // 2
      { type: 'run.exited', status: 'cancelled', exitCode: null }, // 3
      { type: 'run.started', engine: 'codex', mode: 'direct', prompt: 'two', cwd: CWD, command: 'codex', turn: 2 },
      { type: 'tool.started', toolId: 'item_1', name: 'command_execution', kind: 'bash', summary: 'ls', turn: 2 },
      { type: 'tool.finished', toolId: 'item_1', ok: true, exitCode: 0, output: 'x', turn: 2 }, // 6
      { type: 'run.exited', status: 'ok', exitCode: 0, turn: 2 }, // 7
    ]);
    const items = timeline(events);
    expect(items.map((i) => [i.kind, i.turn])).toEqual([
      ['prompt', 1],
      ['tool', 1],
      ['exit', 1],
      ['prompt', 2],
      ['tool', 2],
      ['exit', 2],
    ]);
    const [first, second] = tools(items);
    expect(first).toMatchObject({ summary: 'sleep', status: 'running' });
    expect(first!.output).toBeUndefined();
    expect(second).toMatchObject({ summary: 'ls', status: 'ok', exitCode: 0, output: 'x' });
    expect(items[2]).toMatchObject({ kind: 'exit', status: 'cancelled' });
  });

  it('returns no items for an empty session', () => {
    expect(timeline([])).toEqual([]);
  });
});
