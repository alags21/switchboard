// Battery level and power draw, per OS. Parsers are pure; readBattery() runs the OS query.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BatteryStatus } from '@shared/ipc';
import { execCapture } from '../engines/detect';

/** PowerShell query: charge level from Win32_Battery, flow from root\wmi BatteryStatus, as one JSON line. */
export const BATTERY_SCRIPT = [
  '$b = Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus -ErrorAction SilentlyContinue | Select-Object -First 1;',
  '$w = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1;',
  '[pscustomobject]@{ percent = $w.EstimatedChargeRemaining; online = $b.PowerOnline; charging = $b.Charging;',
  'dischargeMw = $b.DischargeRate; chargeMw = $b.ChargeRate } | ConvertTo-Json -Compress',
].join(' ');

export function parseWindowsBattery(stdout: string): BatteryStatus | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof j.percent !== 'number') return null;
  const charging = j.charging === true;
  const drainMw = typeof j.dischargeMw === 'number' ? j.dischargeMw : 0;
  return {
    percent: j.percent,
    charging,
    ...(!charging && j.online !== true && drainMw > 0 ? { drainW: Math.round(drainMw / 100) / 10 } : {}),
  };
}

export function parseMacBattery(stdout: string): BatteryStatus | null {
  const m = /(\d+)%;\s*([a-z ]+);/i.exec(stdout);
  if (!m) return null;
  const state = m[2]!.trim().toLowerCase();
  return { percent: Number(m[1]), charging: state === 'charging' };
}

export function parseLinuxBattery(files: {
  capacity?: string;
  status?: string;
  power_now?: string;
}): BatteryStatus | null {
  if (!files.capacity) return null;
  const percent = Number(files.capacity.trim());
  if (!Number.isFinite(percent)) return null;
  const status = (files.status ?? '').trim().toLowerCase();
  const power = Number((files.power_now ?? '').trim());
  return {
    percent,
    charging: status === 'charging',
    ...(status === 'discharging' && power > 0 ? { drainW: Math.round(power / 100_000) / 10 } : {}),
  };
}

/** Reads the battery once. Null on machines without one or when the query fails. */
export async function readBattery(): Promise<BatteryStatus | null> {
  try {
    if (process.platform === 'win32') {
      const r = await execCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BATTERY_SCRIPT]);
      return parseWindowsBattery(r.stdout);
    }
    if (process.platform === 'darwin') {
      return parseMacBattery((await execCapture('pmset', ['-g', 'batt'])).stdout);
    }
    const base = '/sys/class/power_supply';
    const bat = readdirSync(base).find((d) => d.startsWith('BAT'));
    if (!bat) return null;
    const read = (f: string) => {
      try {
        return readFileSync(join(base, bat, f), 'utf8');
      } catch {
        return undefined;
      }
    };
    const files = { capacity: read('capacity'), status: read('status'), power_now: read('power_now') };
    return parseLinuxBattery(
      Object.fromEntries(Object.entries(files).filter(([, v]) => v !== undefined)) as Record<string, string>,
    );
  } catch {
    return null;
  }
}
