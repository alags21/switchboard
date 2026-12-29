// Pure derivations from a session's events (docs/UI.md, "Selectors").
import type { EventOf, FileOp, SessionEvent, ToolKind } from '@shared/events';

export interface FileActivity {
  path: string;
  reads: number;
  edits: number;
  writes: number;
  deletes: number;
  lastOp: FileOp;
  lastSeq: number;
  byAgent: boolean;
}

export interface SubagentActivity {
  agentId: string;
  description: string;
  agentType?: string;
  state: 'running' | 'done' | 'failed';
  progress?: string;
  toolCalls: number;
  startedSeq: number;
}

export interface SessionStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  toolCalls: number;
  failedToolCalls: number;
  turns: number;
  durationMs: number;
  limits?: { window: string; utilization?: number; resetsAt?: number };
}

const OP_FIELD: Record<FileOp, 'reads' | 'edits' | 'writes' | 'deletes'> = {
  read: 'reads',
  edit: 'edits',
  write: 'writes',
  delete: 'deletes',
};

/** Windows paths ("C:\..." or "\\server\...") compare case-insensitively. */
function pathKey(path: string): string {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(path) ? path.toLowerCase() : path;
}

export function filesTouched(events: SessionEvent[]): FileActivity[] {
  const byPath = new Map<string, FileActivity>();
  for (const e of events) {
    if (e.type !== 'file.touched') continue;
    const key = pathKey(e.path);
    let f = byPath.get(key);
    if (!f) {
      f = { path: e.path, reads: 0, edits: 0, writes: 0, deletes: 0, lastOp: e.op, lastSeq: e.seq, byAgent: false };
      byPath.set(key, f);
    }
    f[OP_FIELD[e.op]] += 1;
    if (e.seq >= f.lastSeq) {
      f.lastOp = e.op;
      f.lastSeq = e.seq;
    }
    if (e.agentId) f.byAgent = true;
  }
  return [...byPath.values()].sort((a, b) => b.lastSeq - a.lastSeq);
}

export function subagents(events: SessionEvent[]): SubagentActivity[] {
  const list: SubagentActivity[] = [];
  const byId = new Map<string, SubagentActivity>();
  for (const e of events) {
    if (e.type === 'subagent.started') {
      const a: SubagentActivity = {
        agentId: e.agentId,
        description: e.description,
        ...(e.agentType ? { agentType: e.agentType } : {}),
        state: 'running',
        toolCalls: 0,
        startedSeq: e.seq,
      };
      byId.set(e.agentId, a);
      list.push(a);
    } else if (e.type === 'subagent.progress') {
      const a = byId.get(e.agentId);
      if (a) a.progress = e.text;
    } else if (e.type === 'subagent.finished') {
      const a = byId.get(e.agentId);
      if (a) a.state = e.ok ? 'done' : 'failed';
    } else if (e.type === 'tool.started' && e.agentId) {
      const a = byId.get(e.agentId);
      if (a) a.toolCalls += 1;
    } else if (e.type === 'run.exited') {
      for (const a of list) if (a.state === 'running' && a.startedSeq < e.seq) a.state = 'failed';
    }
  }
  return list;
}

export function sessionStats(events: SessionEvent[]): SessionStats {
  const s: SessionStats = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    toolCalls: 0,
    failedToolCalls: 0,
    turns: 0,
    durationMs: 0,
  };
  // A cumulative report is the engine session's running total and includes everything before it (docs/UI.md), so
  // per-turn usage is collected in `sinceCumulative` and restarted whenever a cumulative report arrives.
  let lastCumulative: EventOf<'usage'> | undefined;
  let sinceCumulative = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  let runStart: number | undefined;
  for (const e of events) {
    switch (e.type) {
      case 'usage':
        if (e.cumulative) {
          lastCumulative = e;
          sinceCumulative = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
        } else {
          sinceCumulative.input += e.inputTokens;
          sinceCumulative.output += e.outputTokens;
          sinceCumulative.cacheRead += e.cacheReadTokens ?? 0;
          sinceCumulative.cacheWrite += e.cacheWriteTokens ?? 0;
          sinceCumulative.cost += e.costUsd ?? 0;
        }
        break;
      case 'tool.started':
        s.toolCalls += 1;
        break;
      case 'tool.finished':
        if (!e.ok) s.failedToolCalls += 1;
        break;
      case 'run.started':
        s.turns += 1;
        runStart = e.ts;
        break;
      case 'run.exited':
        if (runStart !== undefined) s.durationMs += e.ts - runStart;
        runStart = undefined;
        break;
      case 'limits':
        s.limits = {
          window: e.window,
          ...(e.utilization !== undefined ? { utilization: e.utilization } : {}),
          ...(e.resetsAt !== undefined ? { resetsAt: e.resetsAt } : {}),
        };
        break;
      default:
        break;
    }
  }
  s.inputTokens = (lastCumulative?.inputTokens ?? 0) + sinceCumulative.input;
  s.outputTokens = (lastCumulative?.outputTokens ?? 0) + sinceCumulative.output;
  s.cacheReadTokens = (lastCumulative?.cacheReadTokens ?? 0) + sinceCumulative.cacheRead;
  s.cacheWriteTokens = (lastCumulative?.cacheWriteTokens ?? 0) + sinceCumulative.cacheWrite;
  s.costUsd = (lastCumulative?.costUsd ?? 0) + sinceCumulative.cost;
  return s;
}

