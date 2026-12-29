import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';

export interface ResolveOptions {
  platform: NodeJS.Platform | string;
  env: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  /** An absolute path the user configured; used when it exists. */
  override?: string;
  /** Also look in common install folders missing from PATH (default true). */
  searchKnownDirs?: boolean;
}

/** Folders CLIs are commonly installed in but that may be missing from PATH (e.g. app launched from the Start menu). */
export function knownDirs(platform: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const home = env.USERPROFILE ?? '';
    const appData = env.APPDATA ?? (home && win32.join(home, 'AppData', 'Roaming'));
    const local = env.LOCALAPPDATA ?? (home && win32.join(home, 'AppData', 'Local'));
    return [
      appData && win32.join(appData, 'npm'),
      home && win32.join(home, '.local', 'bin'),
      local && win32.join(local, 'Programs', 'claude'),
      local && win32.join(local, 'Volta', 'bin'),
      home && win32.join(home, 'scoop', 'shims'),
      env.ProgramFiles && win32.join(env.ProgramFiles, 'nodejs'),
    ].filter((d): d is string => Boolean(d));
  }
  const home = env.HOME ?? '';
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    home && posix.join(home, '.local', 'bin'),
    home && posix.join(home, '.npm-global', 'bin'),
    home && posix.join(home, '.volta', 'bin'),
    '/usr/bin',
  ].filter((d): d is string => Boolean(d));
}

/**
 * Finds an executable: the override, then PATH, then known install folders. On Windows only PATHEXT extensions
 * count (npm also writes an extensionless sh shim that Windows cannot run).
 */
export function resolveBinary(name: string, opts: ResolveOptions): string | null {
  const exists = opts.exists ?? existsSync;
  if (opts.override && exists(opts.override)) return opts.override;

  const isWin = opts.platform === 'win32';
  const path = isWin ? win32 : posix;
  const pathVar = opts.env.PATH ?? opts.env.Path ?? '';
  const known = opts.searchKnownDirs === false ? [] : knownDirs(String(opts.platform), opts.env);
  const dirs = [...pathVar.split(isWin ? ';' : ':'), ...known].filter(Boolean);
  const exts = isWin
    ? (opts.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .filter(Boolean)
        .map((e) => e.toLowerCase())
    : [''];
  const hasExt = isWin && exts.some((e) => name.toLowerCase().endsWith(e));

  for (const dir of dirs) {
    for (const ext of hasExt ? [''] : exts) {
      const candidate = path.join(dir, name + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}
