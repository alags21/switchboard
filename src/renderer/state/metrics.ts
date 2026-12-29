// Aggregates across sessions for the Metrics screen. Pure.
import type { EngineId, SessionEvent } from '@shared/events';
import type { SessionMeta } from '@shared/sessions';
import { sessionStats } from './selectors';

export interface EngineTotals {
  /** An engine id, or "auto" for Claude Code sessions in Auto mode. */
  key: EngineId | 'auto';
  sessions: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  toolCalls: number;
}

export function byEngine(sessions: SessionMeta[], events: Record<string, SessionEvent[]>): EngineTotals[] {
  const rows = new Map<EngineTotals['key'], EngineTotals>();
  for (const s of sessions) {
    const key = s.mode === 'auto' ? 'auto' : s.engine;
    let r = rows.get(key);
    if (!r) {
      r = { key, sessions: 0, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, toolCalls: 0 };
      rows.set(key, r);
    }
    const st = sessionStats(events[s.id] ?? []);
    r.sessions += 1;
    r.turns += st.turns;
    r.inputTokens += st.inputTokens;
    r.outputTokens += st.outputTokens;
    r.costUsd += st.costUsd;
    r.durationMs += st.durationMs;
    r.toolCalls += st.toolCalls;
  }
  return [...rows.values()];
}

export interface RouteSwitch {
  ts: number;
  backend: 'cloud' | 'local';
  reason: string;
  sessionId: string;
  title: string;
}

export function routeSwitches(sessions: SessionMeta[], events: Record<string, SessionEvent[]>): RouteSwitch[] {
  const out: RouteSwitch[] = [];
  for (const s of sessions) {
    for (const e of events[s.id] ?? []) {
      if (e.type === 'route.changed') {
        out.push({ ts: e.ts, backend: e.backend, reason: e.reason, sessionId: s.id, title: s.title });
      }
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}
