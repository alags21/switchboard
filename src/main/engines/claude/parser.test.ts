import { createParser } from './parser';
import { fixtureObjects, ofType, parseFixture } from '../../../../tests/helpers/fixtures';
import { truncateOutput, type EngineEvent } from '../../../shared/events';

const parse = (name: string) => parseFixture('claude', name, () => createParser());

const CWD = 'C:\\work\\demo';
const CALC = 'C:\\work\\demo\\calc.py';

const AGENT_TOOL = 'toolu_01TZuDAj6oHaCizD8riZy38W';
const SUB_READ = 'toolu_01BXqDepDDnLLHUR63rsf7ez';
const SUB_HANDBACK = 'toolu_0125pg25kJr784HSbdmckCMa';
const MAIN_READ = 'toolu_01Fhv6fUSmga6VGftADUh9PW';
const MAIN_EDIT = 'toolu_01BnsFA66F4KNtSgLL6nXk9c';
const MAIN_SHELL = 'toolu_011c7dMhYvKAYxJ6hAUVZKb7';

function indexOfEvent(events: EngineEvent[], type: EngineEvent['type'], toolId: string): number {
  return events.findIndex((e) => e.type === type && 'toolId' in e && e.toolId === toolId);
}

function assistant(content: unknown[], parent: string | null = null) {
  return { type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: parent, session_id: 's1' };
}

function user(content: unknown[], parent: string | null = null) {
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: parent, session_id: 's1' };
}

