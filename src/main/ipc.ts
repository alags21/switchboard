// Registers every IPC handler. The renderer can only do what is listed in src/shared/ipc.ts.
import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { IPC, type AppInfo, type RouteMode, type StartRequest } from '@shared/ipc';
import type { EngineId } from '@shared/events';
import type { Settings } from '@shared/settings';
import type { Services } from './services';

export function registerIpc(services: Services, getWindow: () => BrowserWindow | undefined): void {
  const handle = (channel: string, fn: (...args: never[]) => unknown) =>
    ipcMain.handle(channel, (_e, ...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args));

  handle(IPC.appInfo, (): AppInfo => ({ name: 'Switchboard', version: app.getVersion(), platform: process.platform }));
  handle(IPC.enginesList, (refresh: boolean) => services.engines(refresh));
  handle(IPC.enginesLogin, (id: EngineId) => services.login(id));
  handle(IPC.sessionsList, () => services.sessions.list());
  handle(IPC.sessionsEvents, (id: string) => services.sessions.events(id));
  handle(IPC.sessionsStart, (req: StartRequest) => services.start(req));
  handle(IPC.sessionsFollowUp, (id: string, prompt: string) => services.sessions.followUp(id, prompt));
  handle(IPC.sessionsCancel, (id: string) => services.sessions.cancel(id));
  handle(IPC.sessionsRemove, (id: string) => {
    services.sessions.cancel(id);
    services.sessions.remove(id);
  });
  handle(IPC.settingsGet, () => services.settings.load());
  handle(IPC.settingsUpdate, (patch: Partial<Settings>) => services.updateSettings(patch));
  handle(IPC.pickFolder, async () => {
    const win = getWindow();
    const options = { properties: ['openDirectory' as const, 'createDirectory' as const] };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle(IPC.systemStatus, () => services.systemStatus());
  handle(IPC.routerStatus, () => services.router.status());
  handle(IPC.routerSetMode, (mode: RouteMode) => services.router.setMode(mode));
  handle(IPC.localStatus, () => services.localStatus());
  handle(IPC.localStart, () => services.startLocal());
}
