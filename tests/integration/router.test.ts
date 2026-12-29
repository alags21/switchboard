// The router proxy against real local HTTP servers: a fake Anthropic upstream whose "network" can be broken on
// command, and a fake local model server (docs/ROUTER.md, server.ts).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startRouter } from '../../src/main/router/server';
import { toCloud } from '../../src/main/router/transforms';

type Recorded = { method: string; path: string; headers: http.IncomingHttpHeaders; body: unknown };
type UpstreamMode = 'ok' | 'down' | 'slow' | 'cut' | 'drip' | { status: number; body: unknown };
type Change = { backend: string; reason: string; at: number };
type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string; complete: boolean; error?: Error };

const STATE = { failThreshold: 2, recoverThreshold: 3, holdMs: 400, maxLatencyMs: 200 };
const SLOW_MS = 280; // > maxLatencyMs, < the 2 x maxLatencyMs probe timeout
const QUIET = 60_000; // probe interval for tests where only request failures may change the state

const UPSTREAM_SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_cloud","model":"claude-opus-4-1"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"from claude"}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];
const LOCAL_SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_local","model":"qwen-local"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"from qwen"}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

const SECRET_TOKEN = 'sk-ant-oat01-SECRET-oauth-token';
const SECRET_KEY = 'sk-ant-api03-SECRET-api-key';
const CLIENT_HEADERS = {
  authorization: `Bearer ${SECRET_TOKEN}`,
  'x-api-key': SECRET_KEY,
  cookie: 'session=SECRET-cookie',
  'anthropic-version': '2023-06-01',
  'anthropic-beta': 'oauth-2025-04-20,interleaved-thinking-2025-05-14',
  'x-custom': 'kept',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function request() {
  return {
    model: 'claude-opus-4-1',
    max_tokens: 4096,
    stream: true,
    system: [{ type: 'text', text: 'You are Claude Code.' }],
    tools: [
      { name: 'Read', description: 'Read a file', input_schema: { type: 'object', properties: {} } },
      { type: 'web_search_20250305', name: 'web_search' },
    ],
    thinking: { type: 'enabled', budget_tokens: 2048 },
    messages: [
      { role: 'user', content: 'fix the bug' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'written by the local model', signature: '' },
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'source' }] },
    ],
  };
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (raw += c));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch {
        resolve(raw);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeServer(server: http.Server) {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

function fakeUpstream() {
  const ctl = {
    mode: 'ok' as UpstreamMode,
    requests: [] as Recorded[],
    probes: 0,
    url: '',
    server: http.createServer(),
  };
  ctl.server.on('connection', (socket) => {
    if (ctl.mode === 'down') socket.destroy();
  });
  ctl.server.on('request', async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (ctl.mode === 'down') return void req.socket.destroy();
    const body = await readJson(req);
    if (req.method === 'HEAD') ctl.probes++;
    else ctl.requests.push({ method: req.method!, path: req.url!, headers: req.headers, body });
    if (ctl.mode === 'slow') await sleep(SLOW_MS);
    if ((ctl.mode as UpstreamMode) === 'down') return void req.socket.destroy(); // may have changed while waiting
    if (req.method === 'HEAD') return void res.writeHead(404).end(); // like api.anthropic.com
    const mode = ctl.mode;
    if (typeof mode === 'object') {
      res.writeHead(mode.status, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify(mode.body));
    }
    if (!req.url!.startsWith('/v1/messages')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ data: [{ id: 'claude-opus-4-1' }] }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_cloud_1' });
    res.write(UPSTREAM_SSE[0]);
    if (mode === 'cut') {
      setTimeout(() => res.socket?.destroy(), 50);
      return;
    }
    if (mode === 'drip') {
      setTimeout(() => !res.destroyed && res.end(UPSTREAM_SSE.slice(1).join('')), 500);
      return;
    }
    await sleep(10);
    res.write(UPSTREAM_SSE[1]);
    res.end(UPSTREAM_SSE[2]);
  });
  return ctl;
}

function fakeLocal() {
  const ctl = { requests: [] as Recorded[], url: '', server: http.createServer() };
  ctl.server.on('request', async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const body = await readJson(req);
    ctl.requests.push({ method: req.method!, path: req.url!, headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(LOCAL_SSE[0]);
    res.end(LOCAL_SSE.slice(1).join(''));
  });
  return ctl;
}

function send(
  base: string,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown; abortOnData?: boolean } = {},
): Promise<Reply> {
  return new Promise((resolve) => {
    const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string | number> = { ...opts.headers };
    if (data !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(data);
    }
    const req = http.request(new URL(path, base), { method: opts.method ?? 'GET', headers, agent: false });
    let error: Error | undefined;
    let responded = false;
    req.on('response', (res) => {
      responded = true;
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        body += c;
        if (opts.abortOnData) req.destroy();
      });
      res.on('error', (e) => (error = e));
      res.on('close', () =>
        resolve({ status: res.statusCode!, headers: res.headers, body, complete: res.complete && !error, error }),
      );
    });
    req.on('error', (e) => {
      error = e;
      if (!responded) resolve({ status: 0, headers: {}, body: '', complete: false, error });
    });
    req.end(data);
  });
}

