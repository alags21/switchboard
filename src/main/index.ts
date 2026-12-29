import { appendFile, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import { IPC } from '@shared/ipc';
import { registerIpc } from './ipc';
import { createRouterService } from './router/service';
import { Services } from './services';
import { readBattery } from './system/battery';

// Tests point the app at temporary data and fake engines (docs/UI.md, "E2E setup").
if (process.env.SWITCHBOARD_USER_DATA) app.setPath('userData', process.env.SWITCHBOARD_USER_DATA);
app.setAppUserModelId('com.alags21.switchboard');

let mainWindow: BrowserWindow | undefined;

function send(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 960,
    minHeight: 600,
    title: 'Switchboard',
    backgroundColor: '#0E0F11',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  // Links open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:') && !url.startsWith(process.env.ELECTRON_RENDERER_URL ?? '\0')) e.preventDefault();
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
  return win;
}

/** Starts the Auto-mode router; the app works without it (Auto is then unavailable, with the reason shown). */
async function startRouterService(services: Services): Promise<void> {
  const logDir = join(app.getPath('userData'), 'logs');
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, 'router.log');
  const log = (line: string) => appendFile(logFile, `${new Date().toISOString()} ${line}\n`, () => {});
  const settings = services.settings.load();
  try {
    services.router = await createRouterService({
      router: settings.router,
      local: settings.local,
      log,
      onRouteChange: (change) => services.sessions.routeChanged(change),
    });
    services.router.onChange((status) => send(IPC.onRouter, status));
    send(IPC.onRouter, services.router.status());
    // Latency changes on every probe; refresh the UI's view of it regularly.
    setInterval(() => send(IPC.onRouter, services.router.status()), 5000).unref();
  } catch (e) {
    log(`router failed to start: ${String(e)}`);
    send(IPC.onRouter, { running: false, error: `The router could not start: ${String(e)}` });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    const services = new Services({
      userDataDir: app.getPath('userData'),
      ...(process.env.SWITCHBOARD_BIN_DIR ? { binDir: process.env.SWITCHBOARD_BIN_DIR } : {}),
      onSessionEvent: (id, event) => send(IPC.onSessionEvent, id, event),
      onSessionMeta: (meta) => send(IPC.onSessionMeta, meta),
    });
    registerIpc(services, () => mainWindow);
    mainWindow = createWindow();
    if (!process.env.SWITCHBOARD_NO_ROUTER) void startRouterService(services);
    const sampleSystem = async () => {
      services.system = { battery: await readBattery() };
      send(IPC.onSystem, services.system);
    };
    void sampleSystem();
    setInterval(() => void sampleSystem(), 20_000).unref();

    let quitting = false;
    app.on('before-quit', (e) => {
      if (quitting) return;
      e.preventDefault();
      quitting = true;
      void services.shutdown().finally(() => app.quit());
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
