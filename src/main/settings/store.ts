import { join } from 'node:path';
import { SettingsSchema, type Settings } from '@shared/settings';
import { backupCorrupt, readJson, writeAtomic } from '../util/files';

/** Settings in `<dir>/settings.json`, validated and filled with defaults on every load. */
export class SettingsStore {
  private readonly path: string;
  /** Set when the last load had to recover from a bad file. */
  lastWarning: string | undefined;

  constructor(dir: string) {
    this.path = join(dir, 'settings.json');
  }

  load(): Settings {
    const read = readJson(this.path);
    if (read.ok) {
      const parsed = SettingsSchema.safeParse(read.value);
      if (parsed.success) return parsed.data;
      this.lastWarning = `settings.json was invalid (${parsed.error.issues[0]?.message}); a backup was kept and defaults used`;
      backupCorrupt(this.path);
    } else if (read.reason === 'corrupt') {
      this.lastWarning = 'settings.json was corrupt; a backup was kept and defaults used';
      backupCorrupt(this.path);
    }
    return SettingsSchema.parse({});
  }

  /** Merges a shallow patch (top-level keys replace), validates, saves and returns the result. */
  update(patch: Partial<Settings>): Settings {
    const next = SettingsSchema.parse({ ...this.load(), ...patch });
    writeAtomic(this.path, JSON.stringify(next, null, 2));
    return next;
  }
}
