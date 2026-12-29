import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import type { AnyEvent, EngineEvent, EngineId, SessionEvent } from '@shared/events';
import type { PermissionLevel, SessionMeta } from '@shared/sessions';
import { ENGINES, LOCAL_ENGINES } from '../engines/registry';
import { runProcess, type RunningProcess } from '../process/runner';
import { titleFrom, type SessionStore } from './store';

export interface StartRequest {
  engine: EngineId;
  mode: 'direct' | 'auto';
  prompt: string;
  cwd: string;
  permission: PermissionLevel;
  model?: string;
  title?: string;
}

export interface SessionManagerDeps {
  store: SessionStore;
  /** Path to the engine's CLI, or null if it isn't installed. */
  resolveBinary: (engine: EngineId) => string | null;
  /** Environment for Auto mode (the router URL), or null if the router isn't running. */
  autoEnv: () => Record<string, string> | null;
  /** Extra environment for a run of the given engine. */
  extraEnv?: (engine: EngineId) => Record<string, string>;
  /** A run that prints nothing for this long gets a run.stalled event. */
  stallMs: number;
  onEvent: (sessionId: string, event: SessionEvent) => void;
  onMeta: (meta: SessionMeta) => void;
  now?: () => number;
}

interface Pending {
  sessionId: string;
  prompt: string;
  resume: boolean;
}

interface Active {
  run: RunningProcess;
  turnResult?: { ok: boolean };
  fatalError?: string;
  stderrTail: string[];
}

/** Runs sessions: starts engine processes, turns their output into stamped events, handles turns, cancel and queueing. */
export class SessionManager {
  private active = new Map<string, Active>();
  private localQueue: Pending[] = [];
  private seq = new Map<string, number>();
  private waiters = new Map<string, ((m: SessionMeta) => void)[]>();
  private readonly now: () => number;

  constructor(private readonly deps: SessionManagerDeps) {
    this.now = deps.now ?? Date.now;
  }

  list(): SessionMeta[] {
    return this.deps.store.list();
  }

  get(id: string): SessionMeta | undefined {
    return this.deps.store.get(id);
  }

  events(id: string): SessionEvent[] {
    return this.deps.store.events(id);
  }

  start(req: StartRequest): SessionMeta {
    const engine = ENGINES[req.engine];
    if (!engine) throw new Error(`Unknown engine: ${req.engine}`);
    if (req.mode === 'auto' && req.engine !== 'claude') throw new Error('Auto mode runs Claude Code only.');
    if (req.mode === 'auto' && !this.deps.autoEnv())
      throw new Error('Auto mode needs the router, which is not running.');
    if (!this.deps.resolveBinary(req.engine))
      throw new Error(`${engine.displayName} is not installed. ${engine.installHint}`);
    if (!isDir(req.cwd)) throw new Error(`The project folder does not exist: ${req.cwd}`);
    if (!req.prompt.trim()) throw new Error('The task is empty.');

    const now = this.now();
    const meta: SessionMeta = {
      id: randomUUID(),
      title: req.title?.trim() || titleFrom(req.prompt),
      engine: req.engine,
      mode: req.mode,
      cwd: req.cwd,
      permission: req.permission,
      ...(req.model ? { model: req.model } : {}),
      status: 'running',
      createdAt: now,
      updatedAt: now,
      turns: 1,
    };
    if (this.mustQueue(req.engine)) meta.status = 'queued';
    this.deps.store.create(meta);
    this.deps.onMeta(meta);
    if (meta.status === 'queued') this.localQueue.push({ sessionId: meta.id, prompt: req.prompt, resume: false });
    else this.launch(meta.id, req.prompt, false);
    return this.get(meta.id)!;
  }