const messages = (base: string, body: unknown = request()) =>
  send(base, '/v1/messages?beta=true', { method: 'POST', headers: CLIENT_HEADERS, body });

describe('startRouter', { timeout: 15_000 }, () => {
  let upstream: ReturnType<typeof fakeUpstream>;
  let local: ReturnType<typeof fakeLocal>;
  let router: Awaited<ReturnType<typeof startRouter>> | undefined;
  let changes: Change[];
  let logs: string[];

  beforeEach(async () => {
    upstream = fakeUpstream();
    local = fakeLocal();
    upstream.url = await listen(upstream.server);
    local.url = await listen(local.server);
    changes = [];
    logs = [];
    router = undefined;
  });

  afterEach(async () => {
    await router?.close();
    await closeServer(upstream.server);
    await closeServer(local.server);
  });

  async function start(over: { probeIntervalMs?: number; local?: string } = {}) {
    router = await startRouter({
      port: 0,
      upstream: upstream.url,
      local: local.url,
      localModel: 'qwen-local',
      localContextTokens: 65536,
      probeIntervalMs: 50,
      state: STATE,
      onChange: (c: { backend: string; reason: string }) => changes.push({ ...c, at: Date.now() }),
      log: (line: string) => logs.push(line),
      ...over,
    });
    expect(router.port).toBeGreaterThan(0);
    return router;
  }

  const expectLocalAnswer = (reply: Reply) => {
    expect(reply.status).toBe(200);
    expect(reply.body).toBe(LOCAL_SSE.join(''));
    expect(reply.complete).toBe(true);
  };

  const expectNoCredentialsLogged = () => {
    for (const line of logs) {
      expect(line).not.toContain(SECRET_TOKEN);
      expect(line).not.toContain(SECRET_KEY);
      expect(line).not.toContain('SECRET-cookie');
    }
  };

  it('online: forwards to the upstream unchanged except toCloud and streams the answer back', async () => {
    const r = await start();
    const body = request();
    const reply = await messages(r.url, body);
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toContain('text/event-stream');
    expect(reply.body).toBe(UPSTREAM_SSE.join(''));
    expect(reply.complete).toBe(true);

    expect(upstream.requests).toHaveLength(1);
    const got = upstream.requests[0]!;
    expect(got.method).toBe('POST');
    expect(got.path).toBe('/v1/messages?beta=true');
    expect(got.headers).toMatchObject(CLIENT_HEADERS);
    expect(got.body).toEqual(toCloud(structuredClone(body) as never));
    expect((got.body as { thinking?: unknown }).thinking).toBeUndefined();
    expect(local.requests).toHaveLength(0);
    expect(r.state.backend()).toBe('cloud');
    expect(changes).toEqual([]);
    expectNoCredentialsLogged();
  });

  it('online: forwards other methods and paths with their query', async () => {
    const r = await start();
    const reply = await send(r.url, '/v1/models?limit=5', { headers: CLIENT_HEADERS });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ data: [{ id: 'claude-opus-4-1' }] });
    expect(upstream.requests).toMatchObject([{ method: 'GET', path: '/v1/models?limit=5' }]);
    expect(upstream.requests[0]!.headers.authorization).toBe(CLIENT_HEADERS.authorization);
  });

  it('serves /router/status and switches backends with /router/mode', async () => {
    const r = await start();
    const status = await send(r.url, '/router/status');
    expect(status.status).toBe(200);
    expect(JSON.parse(status.body)).toMatchObject({ mode: 'auto', online: true, backend: 'cloud' });

    const toLocal = await send(r.url, '/router/mode?m=local', { method: 'POST' });
    expect(toLocal.status).toBe(200);
    expect(JSON.parse(toLocal.body)).toMatchObject({ mode: 'local', backend: 'local' });
    expect(r.state.backend()).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local' }]);

    expectLocalAnswer(await messages(r.url));
    expect(local.requests).toHaveLength(1);
    expect(upstream.requests).toHaveLength(0);

    const toAuto = await send(r.url, '/router/mode?m=auto', { method: 'POST' });
    expect(JSON.parse(toAuto.body)).toMatchObject({ mode: 'auto', backend: 'cloud' });
    expect(changes).toMatchObject([{ backend: 'local' }, { backend: 'cloud' }]);
    expect(JSON.parse((await send(r.url, '/router/status')).body)).toMatchObject({ mode: 'auto', backend: 'cloud' });
  });

  it('switches to local within a few probe intervals when the upstream goes down', async () => {
    const r = await start();
    await expect.poll(() => upstream.probes, { timeout: 2000 }).toBeGreaterThan(0); // the probe loop runs
    upstream.mode = 'down';
    await expect.poll(() => r.state.backend(), { timeout: 2000 }).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local', reason: expect.stringMatching(/^probe failed/) }]);
    expect(r.state.snapshot()).toMatchObject({ online: false, backend: 'local' });
  });

  it('retries a request locally in the same call when the upstream is unreachable', async () => {
    const r = await start({ probeIntervalMs: QUIET });
    upstream.mode = 'down';
    expectLocalAnswer(await messages(r.url));

    expect(r.state.backend()).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local' }]);
    expect(local.requests).toHaveLength(1);
    const got = local.requests[0]!;
    expect(got.method).toBe('POST');
    expect(got.path.startsWith('/v1/messages')).toBe(true);
    expect(got.headers.authorization).toBeUndefined();
    expect(got.headers['x-api-key']).toBeUndefined();
    expect(got.headers.cookie).toBeUndefined();
    expect(got.headers['anthropic-version']).toBe('2023-06-01');
    const sent = got.body as ReturnType<typeof request> & { tools: object[] };
    expect(sent.model).toBe('qwen-local');
    expect(sent.thinking).toBeUndefined();
    expect(sent.tools).toEqual([request().tools[0]]);
    expect(sent.messages[1]!.content).toEqual([
      { type: 'text', text: 'Looking.' },
      { type: 'tool_use', id: 't1', name: 'Read', input: {} },
    ]);

    // the next request goes straight to local
    expectLocalAnswer(await messages(r.url));
    expect(local.requests).toHaveLength(2);
    expect(JSON.stringify(local.requests)).not.toContain('SECRET');
    expectNoCredentialsLogged();
  });

  it('switches to local when the upstream is slow', async () => {
    const r = await start();
    upstream.mode = 'slow';
    await expect.poll(() => r.state.backend(), { timeout: 3000 }).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local', reason: expect.stringMatching(/^probe slow/) }]);
  });

  it('goes back to the cloud after recoverThreshold good probes', async () => {
    const r = await start();
    upstream.mode = 'down';
    await expect.poll(() => r.state.backend(), { timeout: 2000 }).toBe('local');
    upstream.mode = 'ok';
    await expect.poll(() => r.state.backend(), { timeout: 3000 }).toBe('cloud');
    expect(changes).toMatchObject([
      { backend: 'local' },
      { backend: 'cloud', reason: expect.stringMatching(/^connection back \(\d+ ms\)$/) },
    ]);
    const reply = await messages(r.url);
    expect(reply.body).toBe(UPSTREAM_SSE.join(''));
  });

  it('after a failed request, stays local for holdMs even while probes pass', async () => {
    upstream.mode = { status: 500, body: { type: 'error', error: { type: 'api_error', message: 'Internal' } } };
    const r = await start();
    const t0 = Date.now();
    expectLocalAnswer(await messages(r.url));
    expect(r.state.backend()).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local' }]);

    // probes (HEAD -> 404) keep passing; the good count reaches the threshold before the hold ends
    await expect.poll(() => r.state.snapshot().goods, { timeout: 2000 }).toBeGreaterThanOrEqual(3);
    const snap = r.state.snapshot();
    if (Date.now() - t0 < STATE.holdMs - 20) expect(snap.backend).toBe('local');

    await expect.poll(() => r.state.backend(), { timeout: 3000 }).toBe('cloud');
    const back = changes.find((c) => c.backend === 'cloud')!;
    expect(back.at - t0).toBeGreaterThanOrEqual(STATE.holdMs - 10);
  });

  it.each([500, 529])('retries locally when the upstream answers %i', async (status) => {
    upstream.mode = { status, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } };
    const r = await start({ probeIntervalMs: QUIET });
    expectLocalAnswer(await messages(r.url));
    expect(upstream.requests).toHaveLength(1);
    expect(local.requests).toHaveLength(1);
    expect((local.requests[0]!.body as { model: string }).model).toBe('qwen-local');
    expect(r.state.backend()).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local' }]);
  });

  it.each([401, 429])('passes a %i from the upstream through and stays on the cloud', async (status) => {
    const error = { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } };
    upstream.mode = { status, body: error };
    const r = await start({ probeIntervalMs: QUIET });
    const reply = await messages(r.url);
    expect(reply.status).toBe(status);
    expect(JSON.parse(reply.body)).toEqual(error);
    expect(reply.complete).toBe(true);
    expect(local.requests).toHaveLength(0);
    expect(r.state.backend()).toBe('cloud');
    expect(changes).toEqual([]);
  });

  it('breaks the client connection when the upstream stream is cut, and the retry goes local', async () => {
    const r = await start({ probeIntervalMs: QUIET });
    upstream.mode = 'cut';
    const reply = await messages(r.url);
    expect(reply.complete).toBe(false);
    expect(reply.body).not.toBe(UPSTREAM_SSE.join(''));
    expect(r.state.backend()).toBe('local');
    expect(changes).toMatchObject([{ backend: 'local', reason: expect.stringMatching(/^stream broke/) }]);
    expect(local.requests).toHaveLength(0); // the router does not replay a half-sent answer itself

    expectLocalAnswer(await messages(r.url));
    expect(local.requests).toHaveLength(1);
  });

  it('does not switch when the client aborts its own request', async () => {
    const r = await start({ probeIntervalMs: QUIET });
    upstream.mode = 'drip';
    const reply = await send(r.url, '/v1/messages', {
      method: 'POST',
      headers: CLIENT_HEADERS,
      body: request(),
      abortOnData: true,
    });
    expect(reply.complete).toBe(false);
    await sleep(800); // past the end of the upstream answer
    expect(r.state.backend()).toBe('cloud');
    expect(r.state.snapshot().online).toBe(true);
    expect(changes).toEqual([]);
    expect(local.requests).toHaveLength(0);
  });

  it('answers 503 with an Anthropic-style error when local and the local server is down', async () => {
    const dead = http.createServer();
    const deadUrl = await listen(dead);
    await closeServer(dead);
    const r = await start({ local: deadUrl, probeIntervalMs: QUIET });
    await send(r.url, '/router/mode?m=local', { method: 'POST' });
    const reply = await messages(r.url);
    expect(reply.status).toBe(503);
    expect(JSON.parse(reply.body)).toEqual({
      type: 'error',
      error: { type: 'api_error', message: expect.stringMatching(/local model is not running/) },
    });
    expect(upstream.requests).toHaveLength(0);
  });
});
