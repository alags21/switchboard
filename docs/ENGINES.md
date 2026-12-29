# Engines: commands, formats and the parser mapping

This is the contract for `src/main/engines/<engine>/`. Parser tests are written from this document and the recorded
fixtures in `tests/fixtures/`, not from the parser code. Versions recorded: Claude Code 2.1.358, Codex CLI 0.162.1,
Qwen Code 0.33.1 (2026-12-29, Windows 11).

## Common rules (all parsers)

- A parser receives each stdout line already parsed as JSON. Lines that are not JSON never reach it (the session
  manager turns them into `diagnostic` events).
- Unknown top-level event types become one `raw` event each. Known events that carry nothing worth showing
  (e.g. Qwen's `goal_state`, Claude's `commands_changed`, `thinking_tokens`, `status`) produce **no** events.
- `toolId` is the engine's own id for the call (Claude/Qwen `tool_use.id`, Codex `item.id`). Codex restarts item
  ids at `item_0` in every run; ids only need to be unique within one run.
- `tool.started.summary`: read/edit/write: the file path; bash: the command; search: the pattern (and path if
  given); agent: the subagent's description; web: the URL or query; todo: "todo list"; other: the tool name.
- `file.touched` is emitted together with (right after) the `tool.started` of a read, edit or write tool, with the
  path from the tool input. Codex `file_change` items emit one `file.touched` per change.
- `tool.finished.ok` is false when the result is marked as an error (`is_error: true`) or a command's exit code is
  non-zero. `output` is the result text passed through `truncateOutput`.
- `agentId`: Claude and Qwen messages with a non-null `parent_tool_use_id` belong to the subagent started by that
  tool call; every event derived from them carries `agentId` = that id.
- `turn.finished` comes from the engine's final result event (Claude/Qwen `result`, Codex `turn.completed` /
  `turn.failed`).

### Tool kind mapping

| Kind   | Claude Code tools                   | Qwen Code tools                                                        |
| ------ | ----------------------------------- | ---------------------------------------------------------------------- |
| read   | `Read`                              | `read_file`, `read_many_files`                                         |
| edit   | `Edit`, `MultiEdit`, `NotebookEdit` | `edit`, `replace`                                                      |
| write  | `Write`                             | `write_file`                                                           |
| bash   | `Bash`, `PowerShell`, `BashOutput`  | `run_shell_command`                                                    |
| search | `Glob`, `Grep`, `LS`                | `glob`, `grep`, `grep_search`, `search_file_content`, `list_directory` |
| agent  | `Agent`, `Task`                     | `task`, `agent`                                                        |
| web    | `WebFetch`, `WebSearch`             | `web_fetch`, `web_search`, `google_web_search`                         |
| todo   | `TodoWrite`                         | `todo_write`                                                           |
| other  | anything else (including MCP tools) | anything else                                                          |

Codex: `command_execution` items are `bash` (name `command_execution`); `file_change` items are tool calls named
`file_change` of kind `edit`; `web_search` items are `web`; `mcp_tool_call` items are `other`.

## Claude Code (`claude`)

Command (new conversation):
`claude -p --output-format stream-json --verbose --permission-prompts none --permission-mode <mode> --session-id <uuid> [--model <m>] -- <prompt>`,
stdin closed. The prompt goes last after `--`, so a prompt starting with `-` is never read as a flag (verified). Follow-up: replace `--session-id <uuid>` with `--resume <id>`.

| PermissionLevel | `--permission-mode`                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| read-only       | `plan`                                                                                                           |
| auto-edit       | `auto` (a classifier approves safe actions; anything that would prompt is denied by `--permission-prompts none`) |
| full-auto       | `bypassPermissions`                                                                                              |

Login: `claude auth login` (subscription; `--console` for API billing). Status: `claude auth status` prints JSON with
`loggedIn`, `authMethod`, `email`, `loginExpiresAt`.

Stream mapping:

