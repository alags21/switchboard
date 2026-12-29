import type { EngineEvent, FileOp } from '@shared/events';
import { isObj, truncateOutput } from '../common';
import type { EngineParser, ParserOptions } from '../types';

const CHANGE_OP: Record<string, FileOp> = { add: 'write', update: 'edit', delete: 'delete' };

/** Codex `exec --json` → normalized events (docs/ENGINES.md, "Codex"). */
export function createParser(_opts: ParserOptions = {}): EngineParser {
  const started = new Set<string>();

  const startTool = (
    id: string,
    name: string,
    kind: 'bash' | 'edit' | 'web' | 'other',
    summary: string,
    input?: unknown,
  ) => {
    started.add(id);
    return {
      type: 'tool.started' as const,
      toolId: id,
      name,
      kind,
      summary,
      ...(input !== undefined ? { input } : {}),
    };
  };

  function item(phase: 'started' | 'completed', it: Record<string, unknown>): EngineEvent[] {
    const id = String(it.id ?? '');
    switch (it.type) {
      case 'command_execution': {
        const events: EngineEvent[] = [];
        const command = String(it.command ?? '');
        if (!started.has(id)) events.push(startTool(id, 'command_execution', 'bash', command, { command }));
        if (phase === 'completed') {
          const exitCode = typeof it.exit_code === 'number' ? it.exit_code : undefined;
          events.push({
            type: 'tool.finished',
            toolId: id,
            ok: exitCode === 0 || (exitCode === undefined && it.status === 'completed'),
            output: truncateOutput(String(it.aggregated_output ?? '')),
            ...(exitCode !== undefined ? { exitCode } : {}),
          });
        }
        return events;
      }
      case 'file_change': {
        if (phase !== 'completed') return [];
        const changes = Array.isArray(it.changes) ? it.changes.filter(isObj) : [];
        const paths = changes.map((c) => String(c.path ?? ''));
        const summary = paths.length > 1 ? `${paths[0]} and ${paths.length - 1} more` : (paths[0] ?? 'file change');
        const events: EngineEvent[] = [];
        if (!started.has(id)) events.push(startTool(id, 'file_change', 'edit', summary, { changes }));
        for (const c of changes) {
          events.push({
            type: 'file.touched',
            path: String(c.path ?? ''),
            op: CHANGE_OP[String(c.kind)] ?? 'edit',
            toolId: id,
          });
        }
        events.push({ type: 'tool.finished', toolId: id, ok: it.status === 'completed' });
        return events;
      }
      case 'web_search': {
        const query = String(it.query ?? '');
        const events: EngineEvent[] = [];
        if (!started.has(id)) events.push(startTool(id, 'web_search', 'web', query));
        if (phase === 'completed') events.push({ type: 'tool.finished', toolId: id, ok: true });
        return events;
      }
      case 'mcp_tool_call': {
        const name = `${String(it.server ?? 'mcp')}.${String(it.tool ?? 'tool')}`;
        const events: EngineEvent[] = [];
        if (!started.has(id)) events.push(startTool(id, name, 'other', name));
        if (phase === 'completed') events.push({ type: 'tool.finished', toolId: id, ok: it.status === 'completed' });
        return events;
      }
      case 'agent_message':
        return phase === 'completed' && typeof it.text === 'string' ? [{ type: 'message', text: it.text }] : [];
      case 'reasoning':
        return phase === 'completed' && typeof it.text === 'string' && it.text
          ? [{ type: 'thinking', text: it.text }]
          : [];
      case 'error':
        return phase === 'completed' ? [{ type: 'diagnostic', level: 'warn', text: String(it.message ?? '') }] : [];
      default:
        return phase === 'completed' ? [{ type: 'raw', data: it }] : [];
    }
  }

  return {
    parse(obj: unknown): EngineEvent[] {
      if (!isObj(obj)) return [{ type: 'raw', data: obj }];
      switch (obj.type) {
        case 'thread.started':
          return [
            {
              type: 'session.started',
              ...(typeof obj.thread_id === 'string' ? { engineSessionId: obj.thread_id } : {}),
            },
          ];
        case 'turn.started':
          return [];
        case 'item.started':
        case 'item.completed':
          return isObj(obj.item) ? item(obj.type === 'item.started' ? 'started' : 'completed', obj.item) : [];
        case 'turn.completed': {
          const u = isObj(obj.usage) ? obj.usage : {};
          const n = (v: unknown) => (typeof v === 'number' ? v : 0);
          return [
            {
              type: 'usage',
              inputTokens: n(u.input_tokens),
              outputTokens: n(u.output_tokens),
              ...(typeof u.cached_input_tokens === 'number' ? { cacheReadTokens: u.cached_input_tokens } : {}),
              cumulative: true,
            },
            { type: 'turn.finished', ok: true },
          ];
        }
        case 'turn.failed': {
          const { message, code } = unwrapError(isObj(obj.error) ? obj.error.message : obj.error);
          return [
            { type: 'error', message, fatal: true, ...(code ? { code } : {}) },
            { type: 'turn.finished', ok: false },
          ];
        }
        case 'error': {
          const { message, code } = unwrapError(obj.message);
          return [{ type: 'error', message, fatal: false, ...(code ? { code } : {}) }];
        }
        default:
          return [{ type: 'raw', data: obj }];
      }
    },
  };
}

/** Codex error messages are often JSON strings wrapping the real message; returns the innermost text and code. */
export function unwrapError(raw: unknown): { message: string; code?: string } {
  let value: unknown = raw;
  let code: string | undefined;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof value === 'string') {
      const text = value;
      const t = text.trim();
      if (!(t.startsWith('{') || t.startsWith('['))) return { message: text, ...(code ? { code } : {}) };
      try {
        value = JSON.parse(t);
        continue;
      } catch {
        return { message: text, ...(code ? { code } : {}) };
      }
    }
    if (isObj(value)) {
      if (typeof value.code === 'string') code = value.code;
      const next = value.error ?? value.detail ?? value.message;
      if (isObj(next) && typeof next.code === 'string') code = next.code;
      if (next === undefined) break;
      value = isObj(next) && 'message' in next ? next.message : next;
      continue;
    }
    break;
  }
  return { message: typeof value === 'string' ? value : JSON.stringify(raw), ...(code ? { code } : {}) };
}
