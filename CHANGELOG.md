# Changelog

## 0.1.0 (2026-12-29)

First release.

- Phase 6: Windows installer and portable exe (unsigned), app icon, release workflow on version tags,
  packaged-app smoke test in CI, verified with real Claude Code, Codex, local and Auto-mode runs.
- Phase 5: battery and power draw (Windows, macOS, Linux) in the top bar and Metrics; per-engine totals and
  route-switch history; fix: Codex sign-in status is printed to stderr and was read as signed out.
- Phase 4: the app UI: mission control (session list, live timeline with nested subagents, files, subagents,
  session stats, route), dispatch with engine availability and permission levels, settings (engine status and
  sign-in, local model, router), basic metrics; the router starts with the app and Auto sessions record switches.
- Phase 3: router for Auto mode (TypeScript port of the tested prototype): request transforms both ways,
  connectivity state machine with hysteresis and hold, streaming proxy with local fallback and stream-cut handling.
- Phase 2: settings and session stores (atomic writes, crash and corruption recovery), engine detection with
  version and sign-in status, session manager (turns, follow-ups, cancel, stall watchdog, local queue, Auto mode).
- Phase 1: normalized event schema; Claude Code, Codex and Qwen Code adapters (commands, auth status, parsers)
  tested against recorded CLI output; Windows-safe process runner with tree kill; binary resolution.
- Phase 0: project plan, architecture, edge cases, testing approach; Electron + React + TypeScript scaffold; CI.
