// Phone access wire protocol (docs/REMOTE.md). Shared by the main-process server and the web client.
import { IPC } from './ipc';

export const REMOTE = {
  cookie: 'sb_session',
  csrfHeader: 'x-switchboard-csrf',
  paths: { pair: '/api/pair', session: '/api/session', rpc: '/api/rpc', ws: '/api/ws', logout: '/api/logout' },
  cookieMaxAgeSeconds: 30 * 24 * 3600,
  maxBodyBytes: 1024 * 1024,
} as const;

export interface RpcRequest {
  /** An IPC request channel name, e.g. "sessions:list". */
  method: string;
  args: unknown[];
}

export type RpcResponse = { ok: true; result: unknown } | { ok: false; error: string };

export interface PushMessage {
  type: 'push';
  /** An IPC push channel, e.g. "push:sessionEvent". */
  channel: string;
  args: unknown[];
}

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface SessionResponse {
  authenticated: boolean;
  csrf?: string;
  device?: RemoteDeviceInfo;
}

/** Request channels that must never be callable remotely (see docs/REMOTE.md). */
export const REMOTE_BLOCKED = new Set<string>([
  IPC.pickFolder,
  IPC.enginesLogin,
  IPC.settingsUpdate,
  IPC.remoteStatus,
  IPC.remoteSetEnabled,
  IPC.remoteStartPairing,
  IPC.remoteRevoke,
]);

const PUSH_PREFIX = 'push:';

/** Every request channel a paired phone may call. */
export const REMOTE_METHODS = new Set<string>(
  Object.values(IPC).filter((c) => !c.startsWith(PUSH_PREFIX) && !REMOTE_BLOCKED.has(c)),
);
