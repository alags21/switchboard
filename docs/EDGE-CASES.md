# Edge cases, failure modes and how Switchboard handles them

Each row names the expected behaviour and the test that pins it (U = unit, I = integration, E = end-to-end,
M = manual check before a release). Tests are listed in `docs/TESTING.md`.

## Finding and starting engines

| Case                                                                                                       | Behaviour                                                                                                                                                                                                      | Test |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| CLI not installed                                                                                          | Engine shows "Not installed" with the install command; Dispatch disables it                                                                                                                                    | U, E |
| GUI launch has no shell PATH (Start menu launch)                                                           | Resolve binaries from PATH, then known dirs: `%APPDATA%\npm`, `%USERPROFILE%\.local\bin`, `%LOCALAPPDATA%\Programs`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`; user can set an explicit path | U    |
| npm CLIs are `.cmd`/`.ps1` shims on Windows; Node refuses to spawn `.cmd` without a shell (CVE-2024-27980) | Spawn `.cmd` through `cmd.exe /d /s /c` with every argument quoted by one tested function, never string concatenation of user text; `.ps1` is not used                                                         | U    |
| Prompt contains quotes, `%`, `^`, `&`, newlines, unicode                                                   | Prompt is passed as an argument through the quoting function above (tested with a hostile corpus); if over the command-line limit (~8K on cmd.exe), it is passed on stdin where the CLI supports it            | U    |
| Project folder path has spaces or unicode                                                                  | Always passed as `cwd` to spawn, never in a command string                                                                                                                                                     | U    |
| Not logged in / login expired                                                                              | Status command result shown; run fails fast with "Sign in to <engine>" and a button                                                                                                                            | U, E |
| Login flow needs a browser/terminal                                                                        | Sign in opens the CLI's own login in a new terminal window; status re-checked when the window closes or on focus                                                                                               | M    |
| CLI version changes its JSON                                                                               | Unknown event types become `raw` events (kept, hidden); known types parsed by schema-checked code; a parser test per recorded fixture catches regressions on upgrade                                           | U    |

## Running

| Case                                                           | Behaviour                                                                                                                                                                                                                                                             | Test |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Output chunk ends mid-line, or mid UTF-8 character             | `LineSplitter` buffers bytes until `\n`, decodes per line, strips `\r`                                                                                                                                                                                                | U    |
| Non-JSON line on stdout (warnings, banners)                    | Becomes a `stderr`-style diagnostic event, not a crash                                                                                                                                                                                                                | U    |
| Huge tool output (MBs)                                         | Stored truncated in events (first/last N KB) with the full size noted; UI virtualizes long lists                                                                                                                                                                      | U    |
| Process exits non-zero                                         | `session.finished {status: error}` with the last stderr lines and exit code                                                                                                                                                                                           | U    |
| Process exits without a final result event                     | Finished as error "ended unexpectedly"                                                                                                                                                                                                                                | U    |
| CLI waits for a permission prompt nobody can answer (headless) | Never launched in a prompting mode: Ask maps to read-only/plan modes, Auto-edit and Full auto map to each CLI's non-interactive modes; plus an inactivity watchdog (no output for N minutes, configurable) that flags the session as "stalled" rather than killing it | U, E |
| User cancels                                                   | Kill the whole process tree (`taskkill /T /F` on Windows, process group on Unix); status cancelled; partial events kept                                                                                                                                               | U, M |
| App quits with sessions running                                | Ask to confirm; then kill trees; sessions marked interrupted on next start                                                                                                                                                                                            | U    |
| App crashes mid-session                                        | On start, sessions still "running" in the index become "interrupted"; their logs remain                                                                                                                                                                               | U    |
| Two sessions at once                                           | Allowed for cloud engines; local engine runs one at a time (llama-server has one slot) and queues the rest, shown as queued                                                                                                                                           | U    |
| Follow-up turn on a finished session                           | Uses the engine's resume flag with its own session id from `session.started`                                                                                                                                                                                          | U, M |
| Follow-up turn while the previous turn still runs              | Disabled until the turn ends (or queued)                                                                                                                                                                                                                              | U    |
| Session id never reported (early crash)                        | Follow-ups disabled for that session, with the reason                                                                                                                                                                                                                 | U    |
| Project folder deleted/moved                                   | Dispatch validates the folder; history still opens                                                                                                                                                                                                                    | U    |
| Not a git repo                                                 | Allowed; checkpoint commit option disabled with a note; Codex gets `--skip-git-repo-check`                                                                                                                                                                            | U    |
| Dirty git tree and "checkpoint before start"                   | Creates a checkpoint commit on a `switchboard/checkpoint-*` ref instead of touching the user's branch (stash-free)                                                                                                                                                    | U, M |

## Auto mode / router

| Case                                                                   | Behaviour                                                                                                               | Test                 |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Router port in use                                                     | Pick the next free port; pass it to Claude Code via env per session                                                     | U                    |
| Connection down at start                                               | Starts in local mode (if local server healthy), shows why                                                               | I                    |
| Connection drops mid-request (no response yet)                         | Retry the same request locally at once; switch to local; hold 30 s                                                      | I                    |
| Stream breaks mid-answer                                               | Cut the client connection without a clean end so Claude Code retries; retry goes local                                  | I                    |
| Slow link (probe above threshold)                                      | Switch after N slow probes; back after M good ones                                                                      | U (state machine), I |
| Flapping connection                                                    | Hysteresis + 30 s hold after a failed request                                                                           | U                    |
| User interrupts (client disconnects)                                   | Not treated as a network failure                                                                                        | I                    |
| History has local thinking blocks (empty signature) going to Anthropic | Stripped; thinking disabled for that request if the last assistant turn lacks a thinking block                          | U                    |
| History has Claude thinking blocks going local                         | Stripped                                                                                                                | U                    |
| Conversation longer than the local context                             | Old tool results and long texts trimmed oldest-first, last turns kept intact, pairing of tool_use/tool_result preserved | U                    |
| Server-side tools (web search) offered while local                     | Removed from the local request                                                                                          | U                    |
| Claude Code background (haiku) requests while local                    | Thinking disabled to avoid long side answers                                                                            | U                    |
| Local server not running while offline                                 | Request answered with a clear 503 error naming the fix; UI offers to start it                                           | I, E                 |
| Anthropic returns 429 (usage limit)                                    | Passed through by default; optional setting "fall back to local on rate limit"                                          | U                    |
| Auth headers                                                           | Never sent to the local server; never logged                                                                            | U                    |

## Local model

| Case                                      | Behaviour                                                                    | Test |
| ----------------------------------------- | ---------------------------------------------------------------------------- | ---- |
| No local server configured                | Local engine and Auto fallback show "not set up" with a setup guide          | E    |
| Server configured but down                | Health check fails; Start button if a start command is configured            | U    |
| Start command fails / port taken          | Error with the last log lines                                                | U    |
| Model still loading (503 "loading model") | Shown as "loading", requests wait                                            | U    |
| Qwen Code not installed                   | Local engine unavailable; Auto mode still works through Claude Code + router | U    |

## System, UI, data

| Case                              | Behaviour                                                                                         | Test            |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | --------------- |
| No battery (desktop)              | Battery tile hidden                                                                               | U               |
| Battery API slow or missing       | Polled in the background with timeout; last value kept                                            | U               |
| Sleep/resume                      | Probes resume; running CLIs continue or fail on their own; router state re-evaluated              | M               |
| Second app instance               | Single-instance lock; focuses the existing window                                                 | E               |
| Corrupt settings or session index | Backed up as `.corrupt-<time>`, defaults or a rebuilt index used, user told                       | U               |
| Very long sessions (10K+ events)  | Log streamed from disk, UI list virtualized, metrics computed incrementally                       | U               |
| Renderer reload                   | Re-subscribes and rehydrates running sessions from main                                           | E               |
| Secrets in prompts/outputs        | Stored only in local session logs; no telemetry; logs never include auth headers                  | U               |
| Public repo hygiene               | No machine-specific paths or secrets committed; defaults are generic, user paths live in settings | CI (grep check) |
