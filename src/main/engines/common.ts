// Helpers shared by the engine parsers. The mapping rules are specified in docs/ENGINES.md.
import { truncateOutput, type EngineEvent, type FileOp, type ToolKind } from '@shared/events';

const CLAUDE_KINDS: Record<string, ToolKind> = {
  Read: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Write: 'write',
  Bash: 'bash',
  PowerShell: 'bash',
  BashOutput: 'bash',
  Glob: 'search',
  Grep: 'search',
  LS: 'search',
  Agent: 'agent',
  Task: 'agent',
  WebFetch: 'web',
  WebSearch: 'web',
  TodoWrite: 'todo',
};

const QWEN_KINDS: Record<string, ToolKind> = {
  read_file: 'read',
  read_many_files: 'read',
  edit: 'edit',
  replace: 'edit',
  write_file: 'write',
  run_shell_command: 'bash',
  glob: 'search',
  grep: 'search',
  grep_search: 'search',
  search_file_content: 'search',
  list_directory: 'search',
  task: 'agent',
  agent: 'agent',
  web_fetch: 'web',
  web_search: 'web',
  google_web_search: 'web',
  todo_write: 'todo',
};

export function toolKind(engine: 'claude' | 'qwen', name: string): ToolKind {
  return (engine === 'claude' ? CLAUDE_KINDS : QWEN_KINDS)[name] ?? 'other';
}

export const FILE_OP_BY_KIND: Partial<Record<ToolKind, FileOp>> = { read: 'read', edit: 'edit', write: 'write' };

type Input = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** The file a read/edit/write tool works on, from its input. */
export function inputPath(input: Input): string | undefined {
  return str(input.file_path) ?? str(input.path) ?? str(input.notebook_path) ?? str(input.absolute_path);
}

/** The one-line summary for a tool call (docs/ENGINES.md, common rules). */
export function toolSummary(kind: ToolKind, name: string, input: Input): string {
  switch (kind) {
    case 'read':
    case 'edit':
    case 'write':
      return inputPath(input) ?? name;
    case 'bash':
      return str(input.command) ?? name;
    case 'search': {
      const pattern = str(input.pattern) ?? str(input.query);
      const where = str(input.path) ?? str(input.dir_path);
      if (pattern && where) return `${pattern} in ${where}`;
      return pattern ?? where ?? name;
    }
    case 'agent':
      return str(input.description) ?? str(input.prompt)?.slice(0, 120) ?? name;
    case 'web':
      return str(input.url) ?? str(input.query) ?? str(input.prompt) ?? name;
    case 'todo':
      return 'todo list';
    default:
      return name;
  }
}

/** Text of a tool_result's content, which is a string or a list of content blocks. */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b: unknown) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : ''))
      .join('');
  }
  return content == null ? '' : JSON.stringify(content);
}

export { truncateOutput };

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Sums Claude Code's per-model usage for this turn (subagents included); undefined when absent or empty. */
function turnUsage(models: unknown) {
  if (!isObj(models)) return undefined;
  const entries = Object.values(models).filter(isObj);
  if (entries.length === 0) return undefined;
  const sum = (key: string) => entries.reduce((n, m) => n + (typeof m[key] === 'number' ? (m[key] as number) : 0), 0);
  return {
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadInputTokens'),
    cacheWriteTokens: sum('cacheCreationInputTokens'),
    costUsd: sum('costUSD'),
  };
}

/**
 * Parser for the stream-json format Claude Code and Qwen Code share (system/init, assistant, user tool_result,
 * result). Engine-specific lines are handled by `extra` before the shared rules run.
 */
export class StreamJsonParser {
  private agentTools = new Set<string>();

  constructor(
    private readonly engine: 'claude' | 'qwen',
    private readonly opts: { cumulativeUsage: boolean; extra?: (obj: Record<string, unknown>) => EngineEvent[] | null },
  ) {}

