# Switchboard

![Switchboard icon](build/icon.png)

One desktop app for your coding agents. Dispatch a task to **Claude Code**, **Codex**, or a **local model**, watch what
it does as it works (tool calls, files touched, subagents, tokens, cost, plan usage), and keep working when the
internet drops: in **Auto** mode a Claude Code session moves to your local model mid-task and back when the connection
returns, without losing the conversation.

Switchboard drives the official CLIs you already use. It never sees or stores your credentials.

## Install (Windows)

1. Download `switchboard-<version>-setup.exe` from [Releases](https://github.com/alags21/switchboard/releases) (or
   the portable `.exe`, which needs no install).
2. Run it. The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC": click
   **More info → Run anyway**. It installs for your user only (no admin) and adds a desktop shortcut.

macOS and Linux builds are planned; you can run from source on both today (see Develop).

## Set up your engines

You need at least one of these, installed and signed in:

| Engine            | Install                                                                          | Sign in                                                       |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Claude Code       | [docs.claude.com/claude-code](https://docs.claude.com/en/docs/claude-code/setup) | `claude auth login`, or **Settings → Sign in** in Switchboard |
| Codex             | `npm install -g @openai/codex`                                                   | `codex login`, or **Settings → Sign in**                      |
| Local (Qwen Code) | `npm install -g @qwen-code/qwen-code`                                            | none                                                          |

Switchboard finds the CLIs on your PATH and in their usual install folders. **Settings** shows each one's version and
sign-in status; set a path there if yours lives somewhere unusual.

### Local model (for the Local engine and Auto mode's offline fallback)

Run a local server that speaks both the OpenAI and Anthropic APIs, such as llama.cpp's `llama-server`:

```sh
llama-server -m <model.gguf> -ngl 99 -c 65536 --alias my-local-model --port 8080
```

In **Settings → Local model**, set the server URL (`http://127.0.0.1:8080`), the model name (the `--alias`), the
context size, and optionally a start command so you can start the server from Switchboard. Qwen Code gets this
endpoint automatically unless its own settings file says otherwise.

## Using it

- **Dispatch**: write the task, pick the project folder, choose an engine and a permission level, press Start.
  - _Read only_: plans and answers, changes nothing.
  - _Auto-edit_: edits files; anything risky that would need approval is refused automatically.
  - _Full auto_: does anything without asking. Use it on code you can roll back.
- **Sessions**: the live timeline of each session (prompts, answers, thinking, tool calls with results, subagent work
  nested under the call that started it, errors), with the files, subagents, tokens, cost and plan usage on the
  right. Send a follow-up from the box at the bottom; **Cancel** stops the whole process tree.
- **Metrics**: totals per engine, the history of Auto-mode switches, battery and power draw.

### Auto mode: working offline

Choose **Auto** in Dispatch. Claude Code then talks to the Anthropic API through a small router inside Switchboard:

- every few seconds the router checks the connection; two failed or slow checks (default over 2 s) switch to the local
  model, three good ones switch back;
- a request that fails, or an answer that breaks off halfway, is retried on the local model at once;
- after a failure it stays local for at least 30 s, so a flaky connection doesn't flip back and forth;
- the session, its history and its files stay the same; the switch shows in the timeline and the top bar.

Start the session while you still have a connection if your Claude login might need refreshing. Local mode is slower
and weaker than Claude on hard problems; it is there so work doesn't stop.

## Troubleshooting

| Problem                                       | Fix                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| An engine card is disabled                    | Its reason is on the card: install the CLI or sign in (Settings → Sign in, then Re-check). |
| Auto is disabled                              | The router didn't start; see `%APPDATA%\Switchboard\logs\router.log`.                      |
| "Offline, and the local model is not running" | Start your local server (Settings → Start local model).                                    |
| A session says "No output for 5 m"            | The engine may be stuck or waiting; Cancel it. The threshold is in settings.               |

Data lives in `%APPDATA%\Switchboard` (settings, session logs, router log). There is no telemetry.

## Develop

```sh
npm install        # also downloads Electron (approve install scripts if npm asks)
npm run dev        # the app with hot reload
npm test           # unit + integration tests (Vitest)
npm run build && npm run test:e2e   # end-to-end tests against the built app (Playwright)
npm run dist       # installer and portable exe in dist/
```

## Docs

- [Architecture](docs/ARCHITECTURE.md): processes, modules, the event schema
- [Engines](docs/ENGINES.md): exact CLI flags and event formats per engine and version
- [Router](docs/ROUTER.md): Auto mode
- [UI](docs/UI.md): screens, selectors, test ids
- [Edge cases](docs/EDGE-CASES.md) · [Testing](docs/TESTING.md) · [Plan](docs/PLAN.md) · [Contributing](CONTRIBUTING.md)

## License

MIT
