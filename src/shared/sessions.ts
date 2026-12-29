import type { EngineId } from './events';

export type SessionStatus = 'queued' | 'running' | 'idle' | 'error' | 'cancelled' | 'interrupted';
export type PermissionLevel = 'read-only' | 'auto-edit' | 'full-auto';

/** One conversation with one engine, possibly over several turns. */
export interface SessionMeta {
  id: string;
  title: string;
  engine: EngineId;
  /** "auto": Claude Code through the router (cloud with local fallback). */
  mode: 'direct' | 'auto';
  cwd: string;
  permission: PermissionLevel;
  model?: string;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  /** Number of turns started. */
  turns: number;
  /** The engine's own session id, needed for follow-up turns. */
  engineSessionId?: string;
  lastError?: string;
}