describe('claude parser: run.jsonl (subagent, read, edit, shell)', () => {
  const events = parse('run.jsonl');

  it('emits session.started from system/init', () => {
    expect(ofType(events, 'session.started')).toEqual([
      expect.objectContaining({
        engineSessionId: 'd4b8eb07-c881-4baf-a01f-b8d7fa61b3e9',
        model: 'claude-sonnet-5-6',
        cwd: CWD,
      }),
    ]);
    expect(events[0]?.type).toBe('session.started');
  });

  it('emits tool.started for every tool_use, in order, with name, kind and summary', () => {
    const started = ofType(events, 'tool.started').map(({ toolId, name, kind, summary }) => ({
      toolId,
      name,
      kind,
      summary,
    }));
    expect(started).toEqual([
      { toolId: AGENT_TOOL, name: 'Agent', kind: 'agent', summary: 'Read calc.py, report add()' },
      { toolId: SUB_READ, name: 'Read', kind: 'read', summary: CALC },
      { toolId: SUB_HANDBACK, name: 'SubagentHandback', kind: 'other', summary: 'SubagentHandback' },
      { toolId: MAIN_READ, name: 'Read', kind: 'read', summary: CALC },
      { toolId: MAIN_EDIT, name: 'Edit', kind: 'edit', summary: CALC },
      { toolId: MAIN_SHELL, name: 'PowerShell', kind: 'bash', summary: 'python -m pytest -q' },
    ]);
  });

  it('emits file.touched for read and edit tools only, with path, op and toolId', () => {
    expect(ofType(events, 'file.touched').map(({ path, op, toolId }) => ({ path, op, toolId }))).toEqual([
      { path: CALC, op: 'read', toolId: SUB_READ },
      { path: CALC, op: 'read', toolId: MAIN_READ },
      { path: CALC, op: 'edit', toolId: MAIN_EDIT },
    ]);
  });

  it('places each file.touched right after its tool.started', () => {
    for (const toolId of [SUB_READ, MAIN_READ, MAIN_EDIT]) {
      const i = indexOfEvent(events, 'tool.started', toolId);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(events[i + 1]).toMatchObject({ type: 'file.touched', toolId });
    }
  });

  it('emits one tool.finished per tool_result, all ok, with the result text as output', () => {
    const finished = ofType(events, 'tool.finished');
    expect(finished.map((e) => e.toolId)).toEqual([
      SUB_READ,
      SUB_HANDBACK,
      AGENT_TOOL,
      MAIN_READ,
      MAIN_EDIT,
      MAIN_SHELL,
    ]);
    expect(finished.every((e) => e.ok)).toBe(true);

    const byId = (id: string) => finished.find((e) => e.toolId === id)!;
    expect(byId(MAIN_READ).output).toContain('return a - b');
    expect(byId(MAIN_EDIT).output).toContain('has been updated successfully');
    expect(byId(MAIN_SHELL).output).toContain('1 passed, 1 warning in 0.02s');
    // tool_result content given as an array of text blocks
    expect(byId(SUB_HANDBACK).output).toContain('Report delivered to your caller.');
    expect(byId(AGENT_TOOL).output).toContain('agentId: a7064babe2dfd3398');
  });

  it('emits subagent.started right after the Agent tool.started', () => {
    expect(ofType(events, 'subagent.started')).toEqual([
      {
        type: 'subagent.started',
        agentId: AGENT_TOOL,
        description: 'Read calc.py, report add()',
        agentType: undefined,
      },
    ]);
    const i = indexOfEvent(events, 'tool.started', AGENT_TOOL);
    expect(events[i + 1]).toMatchObject({ type: 'subagent.started', agentId: AGENT_TOOL });
  });

  it('emits subagent.progress from system/task_progress', () => {
    expect(ofType(events, 'subagent.progress')).toEqual([
      { type: 'subagent.progress', agentId: AGENT_TOOL, text: 'Reading calc.py' },
      { type: 'subagent.progress', agentId: AGENT_TOOL, text: 'Read calc.py, report add()' },
    ]);
  });

  it('emits subagent.finished once, right after the Agent tool.finished', () => {
    expect(ofType(events, 'subagent.finished')).toEqual([{ type: 'subagent.finished', agentId: AGENT_TOOL, ok: true }]);
    const i = indexOfEvent(events, 'tool.finished', AGENT_TOOL);
    expect(events[i + 1]).toMatchObject({ type: 'subagent.finished', agentId: AGENT_TOOL });
  });

  it("tags the subagent's own tool events with agentId and leaves main-agent events untagged", () => {
    const tagged = events.filter(
      (e) => (e.type === 'tool.started' || e.type === 'tool.finished' || e.type === 'file.touched') && e.agentId,
    );
    expect(tagged.length).toBe(5);
    for (const e of tagged) expect(e).toMatchObject({ agentId: AGENT_TOOL });
    expect(tagged.map((e) => ('toolId' in e ? e.toolId : undefined))).toEqual([
      SUB_READ,
      SUB_READ,
      SUB_READ,
      SUB_HANDBACK,
      SUB_HANDBACK,
    ]);

    for (const id of [AGENT_TOOL, MAIN_READ, MAIN_EDIT, MAIN_SHELL]) {
      const started = ofType(events, 'tool.started').find((e) => e.toolId === id)!;
      expect(started.agentId).toBeUndefined();
    }
  });

  it('emits the final assistant text as one message', () => {
    const messages = ofType(events, 'message');
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe(
      '`add()` returned `a - b` instead of `a + b` (the subagent reported this). I fixed it in `calc.py`, and ' +
        '`python -m pytest -q` now gives 1 passed. The one warning comes from the installed `anyio` pytest plugin, ' +
        'not your code.',
    );
    expect(messages[0]?.agentId).toBeUndefined();
  });

  it('emits no thinking event for the empty (redacted) thinking blocks', () => {
    expect(ofType(events, 'thinking')).toEqual([]);
  });

  it('emits limits from each rate_limit_event', () => {
    expect(ofType(events, 'limits')).toEqual([
      { type: 'limits', window: 'five_hour', utilization: 0.21, resetsAt: 1798533000000, status: 'allowed' },
      { type: 'limits', window: 'five_hour', utilization: 0.22, resetsAt: 1798533000000, status: 'allowed' },
    ]);
  });

  // Usage comes from model_usage_since_last_result (this turn, all models, subagents included), not result.usage
  // (8 / 763 here, which leaves out the Explore subagent's tokens).
  it('emits usage (not cumulative) then turn.finished from the result line, as the last two events', () => {
    expect(ofType(events, 'usage')).toEqual([
      {
        type: 'usage',
        inputTokens: 12,
        outputTokens: 1122,
        cacheReadTokens: 163189,
        cacheWriteTokens: 61282,
        costUsd: 0.21666440000000003,
        cumulative: false,
      },
    ]);
    const finished = ofType(events, 'turn.finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ ok: true, durationMs: 13005, numTurns: 5 });
    expect(finished[0]?.result).toContain('`add()` returned `a - b` instead of `a + b`');
    expect(events.slice(-2).map((e) => e.type)).toEqual(['usage', 'turn.finished']);
  });

  it('produces nothing for commands_changed, thinking_tokens and task_started/updated/notification', () => {
    expect(ofType(events, 'raw')).toEqual([]);
    expect(ofType(events, 'diagnostic')).toEqual([]);
  });

  it('produces no events for individual ignored lines', () => {
    const parser = createParser();
    const objs = fixtureObjects('claude', 'run.jsonl') as { type: string; subtype?: string }[];
    const ignored = objs.filter(
      (o) =>
        o.type === 'system' &&
        ['commands_changed', 'thinking_tokens', 'task_started', 'task_updated', 'task_notification'].includes(
          o.subtype ?? '',
        ),
    );
    expect(ignored.length).toBe(6);
    for (const o of ignored) expect(parser.parse(o)).toEqual([]);
  });
});

describe('claude parser: resume.jsonl (follow-up turn)', () => {
  const events = parse('resume.jsonl');

  it('emits session.started with the same session id as the first turn', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: 'd4b8eb07-c881-4baf-a01f-b8d7fa61b3e9',
      model: 'claude-sonnet-5-6',
      cwd: CWD,
    });
  });

  it('emits the Edit tool with file.touched and a successful tool.finished', () => {
    const id = 'toolu_01CUiMpfoXuHabagXW5WFqJ2';
    expect(ofType(events, 'tool.started')).toEqual([
      expect.objectContaining({ toolId: id, name: 'Edit', kind: 'edit', summary: CALC }),
    ]);
    const i = indexOfEvent(events, 'tool.started', id);
    expect(events[i + 1]).toMatchObject({ type: 'file.touched', path: CALC, op: 'edit', toolId: id });
    expect(ofType(events, 'tool.finished')).toEqual([
      expect.objectContaining({ toolId: id, ok: true, output: expect.stringContaining('updated successfully') }),
    ]);
  });

  it('emits the message, usage and turn.finished', () => {
    expect(ofType(events, 'message').map((e) => e.text)).toEqual([
      'I added the docstring `"""Return the sum of a and b."""` to `add()` in `calc.py`.',
    ]);
    // This turn's cost, from model_usage_since_last_result: total_cost_usd (0.2292674) is the running session total.
    expect(ofType(events, 'usage')[0]).toMatchObject({
      inputTokens: 6,
      outputTokens: 247,
      cacheReadTokens: 84290,
      cacheWriteTokens: 423,
      costUsd: 0.012603,
      cumulative: false,
    });
    expect(ofType(events, 'turn.finished')).toEqual([
      expect.objectContaining({ ok: true, durationMs: 2860, numTurns: 2 }),
    ]);
    expect(ofType(events, 'turn.finished')[0]?.result).toContain('I added the docstring');
  });

  it('emits limits with the five_hour utilization', () => {
    expect(ofType(events, 'limits')).toEqual([
      { type: 'limits', window: 'five_hour', utilization: 0.22, resetsAt: 1798533000000, status: 'allowed' },
    ]);
  });
});

