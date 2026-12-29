import { createParser } from './parser';
import { fixtureObjects, ofType, parseFixture } from '../../../../tests/helpers/fixtures';
import type { EngineEvent } from '../../../shared/events';

const parse = (name: string) => parseFixture('qwen', name, () => createParser());

const SESSION = '391856d5-aec0-4186-ad8f-1aea2fc40290';
const CWD = 'C:\\work\\demo';
const CALC = 'C:\\work\\demo\\calc.py';
const TEST_CALC = 'C:\\work\\demo\\test_calc.py';

const READ_CALC = 'VeU0fipOGxgVptcVk0gBY0ckgEsvQ7LR';
const READ_TEST = 'OGIA3Pm9WAJAtusnkTUs67GptWpQIisU';
const EDIT = 'xMcY3qN7aKlF1iL6c2yySjLTbxhJhSU9';
const SHELL = 'rGdD3eEE2PqMrNgP7OT4tzoloXykmmMr';

function indexOfEvent(events: EngineEvent[], type: EngineEvent['type'], toolId: string): number {
  return events.findIndex((e) => e.type === type && 'toolId' in e && e.toolId === toolId);
}

describe('qwen parser: run.jsonl (parallel reads, edit, shell)', () => {
  const events = parse('run.jsonl');

  it('emits session.started from system/init', () => {
    expect(events[0]).toMatchObject({
      type: 'session.started',
      engineSessionId: SESSION,
      model: 'qwen3.6-local',
      cwd: CWD,
    });
    expect(ofType(events, 'session.started')).toHaveLength(1);
  });

  it('emits tool.started for every tool_use, in order, with name, kind and summary', () => {
    expect(
      ofType(events, 'tool.started').map(({ toolId, name, kind, summary }) => ({ toolId, name, kind, summary })),
    ).toEqual([
      { toolId: READ_CALC, name: 'read_file', kind: 'read', summary: CALC },
      { toolId: READ_TEST, name: 'read_file', kind: 'read', summary: TEST_CALC },
      { toolId: EDIT, name: 'edit', kind: 'edit', summary: CALC },
      { toolId: SHELL, name: 'run_shell_command', kind: 'bash', summary: 'python -m pytest -q' },
    ]);
  });

  it('emits file.touched right after each read/edit tool.started (two tool_use blocks in one message)', () => {
    expect(ofType(events, 'file.touched').map(({ path, op, toolId }) => ({ path, op, toolId }))).toEqual([
      { path: CALC, op: 'read', toolId: READ_CALC },
      { path: TEST_CALC, op: 'read', toolId: READ_TEST },
      { path: CALC, op: 'edit', toolId: EDIT },
    ]);
    for (const id of [READ_CALC, READ_TEST, EDIT]) {
      const i = indexOfEvent(events, 'tool.started', id);
      expect(events[i + 1]).toMatchObject({ type: 'file.touched', toolId: id });
    }
  });

  it('emits tool.finished with the plain-string content as output', () => {
    const finished = ofType(events, 'tool.finished');
    expect(finished.map((e) => e.toolId)).toEqual([READ_CALC, READ_TEST, EDIT, SHELL]);
    expect(finished.every((e) => e.ok)).toBe(true);
    const byId = (id: string) => finished.find((e) => e.toolId === id)!;
    expect(byId(READ_CALC).output).toBe('def add(a, b):\n    return a - b\n');
    expect(byId(READ_TEST).output).toContain('assert add(2, 3) == 5');
    expect(byId(EDIT).output).toContain('has been updated');
    expect(byId(SHELL).output).toContain('1 passed, 1 warning in 0.02s');
  });

  it('emits a thinking event for each non-empty thinking message', () => {
    expect(ofType(events, 'thinking').map((e) => e.text)).toEqual([
      "The user wants me to fix a bug in calc.py so that test_calc.py passes. Let me first read both files to understand what's going on.",
      'The bug is clear: `add` uses subtraction instead of addition.',
      'Now run the tests to confirm.',
      '1 passed, 0 failed. The fix is done.',
    ]);
  });

  it('emits the final text as one message', () => {
    expect(ofType(events, 'message').map((e) => e.text)).toEqual([
      'Fixed: `add` was using `a - b` instead of `a + b`. The test now passes (1 passed).',
    ]);
  });

  it('emits usage without cost (not cumulative) then turn.finished, as the last two events', () => {
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({
        type: 'usage',
        inputTokens: 38064,
        outputTokens: 464,
        cacheReadTokens: 28487,
        cumulative: false,
      }),
    ]);
    expect(ofType(events, 'usage')[0]?.costUsd).toBeUndefined();
    expect(ofType(events, 'turn.finished')).toEqual([
      expect.objectContaining({
        ok: true,
        result: 'Fixed: `add` was using `a - b` instead of `a + b`. The test now passes (1 passed).',
        durationMs: 47230,
        numTurns: 4,
      }),
    ]);
    expect(events.slice(-2).map((e) => e.type)).toEqual(['usage', 'turn.finished']);
  });

  it('produces nothing for the goal_state stream_event', () => {
    const goal = fixtureObjects('qwen', 'run.jsonl')[1];
    expect(createParser().parse(goal)).toEqual([]);
    expect(ofType(events, 'raw')).toEqual([]);
  });
});

