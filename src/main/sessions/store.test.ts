import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore, type SessionMeta } from './store';
import type { SessionEvent } from '@shared/events';

const dir = () => mkdtempSync(join(tmpdir(), 'sb-sessions-'));

const meta = (over: Partial<SessionMeta> = {}): SessionMeta => ({
  id: 's1',
  title: 'Fix the bug',
  engine: 'claude',
  mode: 'direct',
  cwd: 'C:\\work\\demo',
  permission: 'auto-edit',
  status: 'running',
  createdAt: 1000,
  updatedAt: 1000,
  turns: 1,
  ...over,
});

const ev = (seq: number, text: string): SessionEvent => ({ type: 'message', text, seq, ts: 1000 + seq, turn: 1 });

describe('SessionStore', () => {
  it('creates sessions, appends events and reads them back in order', () => {
    const d = dir();
    const store = new SessionStore(d);
    store.create(meta());
    store.append('s1', [ev(1, 'a'), ev(2, 'b')]);
    store.append('s1', [ev(3, 'c')]);
    expect(store.events('s1').map((e) => (e as { text: string }).text)).toEqual(['a', 'b', 'c']);
    expect(new SessionStore(d).events('s1')).toHaveLength(3);
  });

  it('lists sessions newest first and updates metadata', () => {
    const store = new SessionStore(dir());
    store.create(meta({ id: 'old', createdAt: 1, updatedAt: 1 }));
    store.create(meta({ id: 'new', createdAt: 2, updatedAt: 2 }));
    store.update('old', { status: 'idle', updatedAt: 3, engineSessionId: 'abc' });
    expect(store.list().map((m) => m.id)).toEqual(['old', 'new']);
    expect(store.get('old')).toMatchObject({ status: 'idle', engineSessionId: 'abc' });
  });

  it('marks sessions that were running or queued as interrupted when reopened (app crashed)', () => {
    const d = dir();
    const store = new SessionStore(d);
    store.create(meta({ id: 'a', status: 'running' }));
    store.create(meta({ id: 'b', status: 'queued' }));
    store.create(meta({ id: 'c', status: 'idle' }));
    const reopened = new SessionStore(d);
    expect(reopened.get('a')?.status).toBe('interrupted');
    expect(reopened.get('b')?.status).toBe('interrupted');
    expect(reopened.get('c')?.status).toBe('idle');
  });

  it('skips a torn last line in an event log', () => {
    const d = dir();
    const store = new SessionStore(d);
    store.create(meta());
    store.append('s1', [ev(1, 'ok')]);
    writeFileSync(join(d, 's1.jsonl'), JSON.stringify(ev(1, 'ok')) + '\n{"type":"mess', { flag: 'w' });
    expect(new SessionStore(d).events('s1')).toHaveLength(1);
  });

  it('rebuilds a corrupt index from the event logs and keeps a backup', () => {
    const d = dir();
    const store = new SessionStore(d);
    store.create(meta({ id: 'x1', title: 'First task' }));
    store.append('x1', [ev(1, 'hello')]);
    writeFileSync(join(d, 'index.json'), 'garbage');
    const rebuilt = new SessionStore(d);
    expect(rebuilt.list().map((m) => m.id)).toEqual(['x1']);
    expect(rebuilt.lastWarning).toMatch(/rebuilt/i);
    expect(readdirSync(d).some((f) => f.startsWith('index.json.corrupt-'))).toBe(true);
  });

  it('deletes a session and its log', () => {
    const d = dir();
    const store = new SessionStore(d);
    store.create(meta());
    store.append('s1', [ev(1, 'a')]);
    store.remove('s1');
    expect(store.get('s1')).toBeUndefined();
    expect(readdirSync(d).filter((f) => f.endsWith('.jsonl'))).toEqual([]);
  });

  it('refuses ids that could escape the folder', () => {
    const store = new SessionStore(dir());
    expect(() => store.create(meta({ id: '..\\evil' }))).toThrow();
    expect(() => store.events('../x')).toThrow();
  });
});
