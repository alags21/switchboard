# Architecture

Switchboard is a desktop app that runs coding agents (Claude Code, Codex, a local model through Qwen Code) on
your projects, shows what they are doing as they work, and keeps a Claude Code session going on a local model
when the internet drops.

It does not reimplement any agent. It drives the official CLIs the user already has, reads their structured
event streams, and turns them into one common event format that the UI renders.

## Processes

```
┌──────────────────────────── Electron main process (Node) ────────────────────────────┐
│                                                                                       │
│  SessionManager ── spawns ──> engine CLI (claude / codex / qwen)  ── stdout JSONL ──┐ │
│        │                                                                             │ │
│        │ <── normalized events <── LineSplitter ──> EngineParser (per engine) <──────┘ │
│        │                                                                               │
│        ├── SessionStore (JSONL event log per session, on disk)                        │
│        └── broadcasts events over IPC ──────────────────────────────┐                  │
│                                                                      │                  │
│  Router (HTTP proxy on 127.0.0.1) ── Anthropic API when online       │                  │
│        └─ local llama-server when offline   (Auto mode only)         │                  │
│  LocalModelService (optional: starts/stops the local server)         │                  │
│  SystemMetrics (battery, power draw)   Settings   EngineDetector/Auth│                  │
└──────────────────────────────────────────────────────────────────────┼──────────────────┘
                                                                       │ contextBridge (typed API)
┌───────────────────────────── Renderer (React) ───────────────────────┴──────────────────┐
│  Mission control · Dispatch · Metrics · Settings      state: one store fed by events     │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

The renderer has no Node access (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`). Everything
it can do goes through the preload API defined in `src/shared/ipc.ts`.

## Modules (src/)

| Path                       | Responsibility                                                                                                      | Depends on       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `shared/events.ts`         | The normalized event schema (zod) every engine is translated into                                                   | zod              |
| `shared/ipc.ts`            | IPC channel names and request/response types, shared by main, preload and renderer                                  | events           |
| `shared/settings.ts`       | Settings schema and defaults                                                                                        | zod              |
| `main/engines/types.ts`    | `EngineAdapter` interface: detect, auth status, login command, build command, create parser                         | shared           |
| `main/engines/<id>/`       | One folder per engine: `command.ts` (pure: run request → spawn spec), `parser.ts` (pure: JSONL line → events)       | types            |
| `main/engines/registry.ts` | The list of engines; adding one = one folder + one line here                                                        | engines          |
| `main/process/`            | `LineSplitter` (chunks → lines, CRLF, partial lines), `ProcessRunner` (spawn, stream, kill tree), binary resolution | node             |
| `main/sessions/`           | `SessionManager` (run lifecycle, follow-up turns, cancel, local queue), `SessionStore` (persistence)                | engines, process |
| `main/router/`             | `transforms.ts` (pure request rewrites), `probe.ts` (pure connectivity state machine), `server.ts` (HTTP proxy)     | node http        |
| `main/local/`              | `LocalModelService`: health checks and optional start/stop of a local OpenAI/Anthropic-compatible server            | process          |
| `main/system/`             | Battery and power metrics, OS specifics                                                                             | node             |
| `main/settings/`           | Load/validate/save settings (atomic write)                                                                          | shared           |
| `main/ipc/`                | Registers handlers; the only place main talks to the renderer                                                       | everything above |
| `preload/`                 | `contextBridge.exposeInMainWorld('switchboard', api)`, typed from `shared/ipc.ts`                                   | shared           |
| `renderer/`                | React UI: `screens/`, `components/`, `state/` (store + selectors)                                                   | shared           |

Rules that keep changes easy:

- Pure logic (parsers, command builders, transforms, probe state machine, selectors) has no I/O, so it is unit
  tested with real recorded data.
- I/O sits behind small interfaces (`ProcessRunner`, `Clock`, `HttpClient`) that tests replace with fakes.
- Engines know nothing about the UI; the UI knows nothing about engines beyond `EngineId` and the event schema.

## The normalized event schema

Every engine's output becomes a stream of these (see `src/shared/events.ts` for the exact types):

| Event                                    | Meaning                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `session.started`                        | engine, model, cwd, the engine's own session id (for follow-up turns)                                   |
| `message`                                | assistant text (complete)                                                                               |
| `thinking`                               | reasoning text, when the engine exposes it                                                              |
| `tool.started` / `tool.finished`         | a tool call: id, name, kind (read, edit, write, bash, search, agent, web, other), input summary, result |
| `file.touched`                           | a file a tool read, edited, wrote or deleted, with lines added/removed when known                       |
| `subagent.started` / `subagent.finished` | a subagent (Claude's Agent/Task tool), its description and parent tool call                             |
| `usage`                                  | tokens in/out (cache when known), cost when the engine reports it                                       |
| `route.changed`                          | Auto mode switched between cloud and local, with the reason                                             |
| `stderr` / `error`                       | diagnostics; `fatal` errors end the run                                                                 |
| `session.finished`                       | ok / error / cancelled, duration, final text                                                            |

Unknown lines are kept as `raw` events in the log (not shown by default), so a CLI update degrades the display
instead of breaking it.

## Engines

| Engine            | CLI      | Headless command (built by `command.ts`)                                                                | Follow-up turn           | Login                                      |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------ |
| Claude Code       | `claude` | `claude -p <prompt> --output-format stream-json --verbose --permission-mode <mode> --session-id <uuid>` | `--resume <id>`          | `claude auth login` / `claude auth status` |
| Codex             | `codex`  | `codex exec --json -C <cwd> <sandbox flags> <prompt>`                                                   | `codex exec resume <id>` | `codex login` / `codex login status`       |
| Local (Qwen Code) | `qwen`   | `qwen -p <prompt> -o stream-json --approval-mode <mode>` against the configured local endpoint          | `--resume <id>`          | none (local)                               |
| Auto              | `claude` | the Claude Code command with `ANTHROPIC_BASE_URL` pointing at the router                                | as Claude                | as Claude                                  |

Exact flags and event formats are pinned by recorded fixtures in `tests/fixtures/` and documented in
`docs/ENGINES.md`.

Login for other users: the Settings screen shows each engine's status (from its status command) and a Sign in
button that opens the engine's own login flow in a terminal window. Switchboard never sees or stores
credentials; each CLI keeps its own.

## Auto mode and the router

A TypeScript port of the router proven in `local-ai-lab` (see `docs/ROUTER.md`): an HTTP proxy on 127.0.0.1
that forwards Claude Code's Anthropic API requests to Anthropic while the connection is good and to a local
Anthropic-compatible server (llama-server) when it isn't, in the same session. It probes connectivity every few
seconds, retries a failed request locally at once, holds local for 30 s after a failure, rewrites requests in
both directions (model name, thinking blocks, server tools, context trimming) and emits `route.changed` events.

## Data on disk (Electron `userData`)

- `settings.json`: validated against `shared/settings.ts`; written atomically.
- `sessions/index.json`: session list (id, title, engine, project, status, timestamps).
- `sessions/<id>.jsonl`: the session's normalized events, appended as they arrive.
- `logs/`: main-process log and the router log.

No credentials, no telemetry.
