// IPC contract shared by main, preload and renderer. Everything the renderer can do is listed here.
import type { EngineId, SessionEvent } from './events';
import type { PermissionLevel, SessionMeta } from './sessions';
import type { Settings } from './settings';

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
}

export interface AuthStatus {
  loggedIn: boolean;
  method?: string;
  account?: string;
  expiresAt?: number;
  detail?: string;
}

export interface EngineStatus {
  id: EngineId;
  installed: boolean;
  path?: string;
  version?: string;
  auth?: AuthStatus;
  installHint?: string;
}

export interface StartRequest {
  engine: EngineId;
  mode: 'direct' | 'auto';
  prompt: string;
  cwd: string;
  permission: PermissionLevel;
  model?: string;
  title?: string;
}

export type RouteMode = 'auto' | 'cloud' | 'local';

export interface RouterSnapshot {
  mode: RouteMode;
  online: boolean;
  backend: 'cloud' | 'local';
  latencyMs: number | null;
  reason: string;
  since: number;
  fails: number;
  goods: number;
  holdUntil: number;
}

export interface RouterStatus {
  running: boolean;
  url?: string;
  snapshot?: RouterSnapshot;
  error?: string;
}

export interface LocalStatus {
  url: string;
  healthy: boolean;
  detail?: string;
}

export interface BatteryStatus {
  percent: number;
  charging: boolean;
  /** Net power draw from the battery in watts, when known (positive = draining). */
  drainW?: number;
}

export interface SystemStatus {
  battery: BatteryStatus | null;
}

export interface RemoteDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
}

/** Phone access state (docs/REMOTE.md). */
export interface RemoteStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  /** URLs a phone on the same network can open. */
  urls: string[];
  devices: RemoteDevice[];
  error?: string;
}

export interface PairingInfo {
  /** First LAN URL + "/#pair=<token>". */
  url: string;
  /** 6-digit code to type instead of scanning. */
  code: string;
  expiresAt: number;
  /** SVG markup of a QR code for `url`. */
  qrSvg: string;
}

/** Channel names: one per request, plus push events from main. */
export const IPC = {
  appInfo: 'app:info',
  enginesList: 'engines:list',
  enginesLogin: 'engines:login',
  sessionsList: 'sessions:list',
  sessionsEvents: 'sessions:events',
  sessionsStart: 'sessions:start',
  sessionsFollowUp: 'sessions:followUp',
  sessionsCancel: 'sessions:cancel',
  sessionsRemove: 'sessions:remove',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  pickFolder: 'system:pickFolder',
  systemStatus: 'system:status',
  routerStatus: 'router:status',
  routerSetMode: 'router:setMode',
  localStatus: 'local:status',
  localStart: 'local:start',
  remoteStatus: 'remote:status',
  remoteSetEnabled: 'remote:setEnabled',
  remoteStartPairing: 'remote:startPairing',
  remoteRevoke: 'remote:revoke',
  // main → renderer
  onSessionEvent: 'push:sessionEvent',
  onSessionMeta: 'push:sessionMeta',
  onRouter: 'push:router',
  onSystem: 'push:system',
  onRemote: 'push:remote',
} as const;

export type Unsubscribe = () => void;

/** The API the preload script exposes as `window.switchboard`, and the web client implements over HTTP. */
export interface SwitchboardApi {
  /** True in a phone/browser (web transport); absent on the desktop. */
  isRemote?: boolean;
  appInfo(): Promise<AppInfo>;
  engines: {
    list(refresh?: boolean): Promise<EngineStatus[]>;
    /** Opens the engine's own sign-in flow in a terminal window. */
    login(id: EngineId): Promise<void>;
  };
  sessions: {
    list(): Promise<SessionMeta[]>;
    events(id: string): Promise<SessionEvent[]>;
    start(req: StartRequest): Promise<SessionMeta>;
    followUp(id: string, prompt: string): Promise<SessionMeta>;
    cancel(id: string): Promise<void>;
    remove(id: string): Promise<void>;
  };
  settings: {
    get(): Promise<Settings>;
    update(patch: Partial<Settings>): Promise<Settings>;
  };
  system: {
    pickFolder(): Promise<string | null>;
    status(): Promise<SystemStatus>;
  };
  router: {
    status(): Promise<RouterStatus>;
    setMode(mode: RouteMode): Promise<RouterStatus>;
  };
  local: {
    status(): Promise<LocalStatus>;
    start(): Promise<LocalStatus>;
  };
  /** Phone access management (desktop only; the web client rejects these). */
  remote: {
    status(): Promise<RemoteStatus>;
    setEnabled(enabled: boolean): Promise<RemoteStatus>;
    startPairing(): Promise<PairingInfo>;
    revoke(deviceId: string): Promise<RemoteStatus>;
  };
  on: {
    remote(cb: (status: RemoteStatus) => void): Unsubscribe;
    sessionEvent(cb: (sessionId: string, event: SessionEvent) => void): Unsubscribe;
    sessionMeta(cb: (meta: SessionMeta) => void): Unsubscribe;
    router(cb: (status: RouterStatus) => void): Unsubscribe;
    system(cb: (status: SystemStatus) => void): Unsubscribe;
  };
}
