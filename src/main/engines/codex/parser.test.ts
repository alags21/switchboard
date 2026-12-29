import { createParser } from './parser';
import { ofType, parseFixture } from '../../../../tests/helpers/fixtures';
import type { EngineEvent } from '../../../shared/events';

const parse = (name: string) => parseFixture('codex', name, () => createParser());

const THREAD = '01a2c06b-abe1-7ef1-96df-72780b6ee1d9';
const CALC = 'C:\\work\\demo\\calc.py';
// Codex reports the command with doubled backslashes inside the quoted executable path.
const PS = String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"`;

function indexOfEvent(events: EngineEvent[], type: EngineEvent['type'], toolId: string): number {
  return events.findIndex((e) => e.type === type && 'toolId' in e && e.toolId === toolId);
}

describe('codex parser: run.jsonl (commands, file change, messages)', () => {
  const events = parse('run.jsonl');

  it('emits session.started with the thread id', () => {
    expect(events[0]).toMatchObject({ type: 'session.started', engineSessionId: THREAD });
    expect(ofType(events, 'session.started')).toHaveLength(1);
  });

  it('emits tool.started once per item, in order, with name, kind and summary', () => {
    const started = ofType(events, 'tool.started').map(({ toolId, name, kind, summary }) => ({
      toolId,
      name,
      kind,
      summary,
    }));
    expect(started).toEqual([
      {
        toolId: 'item_1',
        name: 'command_execution',
        kind: 'bash',
        summary: `${PS} -Command 'Get-Location; rg --files -g AGENTS.md -g calc.py -g test_calc.py -g pyproject.toml -g pytest.ini'`,
      },
      {
        toolId: 'item_2',
        name: 'command_execution',
        kind: 'bash',
        summary: `${PS} -NoProfile -Command 'Get-Content calc.py; Get-Content test_calc.py; Get-ChildItem -Force -Name'`,
      },
      { toolId: 'item_3', name: 'file_change', kind: 'edit', summary: CALC },
      {
        toolId: 'item_4',
        name: 'command_execution',
        kind: 'bash',
        summary: `${PS} -NoProfile -Command 'python -m pytest -q'`,
      },
    ]);
  });

  it('emits tool.started for a command at item.started, before its tool.finished', () => {
    for (const id of ['item_1', 'item_2', 'item_4']) {
      expect(indexOfEvent(events, 'tool.started', id)).toBeLessThan(indexOfEvent(events, 'tool.finished', id));
    }
  });

  it('emits file.touched (update -> edit) right after the file_change tool.started, then tool.finished', () => {
    expect(ofType(events, 'file.touched')).toEqual([
      expect.objectContaining({ path: CALC, op: 'edit', toolId: 'item_3' }),
    ]);
    const i = indexOfEvent(events, 'tool.started', 'item_3');
    expect(events[i + 1]).toMatchObject({ type: 'file.touched', toolId: 'item_3' });
    expect(events[i + 2]).toMatchObject({ type: 'tool.finished', toolId: 'item_3', ok: true });
  });

  it('emits tool.finished with ok, exitCode and output for each command', () => {
    const finished = ofType(events, 'tool.finished');
    expect(finished.map((e) => e.toolId)).toEqual(['item_1', 'item_2', 'item_3', 'item_4']);
    const byId = (id: string) => finished.find((e) => e.toolId === id)!;
    expect(byId('item_1')).toMatchObject({ ok: true, exitCode: 0 });
    expect(byId('item_1').output).toContain('test_calc.py');
    expect(byId('item_2')).toMatchObject({ ok: true, exitCode: 0 });
    expect(byId('item_2').output).toContain('assert add(2, 3) == 5');
    expect(byId('item_4')).toMatchObject({ ok: true, exitCode: 0 });
    expect(byId('item_4').output).toContain('1 passed, 1 warning in 0.01s');
  });

  it('emits each agent_message as a message', () => {
    expect(ofType(events, 'message').map((e) => e.text)).toEqual([
      'I’ll check the code and tests, fix the bug, then run `python -m pytest -q`.\n',
      'Fixed `calc.py` so `add()` uses `+` instead of `-`.\n\n`python -m pytest -q`: **1 passed**, with one dependency deprecation warning.',
    ]);
  });

  it('emits cumulative usage then turn.finished ok from turn.completed, as the last two events', () => {
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({
        type: 'usage',
        inputTokens: 135055,
        outputTokens: 433,
        cacheReadTokens: 127788,
        cumulative: true,
      }),
    ]);
    expect(ofType(events, 'turn.finished')).toEqual([expect.objectContaining({ ok: true })]);
    expect(events.slice(-2).map((e) => e.type)).toEqual(['usage', 'turn.finished']);
  });

  it('produces nothing for turn.started', () => {
    expect(createParser().parse({ type: 'turn.started' })).toEqual([]);
    expect(ofType(events, 'raw')).toEqual([]);
    expect(ofType(events, 'error')).toEqual([]);
  });
});