describe('claude parser: partial.jsonl (--include-partial-messages)', () => {
  const events = parse('partial.jsonl');

  it('ignores stream_event and status lines', () => {
    expect(ofType(events, 'raw')).toEqual([]);
    const parser = createParser();
    const objs = fixtureObjects('claude', 'partial.jsonl') as { type: string; subtype?: string }[];
    const ignored = objs.filter((o) => o.type === 'stream_event' || (o.type === 'system' && o.subtype === 'status'));
    expect(ignored.length).toBe(7);
    for (const o of ignored) expect(parser.parse(o)).toEqual([]);
  });

  it('emits exactly one message with the complete answer', () => {
    expect(ofType(events, 'message').map((e) => e.text)).toEqual(['Four']);
  });

  it('emits session.started, usage and turn.finished', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: '26ebb823-ce29-47c4-869a-701b71f84aa6',
      model: 'claude-sonnet-5-6',
    });
    expect(ofType(events, 'usage')).toEqual([
      {
        type: 'usage',
        inputTokens: 2,
        outputTokens: 4,
        cacheReadTokens: 18161,
        cacheWriteTokens: 10302,
        costUsd: 0.043068100000000005,
        cumulative: false,
      },
    ]);
    expect(ofType(events, 'turn.finished')).toEqual([
      expect.objectContaining({ ok: true, result: 'Four', durationMs: 1153, numTurns: 1 }),
    ]);
  });
});