  followUp(id: string, prompt: string): SessionMeta {
    const meta = this.mustGet(id);
    if (meta.status === 'running' || meta.status === 'queued') throw new Error('This session is still running.');
    if (!meta.engineSessionId)
      throw new Error('This session cannot be continued: the engine never reported a session id.');
    if (!prompt.trim()) throw new Error('The message is empty.');
    const queued = this.mustQueue(meta.engine);
    const next = this.setMeta(id, { turns: meta.turns + 1, status: queued ? 'queued' : 'running' });
    if (queued) this.localQueue.push({ sessionId: id, prompt, resume: true });
    else this.launch(id, prompt, true);
    return next;
  }

  cancel(id: string): void {
    const active = this.active.get(id);
    if (active) {
      active.run.cancel();
      return;
    }
    const i = this.localQueue.findIndex((p) => p.sessionId === id);
    if (i >= 0) {
      this.localQueue.splice(i, 1);
      this.emit(id, { type: 'run.exited', status: 'cancelled', exitCode: null, message: 'Cancelled while queued' });
      this.finish(id, this.setMeta(id, { status: 'cancelled' }));
    }
  }

  /** Records a router switch in every running Auto session's timeline. */
  routeChanged(change: { backend: 'cloud' | 'local'; reason: string }): void {
    for (const id of this.active.keys()) {
      if (this.get(id)?.mode === 'auto') this.emit(id, { type: 'route.changed', ...change });
    }
  }

  /** Deletes a session that isn't running. */
  remove(id: string): void {
    const meta = this.mustGet(id);
    if (meta.status === 'running' || meta.status === 'queued')
      throw new Error('Cancel the session before deleting it.');
    this.deps.store.remove(id);
    this.seq.delete(id);
  }

  /** Cancels everything (app quit). */
  shutdown(): void {
    for (const p of [...this.localQueue]) this.cancel(p.sessionId);
    for (const id of [...this.active.keys()]) this.cancel(id);
  }