interface ItemBase {
  seq: number;
  turn: number;
}

export type TimelineItem =
  | (ItemBase & { kind: 'prompt'; text: string; engine: string; mode: string })
  | (ItemBase & { kind: 'message'; text: string })
  | (ItemBase & { kind: 'thinking'; text: string })
  | (ItemBase & {
      kind: 'tool';
      toolId: string;
      name: string;
      toolKind: ToolKind;
      summary: string;
      status: 'running' | 'ok' | 'failed';
      exitCode?: number;
      output?: string;
      agentId?: string;
      children: TimelineItem[];
    })
  | (ItemBase & { kind: 'error'; message: string; fatal: boolean })
  | (ItemBase & { kind: 'stalled'; silentMs: number })
  | (ItemBase & { kind: 'route'; backend: 'cloud' | 'local'; reason: string })
  | (ItemBase & {
      kind: 'exit';
      status: 'ok' | 'error' | 'cancelled' | 'interrupted';
      exitCode: number | null;
      message?: string;
    })
  | (ItemBase & { kind: 'diagnostic'; level: 'info' | 'warn' | 'error'; text: string });

type ToolItem = Extract<TimelineItem, { kind: 'tool' }>;

export function timeline(events: SessionEvent[]): TimelineItem[] {
  const top: TimelineItem[] = [];
  const tools = new Map<string, ToolItem>();
  const toolKey = (turn: number, id: string) => `${turn}:${id}`;

  const place = (item: TimelineItem, agentId: string | undefined) => {
    const parent = agentId ? tools.get(toolKey(item.turn, agentId)) : undefined;
    (parent ? parent.children : top).push(item);
  };

  for (const e of events) {
    const base = { seq: e.seq, turn: e.turn };
    switch (e.type) {
      case 'run.started':
        top.push({ ...base, kind: 'prompt', text: e.prompt, engine: e.engine, mode: e.mode });
        break;
      case 'message':
        place({ ...base, kind: 'message', text: e.text }, e.agentId);
        break;
      case 'thinking':
        place({ ...base, kind: 'thinking', text: e.text }, e.agentId);
        break;
      case 'tool.started': {
        const item: ToolItem = {
          ...base,
          kind: 'tool',
          toolId: e.toolId,
          name: e.name,
          toolKind: e.kind,
          summary: e.summary,
          status: 'running',
          ...(e.agentId ? { agentId: e.agentId } : {}),
          children: [],
        };
        place(item, e.agentId);
        tools.set(toolKey(e.turn, e.toolId), item);
        break;
      }
      case 'tool.finished': {
        const item = tools.get(toolKey(e.turn, e.toolId));
        if (item) {
          item.status = e.ok ? 'ok' : 'failed';
          if (e.exitCode !== undefined) item.exitCode = e.exitCode;
          if (e.output !== undefined) item.output = e.output;
        }
        break;
      }
      case 'error':
        top.push({ ...base, kind: 'error', message: e.message, fatal: e.fatal });
        break;
      case 'run.stalled':
        top.push({ ...base, kind: 'stalled', silentMs: e.silentMs });
        break;
      case 'route.changed':
        top.push({ ...base, kind: 'route', backend: e.backend, reason: e.reason });
        break;
      case 'run.exited':
        top.push({
          ...base,
          kind: 'exit',
          status: e.status,
          exitCode: e.exitCode,
          ...(e.message ? { message: e.message } : {}),
        });
        break;
      case 'diagnostic':
        top.push({ ...base, kind: 'diagnostic', level: e.level, text: e.text });
        break;
      default:
        break;
    }
  }
  return top;
}