describe('codex parser: resume.jsonl (follow-up turn)', () => {
  const events = parse('resume.jsonl');

  it('emits session.started with the same thread id as the first turn', () => {
    expect(ofType(events, 'session.started')).toEqual([expect.objectContaining({ engineSessionId: THREAD })]);
  });

  it('emits the command and the file change (ids restart at item_0)', () => {
    expect(
      ofType(events, 'tool.started').map(({ toolId, name, kind, summary }) => ({ toolId, name, kind, summary })),
    ).toEqual([
      {
        toolId: 'item_1',
        name: 'command_execution',
        kind: 'bash',
        summary: `${PS} -NoProfile -Command 'Get-Content calc.py'`,
      },
      { toolId: 'item_2', name: 'file_change', kind: 'edit', summary: CALC },
    ]);
    expect(ofType(events, 'file.touched')).toEqual([
      expect.objectContaining({ path: CALC, op: 'edit', toolId: 'item_2' }),
    ]);
    const shell = ofType(events, 'tool.finished').find((e) => e.toolId === 'item_1')!;
    expect(shell).toMatchObject({ ok: true, exitCode: 0 });
    expect(shell.output).toContain('return a + b');
  });

  it('emits both messages, usage and turn.finished', () => {
    expect(ofType(events, 'message').map((e) => e.text)).toEqual([
      'I’ll add a short docstring to `add()`.\n',
      'Added docstring to `add()`: `"""Return the sum of a and b."""`',
    ]);
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({ inputTokens: 195391, outputTokens: 636, cacheReadTokens: 187782, cumulative: true }),
    ]);
    expect(ofType(events, 'turn.finished')).toEqual([expect.objectContaining({ ok: true })]);
  });
});

describe('codex parser: error.jsonl (unknown model)', () => {
  const events = parse('error.jsonl');
  const HUMAN = "The 'does-not-exist-model' model is not supported when using Codex with a ChatGPT account.";

  it('emits session.started with the thread id', () => {
    expect(ofType(events, 'session.started')).toEqual([
      expect.objectContaining({ engineSessionId: '01a2c06d-314f-7d53-9062-8dcb006f01fd' }),
    ]);
  });

  it('turns the error item into a warn diagnostic', () => {
    const diags = ofType(events, 'diagnostic');
    expect(diags).toHaveLength(1);
    expect(diags[0]?.level).toBe('warn');
    expect(diags[0]?.text).toContain('Model metadata for `does-not-exist-model` not found.');
  });

  it('emits a non-fatal error for the top-level error, then a fatal one for turn.failed, with the inner message and code', () => {
    expect(ofType(events, 'error')).toEqual([
      { type: 'error', fatal: false, message: HUMAN, code: 'model_not_found' },
      { type: 'error', fatal: true, message: HUMAN, code: 'model_not_found' },
    ]);
  });

  it('ends with turn.finished ok false and no usage', () => {
    expect(ofType(events, 'turn.finished')).toEqual([expect.objectContaining({ ok: false })]);
    expect(events[events.length - 1]?.type).toBe('turn.finished');
    expect(ofType(events, 'usage')).toEqual([]);
    expect(ofType(events, 'raw')).toEqual([]);
  });
});

