# Router (Auto mode)

An HTTP proxy on 127.0.0.1 that Claude Code uses as its API base (`ANTHROPIC_BASE_URL`). It forwards each request to
the Anthropic API while the connection is good and to a local Anthropic-compatible server (llama.cpp's
`llama-server`) when it isn't, in both directions, mid-session, without losing the conversation.

Ported from a Python prototype that was tested with a simulated network (outage, slow link, recovery, a drop in the
middle of a multi-step agent task, a stream cut mid-answer, mixed Claude/local history going back to Claude).

## Modules (`src/main/router/`)

| File            | Contents                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `transforms.ts` | Pure request rewrites: `toCloud(body)`, `toLocal(body, opts)`, `estimateTokens(body)`                    |
| `state.ts`      | Pure state machine `RouteState`: which backend to use, from probe results, request failures and the mode |
| `server.ts`     | `startRouter(opts)`: the HTTP proxy, the probe loop, status endpoints                                    |

### `transforms.ts`

```ts
toCloud(body: AnthropicRequest): AnthropicRequest           // returns a new object, never mutates the input
toLocal(body: AnthropicRequest, opts: { model: string; contextTokens: number }): { body: AnthropicRequest; trimmed: number }
estimateTokens(body: AnthropicRequest): number               // ceil(JSON length of system + tools + messages / 3)
```

`toCloud`:

1. Remove thinking blocks with an empty or missing `signature` from assistant messages (the local model wrote them;
   Anthropic rejects them). An assistant message left with no content gets `[{type:'text', text:'(no text)'}]`.
2. If the request has `thinking` and the last assistant message's first block is not `thinking` or
   `redacted_thinking`, remove `thinking` (the API requires one there when thinking is on).
3. Everything else unchanged.

`toLocal`:

1. `model` becomes `opts.model`.
2. Remove all `thinking` and `redacted_thinking` blocks from assistant messages (same empty-content rule).
3. Remove tools without `input_schema` (server-side tools like web search).
4. Remove the `thinking`, `context_management` and `output_config` fields.
5. If the original model name contains `haiku` (Claude Code's background requests), set
   `chat_template_kwargs: { enable_thinking: false }`.
6. Budget = `contextTokens - min(max_tokens ?? 8192, 16384) - 2048`. While `estimateTokens` exceeds it, walk the
   messages oldest first, excluding the last 6: replace `tool_result` content longer than 400 characters (JSON
   length) with `"[output removed by the router to fit the local model's context]"`, and cut `text` blocks longer than
   2000 characters to their first 1000 + `"\n[... trimmed by the router ...]"`. Blocks are never removed, so every
   `tool_use` keeps its `tool_result`. `trimmed` counts changed blocks.

### `state.ts`

```ts
new RouteState({ failThreshold = 2, recoverThreshold = 3, holdMs = 30_000, maxLatencyMs = 2000 })
state.probe(ok: boolean, latencyMs: number, now: number): RouteChange | null
state.requestFailed(reason: string, now: number): RouteChange | null
state.setMode(mode: 'auto' | 'cloud' | 'local'): RouteChange | null
state.backend(): 'cloud' | 'local'
state.snapshot(): { mode, online, backend, latencyMs, reason, since, fails, goods, holdUntil }
// RouteChange = { backend: 'cloud' | 'local', reason: string }
```

Rules:

- Starts online (`backend` cloud in auto mode).
- A probe counts as **bad** if `ok` is false or `latencyMs > maxLatencyMs`; otherwise good. Bad resets the good count;
  good resets the bad count.
- Online and `failThreshold` bad probes in a row → offline. Reason: `probe failed` or
  `probe slow (<ms> ms > <max> ms)`.
- Offline and `recoverThreshold` good probes in a row **and** `now >= holdUntil` → online. Reason:
  `connection back (<ms> ms)`.
- `requestFailed` → offline at once, good count reset, `holdUntil = now + holdMs` (probes are tiny and can pass while
  real requests still fail).
- `backend()`: mode `cloud` → cloud, `local` → local, `auto` → cloud when online else local.
- A `RouteChange` is returned only when `backend()` actually changes.

### `server.ts`

```ts
startRouter(opts: {
  port?: number;                 // 0 or absent: any free port
  upstream: string;              // https://api.anthropic.com
  local: string;                 // http://127.0.0.1:8080
  localModel: string;
  localContextTokens: number;
  probeIntervalMs?: number;      // default 5000
  state?: RouteStateOptions;
  onChange?: (change: RouteChange) => void;
  log?: (line: string) => void;
}): Promise<{ port: number; url: string; state: RouteState; close(): Promise<void> }>
```

Behaviour:

- `GET /router/status` → JSON `state.snapshot()`. `POST /router/mode?m=auto|cloud|local` → sets the mode, returns the
  snapshot.
- Probe loop: every `probeIntervalMs`, `HEAD <upstream>/` with a timeout of `2 × maxLatencyMs`; any HTTP response is
  `ok` (even 404); a network error or timeout is not.
- Any other path: if `backend()` is cloud, forward method, path, query, headers (minus hop-by-hop headers) and the
  body passed through `toCloud` (for `/v1/messages*` JSON bodies) to `upstream`.
  - Connection error, timeout before response headers, or a 5xx/529 response → `requestFailed(...)` and the same
    request is sent to the local server instead.
  - 4xx responses are passed through unchanged (auth errors and rate limits are not connectivity problems).
  - The response is streamed to the client as it arrives. If reading the upstream response fails partway,
    `requestFailed('stream broke')` is called and the client connection is destroyed **without** a clean end, so
    the client treats it as a network error and retries (the retry goes local).
  - If the client disconnects, nothing changes (the user interrupted; not a network failure).
- If `backend()` is local: forward to `local` with `authorization`, `x-api-key` and cookie headers removed and the
  body passed through `toLocal`. If the local server is unreachable, answer `503` with
  `{"type":"error","error":{"type":"api_error","message":"Offline, and the local model is not running. ..."}}`.
- `onChange` is called for every `RouteChange` (from probes, failures or `setMode`), and each is logged.
- Credentials are never logged and never sent to the local server.
