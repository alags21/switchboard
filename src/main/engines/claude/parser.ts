import type { EngineEvent } from '@shared/events';
import { isObj, StreamJsonParser } from '../common';
import type { EngineParser, ParserOptions } from '../types';

const SILENT_SYSTEM = new Set([
  'commands_changed',
  'thinking_tokens',
  'status',
  'task_started',
  'task_updated',
  'task_notification',
]);

/** Claude Code stream-json → normalized events (docs/ENGINES.md, "Claude Code"). */
export function createParser(_opts: ParserOptions = {}): EngineParser {
  return new StreamJsonParser('claude', {
    cumulativeUsage: false,
    extra(obj): EngineEvent[] | null {
      if (obj.type === 'system' && typeof obj.subtype === 'string') {
        if (obj.subtype === 'task_progress') {
          return typeof obj.tool_use_id === 'string'
            ? [{ type: 'subagent.progress', agentId: obj.tool_use_id, text: String(obj.description ?? '') }]
            : [];
        }
        if (SILENT_SYSTEM.has(obj.subtype)) return [];
        if (obj.subtype !== 'init') return [];
      }
      if (obj.type === 'rate_limit_event') return rateLimit(obj.rate_limit_info);
      return null;
    },
  });
}

function rateLimit(info: unknown): EngineEvent[] {
  if (!isObj(info) || typeof info.rateLimitType !== 'string') return [];
  const window = info.rateLimitType;
  const windows = isObj(info.unifiedWindows) ? info.unifiedWindows : {};
  const w = isObj(windows[window]) ? (windows[window] as Record<string, unknown>) : {};
  return [
    {
      type: 'limits',
      window,
      ...(typeof w.utilization === 'number' ? { utilization: w.utilization } : {}),
      ...(typeof info.resetsAt === 'number' ? { resetsAt: info.resetsAt * 1000 } : {}),
      ...(typeof info.status === 'string' ? { status: info.status } : {}),
    },
  ];
}