  /** Resolves when the session's current turn ends (immediately if it isn't running or queued). */
  waitForTurn(id: string): Promise<SessionMeta> {
    const meta = this.mustGet(id);
    if (meta.status !== 'running' && meta.status !== 'queued') return Promise.resolve(meta);
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]));
  }

  private mustQueue(engine: EngineId): boolean {
    if (!LOCAL_ENGINES.has(engine)) return false;
    const localRunning = [...this.active.keys()].some((sid) => LOCAL_ENGINES.has(this.get(sid)!.engine));
    return localRunning || this.localQueue.length > 0;
  }

  private mustGet(id: string): SessionMeta {
    const m = this.get(id);
    if (!m) throw new Error(`No such session: ${id}`);
    return m;
  }

  private setMeta(id: string, patch: Partial<SessionMeta>): SessionMeta {
    const m = this.deps.store.update(id, { ...patch, updatedAt: this.now() })!;
    this.deps.onMeta(m);
    return m;
  }

  private emit(id: string, event: AnyEvent): void {
    const last = this.seq.get(id) ?? this.deps.store.events(id).at(-1)?.seq ?? 0;
    const meta = this.get(id);
    const stamped = { ...event, seq: last + 1, ts: this.now(), turn: meta?.turns ?? 1 } as SessionEvent;
    this.seq.set(id, last + 1);
    this.deps.store.append(id, [stamped]);
    this.deps.onEvent(id, stamped);
  }

  private launch(id: string, prompt: string, resume: boolean): void {
    const meta = this.mustGet(id);
    const engine = ENGINES[meta.engine];
    const binary = this.deps.resolveBinary(meta.engine);
    if (!binary) {
      this.emit(id, {
        type: 'run.exited',
        status: 'error',
        exitCode: null,
        message: `${engine.displayName} is not installed.`,
      });
      this.finish(id, this.setMeta(id, { status: 'error', lastError: engine.installHint }));
      return;
    }
    const newSessionId = !resume && meta.engine === 'claude' ? randomUUID() : undefined;
    const spec = engine.buildCommand(
      {
        prompt,
        cwd: meta.cwd,
        permission: meta.permission,
        ...(meta.model ? { model: meta.model } : {}),
        ...(resume && meta.engineSessionId ? { resumeId: meta.engineSessionId } : {}),
        ...(newSessionId ? { newSessionId } : {}),
      },
      binary,
    );
    const env: Record<string, string> = {
      NO_COLOR: '1',
      ...(this.deps.extraEnv?.(meta.engine) ?? {}),
      ...(meta.mode === 'auto' ? (this.deps.autoEnv() ?? {}) : {}),
    };
    this.setMeta(id, { status: 'running', ...(newSessionId ? { engineSessionId: newSessionId } : {}) });
    this.emit(id, {
      type: 'run.started',
      engine: meta.engine,
      mode: meta.mode,
      prompt,
      cwd: meta.cwd,
      command: displayCommand(spec.command, spec.args),
    });

    const parser = engine.createParser({ resumed: resume });
    const active: Active = { stderrTail: [], run: undefined as unknown as RunningProcess };
    const onEngineEvent = (e: EngineEvent) => {
      if (e.type === 'session.started' && e.engineSessionId && e.engineSessionId !== this.get(id)?.engineSessionId) {
        this.setMeta(id, { engineSessionId: e.engineSessionId });
      } else if (e.type === 'turn.finished') {
        active.turnResult = { ok: e.ok };
      } else if (e.type === 'error' && e.fatal) {
        active.fatalError = e.message;
      }
      this.emit(id, e);
    };

    active.run = runProcess(
      { ...spec, env },
      {
        silenceMs: this.deps.stallMs,
        onLine: (line) => {
          let obj: unknown;
          try {
            obj = JSON.parse(line);
          } catch {
            this.emit(id, { type: 'diagnostic', level: 'info', text: line });
            return;
          }
          for (const e of parser.parse(obj)) onEngineEvent(e);
        },
        onStderr: (line) => {
          active.stderrTail = [...active.stderrTail.slice(-19), line];
          this.emit(id, { type: 'diagnostic', level: 'warn', text: line });
        },
        onSilence: (ms) => this.emit(id, { type: 'run.stalled', silentMs: ms }),
      },
    );
    this.active.set(id, active);

    void active.run.done.then((result) => {
      this.active.delete(id);
      let status: 'ok' | 'error' | 'cancelled';
      let message: string | undefined;
      if (result.cancelled) {
        status = 'cancelled';
      } else if (result.exitCode === 0 && active.turnResult?.ok) {
        status = 'ok';
      } else {
        status = 'error';
        message =
          active.fatalError ??
          (active.stderrTail.length ? active.stderrTail.slice(-5).join('\n') : undefined) ??
          result.error ??
          (result.exitCode === 0
            ? 'The engine ended without a result.'
            : `The engine exited with code ${result.exitCode}.`);
      }
      this.emit(id, { type: 'run.exited', status, exitCode: result.exitCode, ...(message ? { message } : {}) });
      const metaStatus = status === 'ok' ? 'idle' : status === 'cancelled' ? 'cancelled' : 'error';
      this.finish(id, this.setMeta(id, { status: metaStatus, ...(message ? { lastError: message } : {}) }));
      if (LOCAL_ENGINES.has(meta.engine)) this.startNextLocal();
    });
  }

  private startNextLocal(): void {
    const next = this.localQueue.shift();
    if (next) this.launch(next.sessionId, next.prompt, next.resume);
  }

  private finish(id: string, meta: SessionMeta): void {
    const ws = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    for (const w of ws) w(meta);
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The command line for display; the prompt is shown as <prompt> since it is in the event already. */
function displayCommand(command: string, args: string[]): string {
  const name = command.split(/[\\/]/).pop() ?? command;
  return [name, ...args.slice(0, -1).map((a) => (/\s/.test(a) ? `"${a}"` : a)), '<prompt>'].join(' ');
}
