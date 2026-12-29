import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { LineSplitter } from './line-splitter';

export interface ProcessSpec {
  command: string;
  args: string[];
  cwd: string;
  /** Merged over process.env. */
  env: Record<string, string>;
}

export interface RunHandlers {
  onLine?: (line: string) => void;
  onStderr?: (line: string) => void;
  /** Called once each time the process has printed nothing (stdout or stderr) for `silenceMs`. */
  onSilence?: (silentMs: number) => void;
  silenceMs?: number;
}

export interface RunResult {
  exitCode: number | null;
  cancelled: boolean;
  /** Set when the process could not start or failed abnormally. */
  error?: string;
}

export interface RunningProcess {
  pid: number | undefined;
  done: Promise<RunResult>;
  cancel(): void;
}

/**
 * Starts a process with stdin closed and streams its output line by line. Uses cross-spawn so Windows .cmd shims run
 * with safely escaped arguments (Node refuses to spawn .cmd files without a shell).
 */
export function runProcess(spec: ProcessSpec, handlers: RunHandlers = {}): RunningProcess {
  let cancelled = false;
  let child: ChildProcess;
  let silenceTimer: NodeJS.Timeout | undefined;
  const out = new LineSplitter();
  const err = new LineSplitter();

  const touch = () => {
    if (!handlers.onSilence || !handlers.silenceMs) return;
    if (silenceTimer) clearTimeout(silenceTimer);
    const ms = handlers.silenceMs;
    silenceTimer = setTimeout(function fire() {
      handlers.onSilence?.(ms);
      silenceTimer = setTimeout(fire, ms);
    }, ms);
  };

  const done = new Promise<RunResult>((resolve) => {
    try {
      child = crossSpawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32', // own process group on POSIX, so the tree can be killed
      });
    } catch (e) {
      resolve({ exitCode: null, cancelled: false, error: String(e) });
      return;
    }
    child.stdin?.end();
    touch();
    child.stdout?.on('data', (chunk: Buffer) => {
      touch();
      for (const line of out.push(chunk)) handlers.onLine?.(line);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      touch();
      for (const line of err.push(chunk)) handlers.onStderr?.(line);
    });
    let startError: string | undefined;
    child.on('error', (e) => {
      startError = e.message;
    });
    child.on('close', (code) => {
      if (silenceTimer) clearTimeout(silenceTimer);
      for (const line of out.end()) handlers.onLine?.(line);
      for (const line of err.end()) handlers.onStderr?.(line);
      resolve({ exitCode: startError ? null : code, cancelled, ...(startError ? { error: startError } : {}) });
    });
  });

  return {
    get pid() {
      return child?.pid;
    },
    done,
    cancel() {
      if (cancelled || !child?.pid) return;
      cancelled = true;
      killTree(child.pid);
    },
  };
}

/** Kills a process and all its descendants. */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
