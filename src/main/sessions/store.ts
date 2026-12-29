import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineId, SessionEvent } from '@shared/events';
import type { SessionMeta } from '@shared/sessions';
import { backupCorrupt, readJson, writeAtomic } from '../util/files';

export type { SessionMeta };

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** Session list in `<dir>/index.json`, each session's events in `<dir>/<id>.jsonl` (append-only). */
export class SessionStore {
  private readonly indexPath: string;
  private metas = new Map<string, SessionMeta>();
  lastWarning: string | undefined;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.indexPath = join(dir, 'index.json');
    this.open();
  }

  private open() {
    const read = readJson(this.indexPath);
    if (read.ok && Array.isArray(read.value)) {
      for (const m of read.value as SessionMeta[]) if (m && SAFE_ID.test(m.id)) this.metas.set(m.id, m);
    } else if (read.ok || read.reason === 'corrupt') {
      backupCorrupt(this.indexPath);
      this.rebuild();
      this.lastWarning = 'The session index was corrupt and was rebuilt from the session logs';
    }
    // Anything still running when the app last stopped was interrupted.
    let changed = false;
    for (const m of this.metas.values()) {
      if (m.status === 'running' || m.status === 'queued') {
        m.status = 'interrupted';
        changed = true;
      }
    }
    if (changed || this.lastWarning) this.save();
  }

  /** Recreates minimal metadata from the event logs (title and engine from the first run.started). */
  private rebuild() {
    for (const f of readdirSync(this.dir).filter((n) => n.endsWith('.jsonl'))) {
      const id = f.slice(0, -'.jsonl'.length);
      if (!SAFE_ID.test(id)) continue;
      const events = this.events(id);
      const start = events.find((e) => e.type === 'run.started') as
        (SessionEvent & { engine: EngineId; prompt: string; cwd: string; mode: 'direct' | 'auto' }) | undefined;
      const first = events[0]?.ts ?? 0;
      const last = events.at(-1)?.ts ?? first;
      this.metas.set(id, {
        id,
        title: titleFrom(start?.prompt ?? id),
        engine: start?.engine ?? 'claude',
        mode: start?.mode ?? 'direct',
        cwd: start?.cwd ?? '',
        permission: 'auto-edit',
        status: 'interrupted',
        createdAt: first,
        updatedAt: last,
        turns: Math.max(1, ...events.map((e) => e.turn)),
      });
    }
  }

  private save() {
    writeAtomic(this.indexPath, JSON.stringify([...this.metas.values()], null, 1));
  }

  private logPath(id: string) {
    if (!SAFE_ID.test(id)) throw new Error(`Invalid session id: ${id}`);
    return join(this.dir, `${id}.jsonl`);
  }

  create(meta: SessionMeta): void {
    this.logPath(meta.id);
    this.metas.set(meta.id, { ...meta });
    this.save();
  }

  update(id: string, patch: Partial<SessionMeta>): SessionMeta | undefined {
    const m = this.metas.get(id);
    if (!m) return undefined;
    Object.assign(m, patch);
    this.save();
    return { ...m };
  }

  get(id: string): SessionMeta | undefined {
    const m = this.metas.get(id);
    return m && { ...m };
  }

  /** Newest activity first. */
  list(): SessionMeta[] {
    return [...this.metas.values()].map((m) => ({ ...m })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  append(id: string, events: SessionEvent[]): void {
    if (events.length === 0) return;
    appendFileSync(this.logPath(id), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }

  events(id: string): SessionEvent[] {
    const path = this.logPath(id);
    if (!existsSync(path)) return [];
    const out: SessionEvent[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as SessionEvent);
      } catch {
        // A torn last line from a crash: skip it.
      }
    }
    return out;
  }

  remove(id: string): void {
    rmSync(this.logPath(id), { force: true });
    this.metas.delete(id);
    this.save();
  }
}

/** A session title from its first prompt: the first line, at most 60 characters. */
export function titleFrom(prompt: string): string {
  const line = prompt.trim().split(/\r?\n/)[0] ?? '';
  return line.length > 60 ? `${line.slice(0, 57)}...` : line || 'Untitled';
}
