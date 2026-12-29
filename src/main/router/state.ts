// Which backend to use, from probe results, request failures and the mode (docs/ROUTER.md, "state.ts"). Pure.

export type Backend = 'cloud' | 'local';
export type Mode = 'auto' | 'cloud' | 'local';

export interface RouteChange {
  backend: Backend;
  reason: string;
}

export interface RouteStateOptions {
  failThreshold?: number;
  recoverThreshold?: number;
  holdMs?: number;
  maxLatencyMs?: number;
}

export interface RouteSnapshot {
  mode: Mode;
  online: boolean;
  backend: Backend;
  latencyMs: number | null;
  reason: string;
  since: number;
  fails: number;
  goods: number;
  holdUntil: number;
}

export class RouteState {
  private readonly failThreshold: number;
  private readonly recoverThreshold: number;
  private readonly holdMs: number;
  readonly maxLatencyMs: number;
  private mode: Mode = 'auto';
  private online = true;
  private latencyMs: number | null = null;
  private reason = 'starting';
  private since = 0;
  private fails = 0;
  private goods = 0;
  private holdUntil = 0;

  constructor(opts: RouteStateOptions = {}) {
    this.failThreshold = opts.failThreshold ?? 2;
    this.recoverThreshold = opts.recoverThreshold ?? 3;
    this.holdMs = opts.holdMs ?? 30_000;
    this.maxLatencyMs = opts.maxLatencyMs ?? 2000;
  }

  backend(): Backend {
    if (this.mode === 'cloud') return 'cloud';
    if (this.mode === 'local') return 'local';
    return this.online ? 'cloud' : 'local';
  }

  snapshot(): RouteSnapshot {
    return {
      mode: this.mode,
      online: this.online,
      backend: this.backend(),
      latencyMs: this.latencyMs,
      reason: this.reason,
      since: this.since,
      fails: this.fails,
      goods: this.goods,
      holdUntil: this.holdUntil,
    };
  }

  /** Applies a change to `online` and returns a RouteChange if the effective backend changed. */
  private setOnline(online: boolean, reason: string, now: number): RouteChange | null {
    const before = this.backend();
    if (this.online !== online) {
      this.online = online;
      this.reason = reason;
      this.since = now;
    }
    const after = this.backend();
    return after !== before ? { backend: after, reason } : null;
  }

  probe(ok: boolean, latencyMs: number, now: number): RouteChange | null {
    const slow = ok && latencyMs > this.maxLatencyMs;
    const good = ok && !slow;
    this.latencyMs = ok ? Math.round(latencyMs) : null;
    if (good) {
      this.goods += 1;
      this.fails = 0;
    } else {
      this.fails += 1;
      this.goods = 0;
    }
    if (this.online && this.fails >= this.failThreshold) {
      const reason = slow
        ? `probe slow (${Math.round(latencyMs)} ms > ${this.maxLatencyMs} ms)`
        : 'probe failed (no connection)';
      return this.setOnline(false, reason, now);
    }
    if (!this.online && this.goods >= this.recoverThreshold && now >= this.holdUntil) {
      return this.setOnline(true, `connection back (${Math.round(latencyMs)} ms)`, now);
    }
    return null;
  }

  requestFailed(reason: string, now: number): RouteChange | null {
    this.goods = 0;
    this.holdUntil = Math.max(this.holdUntil, now + this.holdMs);
    return this.setOnline(false, reason, now);
  }

  setMode(mode: Mode): RouteChange | null {
    const before = this.backend();
    this.mode = mode;
    const after = this.backend();
    return after !== before ? { backend: after, reason: `mode set to ${mode}` } : null;
  }
}