describe('codex parser: synthetic cases', () => {
  it('maps a command_execution with a non-zero exit_code to ok false', () => {
    const parser = createParser();
    const item = {
      id: 'item_0',
      type: 'command_execution',
      command: 'pytest',
      aggregated_output: '',
      status: 'in_progress',
      exit_code: null,
    };
    parser.parse({ type: 'item.started', item });
    const events: EngineEvent[] = parser.parse({
      type: 'item.completed',
      item: { ...item, aggregated_output: '1 failed', exit_code: 1, status: 'failed' },
    });
    expect(events).toEqual([
      expect.objectContaining({ type: 'tool.finished', toolId: 'item_0', ok: false, exitCode: 1, output: '1 failed' }),
    ]);
  });

  it('emits tool.started then tool.finished for an item.completed without a prior item.started', () => {
    const events: EngineEvent[] = createParser().parse({
      type: 'item.completed',
      item: {
        id: 'item_7',
        type: 'command_execution',
        command: 'echo hi',
        aggregated_output: 'hi\n',
        exit_code: 0,
        status: 'completed',
      },
    });
    expect(events.map((e) => e.type)).toEqual(['tool.started', 'tool.finished']);
    expect(events[0]).toMatchObject({ toolId: 'item_7', name: 'command_execution', kind: 'bash', summary: 'echo hi' });
    expect(events[1]).toMatchObject({ toolId: 'item_7', ok: true, exitCode: 0, output: 'hi\n' });
  });

  it('maps file_change kinds add/update/delete to write/edit/delete, one file.touched each', () => {
    const events: EngineEvent[] = createParser().parse({
      type: 'item.completed',
      item: {
        id: 'item_2',
        type: 'file_change',
        changes: [
          { path: 'C:\\p\\new.py', kind: 'add' },
          { path: 'C:\\p\\old.py', kind: 'update' },
          { path: 'C:\\p\\gone.py', kind: 'delete' },
        ],
        status: 'completed',
      },
    });
    expect(events.map((e) => e.type)).toEqual([
      'tool.started',
      'file.touched',
      'file.touched',
      'file.touched',
      'tool.finished',
    ]);
    const started = ofType(events, 'tool.started')[0];
    expect(started).toMatchObject({ toolId: 'item_2', name: 'file_change', kind: 'edit' });
    expect(started?.summary.startsWith('C:\\p\\new.py')).toBe(true);
    expect(started?.summary).toContain('and 2 more');
    expect(ofType(events, 'file.touched').map(({ path, op, toolId }) => ({ path, op, toolId }))).toEqual([
      { path: 'C:\\p\\new.py', op: 'write', toolId: 'item_2' },
      { path: 'C:\\p\\old.py', op: 'edit', toolId: 'item_2' },
      { path: 'C:\\p\\gone.py', op: 'delete', toolId: 'item_2' },
    ]);
    expect(ofType(events, 'tool.finished')[0]).toMatchObject({ toolId: 'item_2', ok: true });
  });

  it('maps a file_change whose status is not completed to ok false', () => {
    const events: EngineEvent[] = createParser().parse({
      type: 'item.completed',
      item: { id: 'item_3', type: 'file_change', changes: [{ path: 'C:\\p\\a.py', kind: 'update' }], status: 'failed' },
    });
    expect(ofType(events, 'tool.finished')).toEqual([expect.objectContaining({ toolId: 'item_3', ok: false })]);
  });

  it('turns an unknown top-level type into exactly one raw event', () => {
    const obj = { type: 'thread.archived', thread_id: 'x' };
    const events: EngineEvent[] = createParser().parse(obj);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'raw', data: obj });
  });
});
