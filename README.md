# Switchboard

One desktop app for your coding agents. Dispatch a task to **Claude Code**, **Codex**, or a **local model**, watch
what it is doing (files touched, subagents, tool calls, tokens, cost), and keep working when the internet drops:
in **Auto** mode a Claude Code session moves to a local model mid-task and back when the connection returns.

> Status: under active development. See [docs/PLAN.md](docs/PLAN.md) for what works today.

## What you need

- Windows 10/11 (macOS and Linux builds are planned).
- At least one engine CLI, signed in:
  - [Claude Code](https://docs.claude.com/en/docs/claude-code): `claude auth login`
  - [Codex CLI](https://github.com/openai/codex): `codex login`
  - For local and Auto mode: a local model server with an OpenAI- and Anthropic-compatible API, such as
    [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, plus [Qwen Code](https://github.com/QwenLM/qwen-code)
    for the Local engine.

Switchboard finds the CLIs on your PATH or in their usual install folders, and the Settings screen shows each
engine's sign-in status with a button to sign in. Switchboard never sees your credentials.

## Install

Download the installer from [Releases](https://github.com/alags21/switchboard/releases) (unsigned for now:
Windows SmartScreen will ask you to confirm).

## Develop

```sh
npm install
npm run dev        # app with hot reload
npm test           # unit + integration tests
npm run test:e2e   # end-to-end tests against the built app
npm run build      # production build; npm run dist builds the installer
```

## Docs

- [Architecture](docs/ARCHITECTURE.md): processes, modules, the event schema, engines, the router
- [Build plan](docs/PLAN.md): phases and status
- [Edge cases](docs/EDGE-CASES.md): failure modes and how each is handled
- [Testing](docs/TESTING.md): how tests are written and run
- [Engines](docs/ENGINES.md): exact CLI flags and event formats, per engine and version
- [Contributing](CONTRIBUTING.md)

## License

MIT
