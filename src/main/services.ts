// Composes the main-process services. The IPC layer (ipc.ts) and tests use this; it knows nothing about windows.
import { join } from 'node:path';
import type { EngineId, SessionEvent } from '@shared/events';
import type { EngineStatus, LocalStatus, RouterStatus, RouteMode, StartRequest, SystemStatus } from '@shared/ipc';
import type { SessionMeta } from '@shared/sessions';
import type { Settings } from '@shared/settings';
import { detectEngine } from './engines/detect';
import { ENGINES } from './engines/registry';
import { resolveBinary } from './process/binaries';
import { SessionManager } from './sessions/manager';
import { SessionStore } from './sessions/store';
import { SettingsStore } from './settings/store';
import { openInTerminal } from './system/terminal';

/** What Auto mode needs from the router. */
export interface RouterService {
  status(): RouterStatus;
  setMode(mode: RouteMode): RouterStatus;
  /** Environment for Claude Code in Auto mode, or null when the router isn't running. */
  env(): Record<string, string> | null;
  onChange(cb: (status: RouterStatus) => void): void;
  stop(): Promise<void>;
}

export const NO_ROUTER: RouterService = {
  status: () => ({ running: false, error: 'The router is not running.' }),
  setMode: () => ({ running: false, error: 'The router is not running.' }),
  env: () => null,
  onChange: () => {},
  stop: async () => {},
};

export interface ServiceOptions {
  userDataDir: string;
  /** Only look for engine CLIs here (E2E tests with fake engines). */
  binDir?: string;
  router?: RouterService;
  onSessionEvent: (sessionId: string, event: SessionEvent) => void;
  onSessionMeta: (meta: SessionMeta) => void;
}

export class Services {
  readonly settings: SettingsStore;
  readonly sessions: SessionManager;
  router: RouterService;
  private engineCache: EngineStatus[] | null = null;
  private readonly binDir: string | undefined;

  constructor(opts: ServiceOptions) {
    this.binDir = opts.binDir;
    this.router = opts.router ?? NO_ROUTER;
    this.settings = new SettingsStore(opts.userDataDir);
    const settings = this.settings.load();
    this.sessions = new SessionManager({
      store: new SessionStore(join(opts.userDataDir, 'sessions')),
      resolveBinary: (id) => this.binaryFor(id),
      autoEnv: () => this.router.env(),
      extraEnv: (engine) => this.engineEnv(engine),
      stallMs: settings.stallMinutes * 60_000,
      onEvent: opts.onSessionEvent,
      onMeta: opts.onSessionMeta,
    });
  }

  /**
   * Environment for an engine run. Qwen Code gets the local server from Switchboard's settings through its standard
   * OPENAI_* variables, unless the user already set them (Qwen Code's own settings file still takes precedence).
   */
  engineEnv(id: EngineId): Record<string, string> {
    if (id !== 'qwen') return {};
    const local = this.settings.load().local;
    const env: Record<string, string> = {};
    if (!process.env.OPENAI_BASE_URL) env.OPENAI_BASE_URL = `${local.baseUrl.replace(/\/+$/, '')}/v1`;
    if (!process.env.OPENAI_API_KEY) env.OPENAI_API_KEY = 'local';
    if (!process.env.OPENAI_MODEL) env.OPENAI_MODEL = local.model;
    return env;
  }

  binaryFor(id: EngineId): string | null {
    const engine = ENGINES[id];
    const override = this.settings.load().engines[id]?.path;
    if (this.binDir) {
      return resolveBinary(engine.binary, {
        platform: process.platform,
        env: { PATH: this.binDir, PATHEXT: process.env.PATHEXT },
        searchKnownDirs: false,
      });
    }
    return resolveBinary(engine.binary, {
      platform: process.platform,
      env: process.env,
      ...(override ? { override } : {}),
    });
  }

  async engines(refresh = false): Promise<EngineStatus[]> {
    if (this.engineCache && !refresh) return this.engineCache;
    this.engineCache = await Promise.all(
      Object.values(ENGINES).map((e) => detectEngine(e, { resolve: () => this.binaryFor(e.id) })),
    );
    return this.engineCache;
  }

  login(id: EngineId): void {
    const engine = ENGINES[id];
    const bin = this.binaryFor(id);
    if (!bin) throw new Error(`${engine.displayName} is not installed. ${engine.installHint}`);
    if (engine.loginArgs.length === 0) throw new Error(`${engine.displayName} needs no sign-in.`);
    openInTerminal(bin, engine.loginArgs, `Sign in to ${engine.displayName}`);
    this.engineCache = null;
  }

  start(req: StartRequest): SessionMeta {
    const meta = this.sessions.start({
      ...req,
      ...(req.model ? {} : this.defaultModel(req.engine)),
    });
    this.rememberProject(req.cwd);
    return meta;
  }

  private defaultModel(id: EngineId): { model?: string } {
    const model = this.settings.load().engines[id]?.model;
    return model ? { model } : {};
  }

  private rememberProject(cwd: string): void {
    const s = this.settings.load();
    const recent = [cwd, ...s.recentProjects.filter((p) => p.toLowerCase() !== cwd.toLowerCase())].slice(0, 10);
    this.settings.update({ recentProjects: recent });
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const next = this.settings.update(patch);
    this.engineCache = null;
    return next;
  }

  async localStatus(): Promise<LocalStatus> {
    const url = this.settings.load().local.baseUrl.replace(/\/+$/, '');
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      const body = (await res.json().catch(() => ({}))) as { status?: string; error?: unknown };
      if (res.ok && body.status === 'ok') return { url, healthy: true };
      return { url, healthy: false, detail: res.status === 503 ? 'Loading the model…' : `HTTP ${res.status}` };
    } catch {
      return { url, healthy: false, detail: 'Not running' };
    }
  }

  async startLocal(): Promise<LocalStatus> {
    const cmd = this.settings.load().local.startCommand;
    if (!cmd) throw new Error('No start command is set for the local model (Settings → Local model).');
    if (process.platform === 'win32') {
      openInTerminal('cmd.exe', ['/c', cmd], 'Local model');
    } else {
      openInTerminal('/bin/sh', ['-c', cmd], 'Local model');
    }
    return this.localStatus();
  }

  /** Latest system sample (updated by the sampler in index.ts). */
  system: SystemStatus = { battery: null };

  systemStatus(): SystemStatus {
    return this.system;
  }

  async shutdown(): Promise<void> {
    this.sessions.shutdown();
    await this.router.stop();
  }
}
