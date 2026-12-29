import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Writes a file via a temp file and rename, so a crash never leaves a half-written file. */
export function writeAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** Reads JSON. Returns `missing` if the file doesn't exist, `corrupt` if it can't be parsed. */
export function readJson(path: string): { ok: true; value: unknown } | { ok: false; reason: 'missing' | 'corrupt' } {
  if (!existsSync(path)) return { ok: false, reason: 'missing' };
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) as unknown };
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}

/** Moves a broken file aside as `<name>.corrupt-<time>` and returns the new name. */
export function backupCorrupt(path: string): string {
  const backup = `${path}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  renameSync(path, backup);
  return backup;
}
