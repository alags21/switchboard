import type { SwitchboardApi } from '@shared/ipc';

export const api: SwitchboardApi = window.switchboard;

/** The message of an error thrown in the main process, without Electron's "Error invoking remote method" prefix. */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
