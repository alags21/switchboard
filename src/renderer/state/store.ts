// App state: one store, fed by IPC requests and the main process's push events.
import { useSyncExternalStore } from 'react';
import type { SessionEvent } from '@shared/events';
import type { EngineStatus, LocalStatus, RouterStatus, SystemStatus } from '@shared/ipc';
import type { SessionMeta } from '@shared/sessions';
import type { Settings } from '@shared/settings';
import { api } from '../api';

export type View = 'sessions' | 'dispatch' | 'metrics' | 'settings';

export interface AppState {
  view: View;
  sessions: SessionMeta[];
  selectedId?: string;
  /** Events of sessions that have been opened, by session id. */
  events: Record<string, SessionEvent[]>;
  engines: EngineStatus[];
  enginesLoading: boolean;
  settings?: Settings;
  router: RouterStatus;
  local?: LocalStatus;
  system: SystemStatus;
  showDetails: boolean;
}

type Listener = () => void;

export class AppStore {
  private state: AppState = {
    view: 'sessions',
    sessions: [],
    events: {},
    engines: [],
    enginesLoading: true,
    router: { running: false },
    system: { battery: null },
    showDetails: false,
  };
  private listeners = new Set<Listener>();

  getState = (): AppState => this.state;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  async init(): Promise<void> {
    api.on.sessionMeta((meta) => this.upsertMeta(meta));
    api.on.sessionEvent((id, event) => this.addEvent(id, event));
    api.on.router((router) => this.set({ router }));
    api.on.system((system) => this.set({ system }));
    const [sessions, settings, router, system] = await Promise.all([
      api.sessions.list(),
      api.settings.get(),
      api.router.status(),
      api.system.status(),
    ]);
    this.set({ sessions, settings, router, system });
    if (sessions[0]) void this.select(sessions[0].id);
    void this.refreshEngines(false);
    void this.refreshLocal();
  }

  setView(view: View) {
    this.set({ view });
  }

  toggleDetails() {
    this.set({ showDetails: !this.state.showDetails });
  }

  async refreshEngines(refresh = true) {
    this.set({ enginesLoading: true });
    try {
      this.set({ engines: await api.engines.list(refresh) });
    } finally {
      this.set({ enginesLoading: false });
    }
  }

  async refreshLocal() {
    this.set({ local: await api.local.status() });
  }

  async refreshRouter() {
    this.set({ router: await api.router.status() });
  }

  setSettings(settings: Settings) {
    this.set({ settings });
  }

  async select(id: string) {
    this.set({ selectedId: id, view: 'sessions' });
    if (!this.state.events[id]) {
      const events = await api.sessions.events(id);
      // Merge with any pushed while loading.
      const pushed: SessionEvent[] = (this.state.events as Record<string, SessionEvent[] | undefined>)[id] ?? [];
      const seen = new Set(events.map((e) => e.seq));
      this.set({ events: { ...this.state.events, [id]: [...events, ...pushed.filter((e) => !seen.has(e.seq))] } });
    }
  }

  upsertMeta(meta: SessionMeta) {
    const others = this.state.sessions.filter((s) => s.id !== meta.id);
    this.set({ sessions: [meta, ...others].sort((a, b) => b.updatedAt - a.updatedAt) });
  }

  addEvent(id: string, event: SessionEvent) {
    const list = this.state.events[id];
    if (!list && this.state.selectedId !== id) return; // loaded from disk when opened
    if (list?.some((e) => e.seq === event.seq)) return;
    this.set({ events: { ...this.state.events, [id]: [...(list ?? []), event] } });
  }

  removeLocal(id: string) {
    const { [id]: _gone, ...events } = this.state.events;
    const sessions = this.state.sessions.filter((s) => s.id !== id);
    this.set({ sessions, events, selectedId: sessions[0]?.id });
  }
}

export const store = new AppStore();

export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