describe('qwen parser: resume.jsonl', () => {
  it('marks usage cumulative when created with { resumed: true }', () => {
    const events = parseFixture('qwen', 'resume.jsonl', () => createParser({ resumed: true }));
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({ inputTokens: 69184, outputTokens: 762, cacheReadTokens: 56483, cumulative: true }),
    ]);
  });

  it('marks usage not cumulative without the option', () => {
    const events = parse('resume.jsonl');
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({ inputTokens: 69184, outputTokens: 762, cacheReadTokens: 56483, cumulative: false }),
    ]);
  });

  const events = parse('resume.jsonl');

  it('emits session.started with the same session id as the first turn', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: SESSION,
      model: 'qwen3.6-local',
      cwd: CWD,
    });
  });

  it('emits the read and edit tools with file.touched, thinking, message and turn.finished', () => {
    expect(
      ofType(events, 'tool.started').map(({ toolId, name, kind, summary }) => ({ toolId, name, kind, summary })),
    ).toEqual([
      { toolId: 'itiICuhOu9v50X1x8qGNrZyHvtsByH6E', name: 'read_file', kind: 'read', summary: CALC },
      { toolId: 'IfDzsmZI2CNk1aCYrry4WMwbLwkmoAAy', name: 'edit', kind: 'edit', summary: CALC },
    ]);
    expect(ofType(events, 'file.touched').map((e) => e.op)).toEqual(['read', 'edit']);
    expect(ofType(events, 'thinking').map((e) => e.text)).toEqual([
      'The user wants a brief docstring added to the `add` function. Let me read the current state of the file first.',
      'Add a brief docstring.',
      'Done. Brief docstring added.',
    ]);
    expect(ofType(events, 'message').map((e) => e.text)).toEqual(['Added a one-line docstring.']);
    expect(ofType(events, 'turn.finished')).toEqual([
      expect.objectContaining({ ok: true, result: 'Added a one-line docstring.', durationMs: 21786, numTurns: 3 }),
    ]);
    expect(ofType(events, 'raw')).toEqual([]);
  });
});

describe('qwen parser: partial.jsonl (stream_event deltas)', () => {
  const events = parse('partial.jsonl');

  it('ignores goal_state and the partial stream_event lines', () => {
    expect(ofType(events, 'raw')).toEqual([]);
    const parser = createParser();
    const streamEvents = fixtureObjects('qwen', 'partial.jsonl').filter(
      (o) => (o as { type: string }).type === 'stream_event',
    );
    expect(streamEvents.length).toBe(22);
    for (const o of streamEvents) expect(parser.parse(o)).toEqual([]);
  });

  it('emits the complete thinking and message once each', () => {
    expect(ofType(events, 'thinking').map((e) => e.text)).toEqual([
      'User is asking a simple math question and requesting a one-word answer.',
    ]);
    expect(ofType(events, 'message').map((e) => e.text)).toEqual(['4']);
  });

  it('emits session.started, usage and turn.finished', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: '475ef82c-d835-47b4-8cce-639ea48bc932',
      model: 'qwen3.6-local',
      cwd: CWD,
    });
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({ inputTokens: 9145, outputTokens: 19, cacheReadTokens: 7204, cumulative: false }),
    ]);
    expect(ofType(events, 'turn.finished')).toEqual([
      expect.objectContaining({ ok: true, result: '4', durationMs: 7013, numTurns: 1 }),
    ]);
  });
});

