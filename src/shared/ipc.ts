// IPC contract shared by main, preload and renderer. Every channel the renderer can use is listed here.

export const IPC = {
  appInfo: 'app:info',
} as const;

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
}

/** The API the preload script exposes as `window.switchboard`. */
export interface SwitchboardApi {
  appInfo(): Promise<AppInfo>;
}
