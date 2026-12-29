import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type SwitchboardApi, type Unsubscribe } from '@shared/ipc';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): Unsubscribe {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const api: SwitchboardApi = {
  appInfo: () => invoke(IPC.appInfo),
  engines: {
    list: (refresh) => invoke(IPC.enginesList, refresh === true),
    login: (id) => invoke(IPC.enginesLogin, id),
  },
  sessions: {
    list: () => invoke(IPC.sessionsList),
    events: (id) => invoke(IPC.sessionsEvents, id),
    start: (req) => invoke(IPC.sessionsStart, req),
    followUp: (id, prompt) => invoke(IPC.sessionsFollowUp, id, prompt),
    cancel: (id) => invoke(IPC.sessionsCancel, id),
    remove: (id) => invoke(IPC.sessionsRemove, id),
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    update: (patch) => invoke(IPC.settingsUpdate, patch),
  },
  system: {
    pickFolder: () => invoke(IPC.pickFolder),
    status: () => invoke(IPC.systemStatus),
  },
  router: {
    status: () => invoke(IPC.routerStatus),
    setMode: (mode) => invoke(IPC.routerSetMode, mode),
  },
  local: {
    status: () => invoke(IPC.localStatus),
    start: () => invoke(IPC.localStart),
  },
  remote: {
    status: () => invoke(IPC.remoteStatus),
    setEnabled: (enabled) => invoke(IPC.remoteSetEnabled, enabled),
    startPairing: () => invoke(IPC.remoteStartPairing),
    revoke: (id) => invoke(IPC.remoteRevoke, id),
  },
  on: {
    remote: (cb) => listen(IPC.onRemote, cb),
    sessionEvent: (cb) => listen(IPC.onSessionEvent, cb),
    sessionMeta: (cb) => listen(IPC.onSessionMeta, cb),
    router: (cb) => listen(IPC.onRouter, cb),
    system: (cb) => listen(IPC.onSystem, cb),
  },
};

contextBridge.exposeInMainWorld('switchboard', api);