describe('qwen parser: limit.jsonl (aborted by the tool-call limit, no result line)', () => {
  it('parses without throwing', () => {
    expect(() => parse('limit.jsonl')).not.toThrow();
  });

  const events = parse('limit.jsonl');

  it('emits session.started, thinking and the read tool, but no tool.finished or turn.finished', () => {
    expect(ofType(events, 'session.started')[0]).toMatchObject({
      engineSessionId: 'b3f0563a-99d8-4aed-bed4-cc252f73e97d',
    });
    expect(ofType(events, 'thinking').map((e) => e.text)).toEqual([
      'The user wants me to read calc.py and explain what it does.',
    ]);
    expect(ofType(events, 'tool.started')).toEqual([
      expect.objectContaining({
        toolId: '0LdSupjoQGrrqajr4D8PjNdiawdLXch2',
        name: 'read_file',
        kind: 'read',
        summary: CALC,
      }),
    ]);
    expect(ofType(events, 'file.touched')).toEqual([
      expect.objectContaining({ path: CALC, op: 'read', toolId: '0LdSupjoQGrrqajr4D8PjNdiawdLXch2' }),
    ]);
    expect(ofType(events, 'tool.finished')).toEqual([]);
    expect(ofType(events, 'turn.finished')).toEqual([]);
    expect(ofType(events, 'raw')).toEqual([]);
  });
});

describe('qwen parser: badresume.jsonl (empty stdout)', () => {
  it('produces no events', () => {
    expect(parse('badresume.jsonl')).toEqual([]);
  });
});

describe('qwen parser: synthetic cases', () => {
  const assistant = (content: unknown[]) => ({
    type: 'assistant',
    message: { role: 'assistant', content },
    parent_tool_use_id: null,
    session_id: 's1',
  });
  const user = (content: unknown[]) => ({
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: 's1',
  });

  it('maps a tool_result with is_error: true to tool.finished ok false', () => {
    const parser = createParser();
    parser.parse(assistant([{ type: 'tool_use', id: 'q1', name: 'run_shell_command', input: { command: 'exit 2' } }]));
    const events: EngineEvent[] = parser.parse(
      user([{ type: 'tool_result', tool_use_id: 'q1', is_error: true, content: 'Command failed' }]),
    );
    expect(ofType(events, 'tool.finished')).toEqual([
      expect.objectContaining({ toolId: 'q1', ok: false, output: 'Command failed' }),
    ]);
  });

  it('emits no thinking event for an empty thinking message', () => {
    const events: EngineEvent[] = createParser().parse(assistant([{ type: 'thinking', thinking: '', signature: '' }]));
    expect(ofType(events, 'thinking')).toEqual([]);
  });

  it('maps write_file to kind write with a write file.touched', () => {
    const events: EngineEvent[] = createParser().parse(
      assistant([
        { type: 'tool_use', id: 'q2', name: 'write_file', input: { file_path: 'C:\\x\\a.txt', content: 'hi' } },
      ]),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: 'tool.started',
        toolId: 'q2',
        name: 'write_file',
        kind: 'write',
        summary: 'C:\\x\\a.txt',
      }),
      expect.objectContaining({ type: 'file.touched', path: 'C:\\x\\a.txt', op: 'write', toolId: 'q2' }),
    ]);
  });

  it('turns an unknown top-level type into exactly one raw event', () => {
    const obj = { type: 'qwen_future_event', x: 1 };
    const events: EngineEvent[] = createParser().parse(obj);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'raw', data: obj });
  });
});