| Line                                                       | Events                                                                                                                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system/init`                                              | `session.started` {engineSessionId: `session_id`, model, cwd}                                                                                                                      |
| `assistant` content `text`                                 | `message`                                                                                                                                                                          |
| `assistant` content `thinking` (non-empty `thinking`)      | `thinking`                                                                                                                                                                         |
| `assistant` content `tool_use`                             | `tool.started` (+ `file.touched` for read/edit/write; + `subagent.started` {agentId: tool id, description: `input.description`, agentType: `input.subagent_type`} for agent tools) |
| `user` content `tool_result`                               | `tool.finished` (+ `subagent.finished` if the tool started a subagent)                                                                                                             |
| `system/task_progress`                                     | `subagent.progress` {agentId: `tool_use_id`, text: `description`}                                                                                                                  |
| `system/task_started`, `task_updated`, `task_notification` | nothing (covered by the tool_use / tool_result pair)                                                                                                                               |
| `rate_limit_event`                                         | `limits` {window: `rate_limit_info.rateLimitType`, utilization: `unifiedWindows[window].utilization` when present, resetsAt: `resetsAt`×1000, status}                              |
| `stream_event` (only with `--include-partial-messages`)    | nothing: the complete `assistant` message follows                                                                                                                                  |
| `result`                                                   | `usage` (fields below, cumulative: false) then `turn.finished` {ok: `is_error` false and subtype `success`, result, durationMs: `duration_ms`, numTurns: `num_turns`}              |

`usage` from `result`: summed over the models in `model_usage_since_last_result` (this turn only, subagents
included): inputTokens = `inputTokens`, outputTokens = `outputTokens`, cacheReadTokens = `cacheReadInputTokens`,
cacheWriteTokens = `cacheCreationInputTokens`, costUsd = `costUSD`. Only when that object is missing, fall back to
`result.usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`) and
`total_cost_usd`. Reason (recorded): `result.usage` leaves out subagent tokens, and after `--resume`
`total_cost_usd` is the running session total while the token counts are per turn.

`agentType` comes from the Agent tool's `input.subagent_type` when present (absent in the recorded run, where only
`system/task_started` names it); `system/task_started` itself produces no event.

## Codex (`codex`)

Command: `codex exec --json --skip-git-repo-check -C <cwd> <sandbox flags> [-m <model>] -- <prompt>`, stdin closed (it
otherwise reads extra input from stdin). Follow-up: `codex exec resume --json <id> -- <prompt>` (keeps the original
sandbox and directory; spawn with the same `cwd`).

| PermissionLevel | flags                                        |
| --------------- | -------------------------------------------- |
| read-only       | `-s read-only`                               |
| auto-edit       | `-s workspace-write`                         |
| full-auto       | `--dangerously-bypass-approvals-and-sandbox` |

Login: `codex login` (ChatGPT or API key). Status: `codex login status` prints e.g. "Logged in using ChatGPT";
not logged in exits non-zero.

| Line                                 | Events                                                                                                                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `thread.started`                     | `session.started` {engineSessionId: `thread_id`}                                                                                                                                                                                 |
| `turn.started`                       | nothing                                                                                                                                                                                                                          |
| `item.started` `command_execution`   | `tool.started` {name `command_execution`, kind bash, summary: `command`}                                                                                                                                                         |
| `item.completed` `command_execution` | `tool.finished` {ok: `exit_code` = 0, exitCode, output: `aggregated_output`} (and a `tool.started` first if no `item.started` was seen for that id)                                                                              |
| `item.completed` `file_change`       | `tool.started` {name `file_change`, kind edit, summary: the first path (+ "and N more")} then one `file.touched` per change (`kind` add → write, update → edit, delete → delete) then `tool.finished` {ok: `status` = completed} |
| `item.completed` `agent_message`     | `message`                                                                                                                                                                                                                        |
| `item.completed` `reasoning`         | `thinking`                                                                                                                                                                                                                       |
| `item.completed` `error`             | `diagnostic` {level warn}                                                                                                                                                                                                        |
| `turn.completed`                     | `usage` {inputTokens: `input_tokens`, outputTokens: `output_tokens`, cacheReadTokens: `cached_input_tokens`, cumulative: true} then `turn.finished` {ok: true}                                                                   |
| `turn.failed`                        | `error` {fatal: true, message: the inner error message when `error.message` is JSON, else as is} then `turn.finished` {ok: false}                                                                                                |
| top-level `error`                    | `error` {fatal: false} (a `turn.failed` follows if the turn fails)                                                                                                                                                               |

Codex error messages are double-encoded: `error.message` is a JSON string containing `{"error": {"message": ...}}` or
`{"detail": ...}`. Show the innermost human message; keep the code (e.g. `model_not_found`) in `code`.

## Qwen Code (`qwen`)

Command: `qwen -o stream-json --approval-mode <mode> [-m <model>] [--resume <id>] --prompt=<prompt>` with `cwd` set (no
directory flag), stdin closed. Qwen rejects a prompt after `--` ("No input provided"), and a positional prompt
starting with `-` would be read as a flag, so the prompt is passed as `--prompt=<text>` (deprecated but working in
0.33.1, verified with a prompt starting with `-h`).

| PermissionLevel | `--approval-mode` |
| --------------- | ----------------- |
| read-only       | `plan`            |
| auto-edit       | `auto-edit`       |
| full-auto       | `yolo`            |

No login (local endpoint configured in Qwen Code's settings or via environment).

The stream follows Claude Code's schema with these differences (see the Claude table for the shared mapping):

- An extra `stream_event` of type `goal_state` on line 2: no events.
- Thinking and the following text/tool_use arrive as separate `assistant` messages.
- Tool names are Qwen's own (see the kind table); `tool_result.content` is a plain string.
- `result` has no `total_cost_usd`; after `--resume`, `result.usage` counts the whole session, so its `usage` event
  is `cumulative: true` when the run was a resume. The parser cannot know that from the stream alone: the
  command builder's caller sets it (`createParser({ resumed: true })`). Without the option, `cumulative: false`.
- Errors such as an unknown resume id or a tool-call limit print to stderr and exit non-zero with no `result` line;
  the session manager reports those from the exit code and stderr.