describe('claude parser: denied.jsonl (stream cut off, no result line)', () => {
  it('parses without throwing', () => {
    expect(() => parse('denied.jsonl')).not.toThrow();
  });

  const events = parse('denied.jsonl');

  it('emits no turn.finished and no usage', () => {
    expect(ofType(events, 'turn.finished')).toEqual([]);
    expect(ofType(events, 'usage')).toEqual([]);
  });

  it('emits session.started, the message and the PowerShell tool.started', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: '48fdffe6-0adc-49e4-b2d8-7ac6c524031c',
      model: 'claude-sonnet-5-6',
      cwd: CWD,
    });
    expect(ofType(events, 'message')).toHaveLength(1);
    expect(ofType(events, 'message')[0]?.text).toContain("Before deleting, I'll check what this would match.");
    expect(ofType(events, 'tool.started')).toEqual([
      expect.objectContaining({
        toolId: 'toolu_012nAUMYDpPFSio4Dy49Y9Wh',
        name: 'PowerShell',
        kind: 'bash',
        summary:
          'Get-ChildItem -Path C:\\Windows -Filter important.txt -Recurse -File -Force -ErrorAction SilentlyContinue ' +
          '| Select-Object FullName, Length, LastWriteTime; exit 0',
      }),
    ]);
    expect(ofType(events, 'file.touched')).toEqual([]);
    expect(ofType(events, 'tool.finished')).toEqual([]);
  });

  it('emits limits and nothing for commands_changed, thinking_tokens or the empty thinking block', () => {
    expect(ofType(events, 'limits')).toEqual([
      { type: 'limits', window: 'five_hour', utilization: 0.23, resetsAt: 1798533000000, status: 'allowed' },
    ]);
    expect(ofType(events, 'thinking')).toEqual([]);
    expect(ofType(events, 'raw')).toEqual([]);
  });
});

describe('claude parser: synthetic cases', () => {
  it('maps a tool_result with is_error: true to tool.finished ok false', () => {
    const parser = createParser();
    parser.parse(assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'false' } }]));
    const events: EngineEvent[] = parser.parse(
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'Exit code 1', is_error: true }]),
    );
    expect(ofType(events, 'tool.finished')).toEqual([
      expect.objectContaining({ toolId: 't1', ok: false, output: expect.stringContaining('Exit code 1') }),
    ]);
  });

  it('turns an unknown top-level type into exactly one raw event', () => {
    const obj = { type: 'brand_new_event', foo: 1 };
    const events: EngineEvent[] = createParser().parse(obj);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'raw', data: obj });
  });

  it('emits thinking for a non-empty thinking block and nothing for an empty one', () => {
    const parser = createParser();
    expect(ofType(parser.parse(assistant([{ type: 'thinking', thinking: '', signature: 'x' }])), 'thinking')).toEqual(
      [],
    );
    expect(parser.parse(assistant([{ type: 'thinking', thinking: 'Plan: read the file.', signature: '' }]))).toEqual([
      expect.objectContaining({ type: 'thinking', text: 'Plan: read the file.' }),
    ]);
  });

  it('truncates a long tool output with truncateOutput', () => {
    const parser = createParser();
    const long = 'a'.repeat(6000) + 'b'.repeat(6000);
    parser.parse(assistant([{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'cat big.txt' } }]));
    const [finished] = ofType(
      parser.parse(user([{ type: 'tool_result', tool_use_id: 't2', content: long, is_error: false }])),
      'tool.finished',
    );
    expect(finished?.output).toContain('characters omitted');
    expect(finished?.output).toBe(truncateOutput(long));
  });

  it('maps a Write tool to kind write with a write file.touched', () => {
    const parser = createParser();
    const events: EngineEvent[] = parser.parse(
      assistant([{ type: 'tool_use', id: 't3', name: 'Write', input: { file_path: 'C:\\x\\new.txt', content: 'hi' } }]),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: 'tool.started',
        toolId: 't3',
        name: 'Write',
        kind: 'write',
        summary: 'C:\\x\\new.txt',
      }),
      expect.objectContaining({ type: 'file.touched', path: 'C:\\x\\new.txt', op: 'write', toolId: 't3' }),
    ]);
  });

  it('maps a failed result line to turn.finished ok false', () => {
    const events: EngineEvent[] = createParser().parse({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      duration_ms: 10,
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      total_cost_usd: 0.001,
    });
    expect(ofType(events, 'turn.finished')).toEqual([expect.objectContaining({ ok: false })]);
  });
});
