import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SwitchboardApi } from '@shared/ipc';

const api: SwitchboardApi = {
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
};

contextBridge.exposeInMainWorld('switchboard', api);
