# Contributing

## Workflow

- Branch from `main`; one phase or feature per pull request.
- Write the tests first and commit them (`tests: ...`), then the code (`feat: ...` / `fix: ...`).
- `npm run check` must pass locally; CI runs it on Windows and Linux plus E2E on Windows.
- Update the docs your change affects in the same PR: `docs/PLAN.md` status, `docs/EDGE-CASES.md` rows,
  `docs/ENGINES.md` when a CLI's flags or output change, `CHANGELOG.md`.

## Adding an engine

1. Record real output: run the CLI headless on a small task (read, edit, shell, subagent if it has them) and
   sanitize it: `node scripts/sanitize-fixtures.mjs <engine> <file> <name>.jsonl --cwd <recording dir>`.
2. Write `src/main/engines/<engine>/parser.test.ts` with the events you expect, written by reading the fixture.
3. Implement `command.ts` and `parser.ts` against the `EngineAdapter` interface; register it in
   `src/main/engines/registry.ts`.
4. Document flags and the event format in `docs/ENGINES.md`.

## Code style

TypeScript strict mode, ESLint + Prettier (`npm run lint`, `npm run format`). Pure logic stays free of I/O; I/O
goes behind small interfaces so it can be faked in tests. Never commit machine-specific paths or credentials;
CI checks for them.
