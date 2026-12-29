# Build plan

Each phase is one branch and one pull request. In every phase the tests are written and committed **before**
the code (a "tests:" commit that fails, then "feat:" commits that make it pass), CI must be green, and the PR is
merged before the next phase starts. The status column is updated as phases land.

Tests are not allowed to agree with the code by construction: parser tests use real recorded CLI output and
expected values written from the CLI's documented behaviour, router tests use real HTTP servers, and UI tests
drive the built app. See `docs/TESTING.md`.

| Phase          | Scope                                                                                                                                                                                                                                            | Done when                                                                                                                                             | Status               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 0. Foundation  | Plan and docs; electron-vite + React + TS scaffold; ESLint/Prettier; Vitest; Playwright smoke test; CI (lint, typecheck, unit on Windows and Linux; E2E on Windows); repo hygiene check                                                          | App window opens; CI green on `main`                                                                                                                  | Done (PR #1)         |
| 1. Engine core | Normalized event schema; `LineSplitter`; Claude, Codex and Qwen parsers from recorded fixtures; command builders (flags, permission mapping, resume); Windows-safe spawn and argument quoting; binary resolution; `ProcessRunner` with tree kill | Every fixture parses to the hand-written expected events; quoting survives a hostile corpus                                                           | Done (PR #2)         |
| 2. Sessions    | `SessionManager` (start, follow-up turn, cancel, stall watchdog, local queue, crash recovery); `SessionStore` (JSONL + index, corruption recovery); settings store; engine detection and auth status                                             | Fake-CLI runs go through the full lifecycle; restart recovers interrupted sessions                                                                    | Done (PR #3)         |
| 3. Router      | TypeScript port of the proven router: transforms, probe state machine, proxy with fallback/hold/stream-cut handling; local server health                                                                                                         | Integration tests with a fake upstream and fake local server: down, slow, recover, mid-request drop, mid-stream cut, client disconnect, mixed history | Done (PR #4)         |
| 4. App UI      | Typed preload API; Mission control (sessions, live stream, files, subagents, route, session stats); Dispatch (engines, permissions, fallback, checks); Settings (engine paths, sign in, local model, router); live updates over IPC              | E2E with fake CLIs: dispatch → events render → files/subagents panels update → follow-up → cancel                                                     | Done (PR #5)         |
| 5. Metrics     | Battery/power sampling; per-session and per-engine aggregates; route timeline; Metrics screen                                                                                                                                                    | Aggregates unit-tested; screen renders recorded sessions                                                                                              | Done (PR #6)         |
| 6. Ship        | electron-builder Windows installer + portable exe; release workflow on tags; README install guide; real runs on this machine against Claude, Codex, local and Auto with a simulated outage                                                       | A tagged release with an installer that runs these real tasks                                                                                         | Done (PR #7, v0.1.0) |
| Later          | Race mode (worktrees), handoff between engines, approval dialogs through Claude's permission prompt tool, Dispatch verifier, macOS/Linux packages                                                                                                |                                                                                                                                                       |                      |

## Phase 6 verification (2026-12-29, Windows 11, packaged app)

Real engines through `dist/win-unpacked/Switchboard.exe`, driven by Playwright through the app's own API:

| Run                                                                                         | Result                                                                                                 |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Claude Code, auto-edit, fix a bug                                                           | Fixed; Read ×2 + Edit captured as tool calls and file touches                                          |
| Codex, auto-edit, fix a bug and run the tests                                               | Fixed in 24 s; shell commands + file change captured                                                   |
| Local Qwen Code, fix a bug                                                                  | Fixed in 36 s; reads and edit captured                                                                 |
| Auto mode, network dropped 4 s into the task (simulated in front of the real Anthropic API) | Switched to local ("probe failed"), the local model finished the fix, the switch shows in the timeline |

Found and fixed by these runs: Codex prints its sign-in status to stderr (it showed as signed out); the composer
filled the view when no banner was shown.

## Decisions (and why)

- **Drive the CLIs, don't reimplement agents.** Each engine's own CLI handles auth, tools, sandboxing and
  updates. Switchboard only needs their documented headless JSON modes.
- **One normalized event schema.** The UI and metrics never see engine-specific formats; adding an engine is a
  parser and a command builder.
- **Never launch an engine in a mode that can prompt.** Headless runs cannot answer prompts. Recorded: Claude
  Code in `acceptEdits` waited forever on an unapproved shell command. Claude gets
  `--permission-prompts none` (anything that would prompt is denied), Codex and Qwen get non-interactive modes.
- **Close stdin.** Codex and Claude both wait on an open stdin in print mode (recorded warnings).
- **Router in TypeScript inside the app.** Users don't need Python; the logic is the one tested in
  `local-ai-lab/router` (design notes in `docs/ROUTER.md`).
- **No native modules.** JSONL files instead of SQLite, so builds need no rebuild step.
- **No credentials in Switchboard.** Sign-in runs each CLI's own login.

## Risks

| Risk                                                 | Mitigation                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| CLI output formats change                            | Fixture tests per version; unknown events kept as `raw`; ENGINES.md records versions |
| Windows process quirks (.cmd shims, PATH, tree kill) | One spawn module with dedicated tests; manual check in phase 6                       |
| Router edge cases with Anthropic's API rules         | Ported transform tests + real-request check in phase 6                               |
| Overnight time box                                   | Phases ordered so each merged phase is usable; later phases are additive             |
