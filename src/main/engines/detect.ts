import type { EngineId } from '@shared/events';
import type { AuthStatus, EngineAdapter } from './types';
import { runProcess } from '../process/runner';

export type Exec = (command: string, args: string[]) => Promise<{ stdout: string; exitCode: number | null }>;

export interface EngineStatus {
  id: EngineId;
  installed: boolean;
  path?: string;
  version?: string;
  auth?: AuthStatus;
  installHint?: string;
}

/** Runs a command to completion and returns its stdout (with a timeout, since this runs at startup). */
export const execCapture: Exec = (command, args) => {
  const out: string[] = [];
  const run = runProcess({ command, args, cwd: process.cwd(), env: { NO_COLOR: '1' } }, { onLine: (l) => out.push(l) });
  const timer = setTimeout(() => run.cancel(), 15_000);
  return run.done.then((r) => {
    clearTimeout(timer);
    return { stdout: out.join('\n'), exitCode: r.exitCode };
  });
};

/** Finds the engine's CLI and reports its version and sign-in status. */
export async function detectEngine(
  engine: EngineAdapter,
  deps: { resolve: (engine: EngineAdapter) => string | null; exec?: Exec },
): Promise<EngineStatus> {
  const exec = deps.exec ?? execCapture;
  const path = deps.resolve(engine);
  if (!path) return { id: engine.id, installed: false, installHint: engine.installHint };

  let version: string | undefined;
  try {
    const v = await exec(path, ['--version']);
    version = /\d+\.\d+\.\d+(?:[-+][\w.]+)?/.exec(v.stdout)?.[0];
  } catch {
    /* version is optional */
  }

  let auth: AuthStatus;
  if (engine.authStatusArgs.length === 0) {
    auth = engine.parseAuthStatus('', 0);
  } else {
    try {
      const a = await exec(path, engine.authStatusArgs);
      auth = engine.parseAuthStatus(a.stdout, a.exitCode);
    } catch (e) {
      auth = { loggedIn: false, detail: String(e) };
    }
  }
  return { id: engine.id, installed: true, path, ...(version ? { version } : {}), auth };
}
