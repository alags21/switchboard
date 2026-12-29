# Changelog

## Unreleased

- Phase 3: router for Auto mode (TypeScript port of the tested prototype): request transforms both ways,
  connectivity state machine with hysteresis and hold, streaming proxy with local fallback and stream-cut handling.
- Phase 2: settings and session stores (atomic writes, crash and corruption recovery), engine detection with
  version and sign-in status, session manager (turns, follow-ups, cancel, stall watchdog, local queue, Auto mode).
- Phase 1: normalized event schema; Claude Code, Codex and Qwen Code adapters (commands, auth status, parsers)
  tested against recorded CLI output; Windows-safe process runner with tree kill; binary resolution.
- Phase 0: project plan, architecture, edge cases, testing approach; Electron + React + TypeScript scaffold; CI.
