# UI

The renderer (`src/renderer/`) is React, with no Node access. It talks to the main process only through
`window.switchboard` (typed in `src/shared/ipc.ts`). Mockups: the "Switchboard harness mockups" design canvas.

## Screens

The top bar is always visible: brand, current project, a route pill (Auto mode: `CLOUD: Claude <ms>` or
`LOCAL: <model>` with the reason), battery (when there is one) and **New task**. Navigation: **Sessions** (mission
control, default), **Dispatch**, **Metrics**, **Settings**.

### Mission control (`data-testid="screen-sessions"`)

- Left: session list (`session-list`), newest first. Each row (`session-row`, `data-session-id`) shows the title,
  engine color, status and age. Click selects.
- Center: the selected session (`session-view`):
  - Header: title, engine + mode, status (`session-status`, text = the `SessionStatus`), turns, and buttons
    **Cancel** (`btn-cancel`, while running/queued).
  - Timeline (`timeline`): for each turn, the prompt (`tl-prompt`), then in order assistant messages (`tl-message`),
    thinking (collapsed, `tl-thinking`), tool calls (`tl-tool`, `data-kind`, shows name + summary + result
    status/exit code; long output collapsible), diagnostics are hidden unless "Show details" is on, errors
    (`tl-error`), stalled notices (`tl-stalled`), route changes (`tl-route`), and the run end (`tl-exit`,
    `data-status`). Subagent events are nested under their agent tool call.
  - Composer (`composer`): textarea (`composer-input`) + **Send** (`btn-send`) for a follow-up turn; disabled while
    running, or when the session can't be continued (reason shown).
- Right: live activity (`activity`):
  - Files (`panel-files`): one row per file (`file-row`, `data-path`) with op badges and counts.
  - Subagents (`panel-subagents`): one row per subagent (`subagent-row`, `data-agent-id`) with description, type,
    last progress text and state (`running` / `done` / `failed`).
  - Session stats (`panel-stats`): tokens in/out, cache, cost, tool calls, duration, rate-limit window use.
  - Route (`panel-route`, Auto sessions): backend, latency, last switches.

### Dispatch (`data-testid="screen-dispatch"`)

Task textarea (`dispatch-prompt`), project folder (`dispatch-cwd` text input + **Browse**), engine cards
(`engine-card`, `data-engine` = `auto` | `claude` | `codex` | `qwen`, `aria-pressed` when selected; a card is
disabled with the reason when the engine isn't installed or signed in), permission level (`permission-<level>`
radio buttons), model (optional text), **Start** (`btn-start`). Errors from the main process show in
`dispatch-error`. On success the app switches to Mission control with the new session selected.

### Metrics (`data-testid="screen-metrics"`)

Totals over all sessions and per engine (`metric-*`), and a per-session table. Details in phase 5.

### Settings (`data-testid="screen-settings"`)

Per engine (`engine-settings-<id>`): status (installed, version, path, signed in as), **Sign in** (opens the CLI's
login in a terminal), **Re-check**, optional path and model overrides. Local model: base URL, model name, context
size, optional start command, **Start local model**, health. Router: latency threshold, probe interval, hold.

## Selectors (`src/renderer/state/selectors.ts`, pure)

```ts
filesTouched(events: SessionEvent[]): FileActivity[]
// FileActivity = { path: string; reads: number; edits: number; writes: number; deletes: number;
//                  lastOp: FileOp; lastSeq: number; byAgent: boolean }
// One entry per path (case-insensitive on Windows-style paths "C:\..."), counts per op from file.touched events,
// lastOp/lastSeq from the latest one, byAgent true if any touch has an agentId. Sorted by lastSeq, newest first.

subagents(events: SessionEvent[]): SubagentActivity[]
// SubagentActivity = { agentId: string; description: string; agentType?: string; state: 'running' | 'done' | 'failed';
//                      progress?: string; toolCalls: number; startedSeq: number }
// From subagent.started / .progress (latest text) / .finished (ok → done, else failed); toolCalls counts
// tool.started events carrying that agentId. Order of starting. A subagent whose run ended (run.exited after it)
// without subagent.finished is 'failed'.

sessionStats(events: SessionEvent[]): SessionStats
// SessionStats = { inputTokens; outputTokens; cacheReadTokens; cacheWriteTokens; costUsd; toolCalls;
//                  failedToolCalls; turns; durationMs; limits?: { window; utilization?; resetsAt? } }
// usage events: a cumulative report (cumulative: true) is the engine session's running total and includes everything
// reported before it, so the total is the latest cumulative report plus the non-cumulative reports after it
// (recorded: Codex resume 195391 in after 135055; Qwen resume 69184 = 38064 + 31120). With no cumulative report, sum.
// costUsd sums costUsd where present. toolCalls = tool.started count; failedToolCalls = tool.finished with ok false.
// turns = number of run.started. durationMs = sum over runs of (run.exited.ts - run.started.ts).
// limits = the latest limits event.

timeline(events: SessionEvent[]): TimelineItem[]
// Flattens events into display items in seq order: { kind: 'prompt' | 'message' | 'thinking' | 'tool' | 'error'
// | 'stalled' | 'route' | 'exit' | 'diagnostic', seq, turn, ... }. A tool item merges tool.started with its
// tool.finished (same toolId within the same turn): { kind:'tool', toolId, name, toolKind, summary, status:
// 'running' | 'ok' | 'failed', exitCode?, output?, agentId?, children: TimelineItem[] } where children are the items
// of the subagent it started (events with agentId = this toolId). Items with an agentId appear only as children.
// file.touched, usage, limits, session.started, turn.finished, raw and subagent.* produce no items.
```

## Stable test ids

The `data-testid` values above are a contract with `tests/e2e/`. Rename them only together with the tests.

## E2E setup

The app reads these environment variables (only used by tests):

- `SWITCHBOARD_USER_DATA`: directory for settings and sessions (instead of Electron's userData).
- `SWITCHBOARD_BIN_DIR`: look for engine CLIs only in this directory (fake engines in tests).
- `SWITCHBOARD_NO_ROUTER=1`: don't start the router.
  Other environment variables pass through to engine processes (the fake engine reads `FAKE_*`).