  parse(obj: unknown): EngineEvent[] {
    if (!isObj(obj)) return [{ type: 'raw', data: obj }];
    const extra = this.opts.extra?.(obj);
    if (extra) return extra;
    switch (obj.type) {
      case 'system':
        return obj.subtype === 'init'
          ? [
              {
                type: 'session.started',
                ...(str(obj.session_id) ? { engineSessionId: String(obj.session_id) } : {}),
                ...(str(obj.model) ? { model: String(obj.model) } : {}),
                ...(str(obj.cwd) ? { cwd: String(obj.cwd) } : {}),
              },
            ]
          : [];
      case 'assistant':
        return this.assistant(obj);
      case 'user':
        return this.user(obj);
      case 'result':
        return this.result(obj);
      case 'stream_event':
        return [];
      default:
        return [{ type: 'raw', data: obj }];
    }
  }

  private agentOf(obj: Record<string, unknown>) {
    const parent = str(obj.parent_tool_use_id);
    return parent ? { agentId: parent } : {};
  }

  private blocks(obj: Record<string, unknown>): Record<string, unknown>[] {
    const message = isObj(obj.message) ? obj.message : {};
    return Array.isArray(message.content) ? message.content.filter(isObj) : [];
  }

  private assistant(obj: Record<string, unknown>): EngineEvent[] {
    const agent = this.agentOf(obj);
    const events: EngineEvent[] = [];
    for (const b of this.blocks(obj)) {
      if (b.type === 'text' && str(b.text)) {
        events.push({ type: 'message', text: String(b.text), ...agent });
      } else if (b.type === 'thinking' && str(b.thinking)) {
        events.push({ type: 'thinking', text: String(b.thinking), ...agent });
      } else if (b.type === 'tool_use') {
        const name = String(b.name ?? 'tool');
        const id = String(b.id ?? '');
        const input = isObj(b.input) ? b.input : {};
        const kind = toolKind(this.engine, name);
        events.push({
          type: 'tool.started',
          toolId: id,
          name,
          kind,
          summary: toolSummary(kind, name, input),
          input,
          ...agent,
        });
        const op = FILE_OP_BY_KIND[kind];
        const path = inputPath(input);
        if (op && path) events.push({ type: 'file.touched', path, op, toolId: id, ...agent });
        if (kind === 'agent') {
          this.agentTools.add(id);
          events.push({
            type: 'subagent.started',
            agentId: id,
            description: toolSummary(kind, name, input),
            ...(str(input.subagent_type) ? { agentType: String(input.subagent_type) } : {}),
          });
        }
      }
    }
    return events;
  }

  private user(obj: Record<string, unknown>): EngineEvent[] {
    const agent = this.agentOf(obj);
    const events: EngineEvent[] = [];
    for (const b of this.blocks(obj)) {
      if (b.type !== 'tool_result') continue;
      const id = String(b.tool_use_id ?? '');
      const ok = b.is_error !== true;
      events.push({ type: 'tool.finished', toolId: id, ok, output: truncateOutput(resultText(b.content)), ...agent });
      if (this.agentTools.has(id)) {
        this.agentTools.delete(id);
        events.push({ type: 'subagent.finished', agentId: id, ok });
      }
    }
    return events;
  }

  private result(obj: Record<string, unknown>): EngineEvent[] {
    const events: EngineEvent[] = [];
    const turn = turnUsage(obj.model_usage_since_last_result);
    if (turn) events.push({ type: 'usage', ...turn, cumulative: this.opts.cumulativeUsage });
    const u = !turn && isObj(obj.usage) ? obj.usage : undefined;
    if (u) {
      const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
      const cacheRead = num(u.cache_read_input_tokens);
      const cacheWrite = num(u.cache_creation_input_tokens);
      const cost = num(obj.total_cost_usd);
      events.push({
        type: 'usage',
        inputTokens: num(u.input_tokens) ?? 0,
        outputTokens: num(u.output_tokens) ?? 0,
        ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
        ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
        ...(cost !== undefined ? { costUsd: cost } : {}),
        cumulative: this.opts.cumulativeUsage,
      });
    }
    events.push({
      type: 'turn.finished',
      ok: obj.is_error !== true && obj.subtype === 'success',
      ...(typeof obj.result === 'string' ? { result: obj.result } : {}),
      ...(typeof obj.duration_ms === 'number' ? { durationMs: obj.duration_ms } : {}),
      ...(typeof obj.num_turns === 'number' ? { numTurns: obj.num_turns } : {}),
    });
    return events;
  }
}
