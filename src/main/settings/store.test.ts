import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from './store';
import { DEFAULT_SETTINGS } from '@shared/settings';

const dir = () => mkdtempSync(join(tmpdir(), 'sb-settings-'));

describe('SettingsStore', () => {
  it('returns defaults when there is no file', () => {
    expect(new SettingsStore(dir()).load()).toEqual(DEFAULT_SETTINGS);
  });

  it('saves and loads, filling missing fields from defaults', () => {
    const d = dir();
    writeFileSync(
      join(d, 'settings.json'),
      JSON.stringify({ defaultEngine: 'codex', local: { model: 'qwen3.6-local' } }),
    );
    const s = new SettingsStore(d).load();
    expect(s.defaultEngine).toBe('codex');
    expect(s.local.model).toBe('qwen3.6-local');
    expect(s.local.baseUrl).toBe('http://127.0.0.1:8080');
    expect(s.router.maxLatencyMs).toBe(2000);
  });

  it('update merges a patch, persists it, and returns the new settings', () => {
    const d = dir();
    const store = new SettingsStore(d);
    const next = store.update({ stallMinutes: 9, engines: { ...DEFAULT_SETTINGS.engines, claude: { model: 'opus' } } });
    expect(next.stallMinutes).toBe(9);
    expect(new SettingsStore(d).load().engines.claude.model).toBe('opus');
  });

  it('rejects an invalid patch and keeps the old settings', () => {
    const d = dir();
    const store = new SettingsStore(d);
    expect(() => store.update({ stallMinutes: -3 } as never)).toThrow();
    expect(store.load().stallMinutes).toBe(DEFAULT_SETTINGS.stallMinutes);
  });

  it('backs up a corrupt file and falls back to defaults', () => {
    const d = dir();
    writeFileSync(join(d, 'settings.json'), '{ not json');
    const store = new SettingsStore(d);
    expect(store.load()).toEqual(DEFAULT_SETTINGS);
    expect(store.lastWarning).toMatch(/corrupt/i);
    expect(readdirSync(d).some((f) => f.startsWith('settings.json.corrupt-'))).toBe(true);
  });

  it('writes atomically (no temp file left behind)', () => {
    const d = dir();
    new SettingsStore(d).update({ stallMinutes: 7 });
    expect(readdirSync(d)).toEqual(['settings.json']);
    expect(JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8')).stallMinutes).toBe(7);
  });
});
