import type { EngineId } from '@shared/events';

export const ENGINE_LABEL: Record<EngineId | 'auto', string> = {
  auto: 'Auto',
  claude: 'Claude Code',
  codex: 'Codex',
  qwen: 'Local (Qwen)',
};

export const ENGINE_COLOR: Record<EngineId | 'auto', string> = {
  auto: 'var(--text)',
  claude: 'var(--claude)',
  codex: 'var(--codex)',
  qwen: 'var(--local)',
};

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} m ${s % 60} s`;
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

export function money(usd: number): string {
  return usd === 0 ? '$0.00' : usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}

/** The file name and its folder, for compact display. */
export function splitPath(path: string): { name: string; dir: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i < 0 ? { name: path, dir: '' } : { name: path.slice(i + 1), dir: path.slice(0, i) };
}
