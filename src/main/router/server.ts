// The Auto-mode proxy (docs/ROUTER.md, "server.ts"): Anthropic while online, the local server while offline.
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { RouteState, type RouteChange, type RouteStateOptions } from './state';
import { toCloud, toLocal, type AnthropicRequest } from './transforms';

export interface RouterOptions {
  port?: number;
  upstream: string;
  local: string;
  localModel: string;
  localContextTokens: number;
  probeIntervalMs?: number;
  state?: RouteStateOptions;
  onChange?: (change: RouteChange) => void;
  log?: (line: string) => void;
}

export interface Router {
  port: number;
  url: string;
  state: RouteState;
  close(): Promise<void>;
}

const HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'accept-encoding',
  'proxy-connection',
  'upgrade',
  'te',
  'trailer',
]);
const SECRET = new Set(['authorization', 'x-api-key', 'cookie']);
const UPSTREAM_HEADER_TIMEOUT_MS = 60_000;

function forwardHeaders(req: IncomingMessage, drop: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || HOP.has(k) || drop.has(k)) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

type Sent = { kind: 'response'; res: IncomingMessage } | { kind: 'error'; error: Error };

/** Sends one request; resolves when response headers arrive (or on failure). */
function send(
  base: string,
  req: IncomingMessage,
  headers: Record<string, string>,
  body: Buffer | undefined,
): Promise<Sent> {
  return new Promise((resolve) => {
    const target = new URL(req.url ?? '/', base);
    const lib = target.protocol === 'https:' ? https : http;
    const out = lib.request(
      target,
      { method: req.method, headers: { ...headers, ...(body ? { 'content-length': String(body.length) } : {}) } },
      (res) => resolve({ kind: 'response', res }),
    );
    out.setTimeout(UPSTREAM_HEADER_TIMEOUT_MS, () => out.destroy(new Error('timeout waiting for a response')));
    out.on('error', (error) => resolve({ kind: 'error', error }));
    out.end(body);
  });
}

function rewrite(path: string | undefined, body: Buffer, fn: (b: AnthropicRequest) => AnthropicRequest): Buffer {
  if (!path?.startsWith('/v1/messages') || body.length === 0) return body;
  try {
    return Buffer.from(JSON.stringify(fn(JSON.parse(body.toString('utf8')) as AnthropicRequest)));
  } catch {
    return body;
  }
}

export async function startRouter(opts: RouterOptions): Promise<Router> {
  const state = new RouteState(opts.state);
  const log = opts.log ?? (() => {});
  const changed = (c: RouteChange | null) => {
    if (!c) return;
    log(`-> ${c.backend.toUpperCase()}: ${c.reason}`);
    opts.onChange?.(c);
  };

  function json(res: ServerResponse, status: number, value: unknown) {
    const data = JSON.stringify(value);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
    res.end(data);
  }

  /** Streams a backend response to the client. On a read failure from the cloud, cuts the client off uncleanly. */
  function relay(from: IncomingMessage, res: ServerResponse, cloud: boolean) {
    const headers = { ...from.headers };
    for (const h of HOP) delete headers[h];
    res.writeHead(from.statusCode ?? 502, headers);
    let ended = false;
    from.on('data', (c: Buffer) => res.write(c));
    from.on('end', () => {
      ended = true;
      res.end();
    });
    const broke = (why: string) => {
      if (ended) return;
      ended = true;
      if (cloud) changed(state.requestFailed(`stream broke (${why})`, Date.now()));
      res.destroy(); // no clean end: the client sees a network error and retries
    };
    from.on('aborted', () => broke('aborted'));
    from.on('error', (e) => broke(e.message));
    from.on('close', () => {
      if (!from.complete) broke('closed early');
    });
    // The client went away (the user interrupted): stop reading, but this is not a network failure.
    res.on('close', () => {
      if (!ended) {
        ended = true;
        from.destroy();
      }
    });
  }

  async function goLocal(req: IncomingMessage, res: ServerResponse, raw: Buffer) {
    const body = rewrite(
      req.url,
      raw,
      (b) => toLocal(b, { model: opts.localModel, contextTokens: opts.localContextTokens }).body,
    );
    const sent = await send(opts.local, req, forwardHeaders(req, SECRET), raw.length ? body : undefined);
    if (sent.kind === 'error') {
      log(`local server unreachable: ${sent.error.message}`);
      json(res, 503, {
        type: 'error',
        error: {
          type: 'api_error',
          message: 'Offline, and the local model is not running. Start it from Switchboard (Settings, Local model).',
        },
      });
      return;
    }
    log(`  local ${req.method} ${req.url?.split('?')[0]} -> ${sent.res.statusCode}`);
    relay(sent.res, res, false);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://router');
    if (url.pathname === '/router/status') return json(res, 200, state.snapshot());
    if (url.pathname === '/router/mode' && req.method === 'POST') {
      const m = url.searchParams.get('m');
      if (m === 'auto' || m === 'cloud' || m === 'local') changed(state.setMode(m));
      return json(res, 200, state.snapshot());
    }

    const raw = await readBody(req);
    if (state.backend() === 'local') return goLocal(req, res, raw);

    const body = rewrite(req.url, raw, toCloud);
    const sent = await send(opts.upstream, req, forwardHeaders(req, new Set()), raw.length ? body : undefined);
    if (sent.kind === 'error') {
      changed(state.requestFailed(`request failed (${sent.error.message})`, Date.now()));
      return goLocal(req, res, raw);
    }
    const status = sent.res.statusCode ?? 502;
    if (status >= 500) {
      sent.res.resume();
      changed(state.requestFailed(`Anthropic returned ${status}`, Date.now()));
      return goLocal(req, res, raw);
    }
    log(`  cloud ${req.method} ${req.url?.split('?')[0]} -> ${status}`);
    relay(sent.res, res, true);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      log(`router error: ${String(e)}`);
      if (!res.headersSent) json(res, 500, { type: 'error', error: { type: 'api_error', message: 'Router error' } });
      else res.destroy();
    });
  });

  // Probe loop: any HTTP answer from the upstream means it is reachable.
  const interval = opts.probeIntervalMs ?? 5000;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const probe = () => {
    if (stopped) return;
    const t0 = Date.now();
    const target = new URL('/', opts.upstream);
    const lib = target.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      changed(state.probe(ok, Date.now() - t0, Date.now()));
      if (!stopped) timer = setTimeout(probe, interval);
    };
    const r = lib.request(target, { method: 'HEAD', agent: false }, (res) => {
      res.resume();
      finish(true);
    });
    r.setTimeout(state.maxLatencyMs * 2, () => {
      r.destroy();
      finish(false);
    });
    r.on('error', () => finish(false));
    r.end();
  };

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  log(`router on 127.0.0.1:${port}: cloud ${opts.upstream}, local ${opts.local} (${opts.localModel})`);
  probe();

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    state,
    close: () =>
      new Promise<void>((resolve) => {
        stopped = true;
        if (timer) clearTimeout(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
