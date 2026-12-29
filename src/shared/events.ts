// The normalized event schema. Every engine's output is translated into these events (by its parser in
// src/main/engines/<engine>/parser.ts); the session manager adds the run-level ones. The UI and metrics only ever
// see this format.
import { z } from 'zod';

export const ENGINE_IDS = ['claude', 'codex', 'qwen'] as const;
export const EngineIdSchema = z.enum(ENGINE_IDS);
export type EngineId = z.infer<typeof EngineIdSchema>;

/** What a tool does, for grouping and icons. */
export const TOOL_KINDS = ['read', 'edit', 'write', 'bash', 'search', 'agent', 'web', 'todo', 'other'] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export const FILE_OPS = ['read', 'edit', 'write', 'delete'] as const;
export type FileOp = (typeof FILE_OPS)[number];

/**
 * `agentId` on an event means it happened inside a subagent: it is the id of the tool call that started that
 * subagent (the `agentId` of its `subagent.started` event). Absent = the main agent.
 */
const agent = { agentId: z.string().optional() };

export const EngineEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.started'),
    /** The engine's own session/thread id, used to resume the conversation for a follow-up turn. */
    engineSessionId: z.string().optional(),
    model: z.string().optional(),
    cwd: z.string().optional(),
  }),
  z.object({ type: z.literal('message'), text: z.string(), ...agent }),
  z.object({ type: z.literal('thinking'), text: z.string(), ...agent }),
  z.object({
    type: z.literal('tool.started'),
    toolId: z.string(),
    /** The engine's tool name, e.g. "Edit", "run_shell_command", "command_execution". */
    name: z.string(),
    kind: z.enum(TOOL_KINDS),
    /** One line for display: a path, a command, a search pattern, a subagent description. */
    summary: z.string(),
    input: z.unknown().optional(),
    ...agent,
  }),
  z.object({
    type: z.literal('tool.finished'),
    toolId: z.string(),
    ok: z.boolean(),
    /** Tool output, truncated (see truncateOutput). */
    output: z.string().optional(),
    exitCode: z.number().optional(),
    ...agent,
  }),
  z.object({
    type: z.literal('file.touched'),
    /** Path as the engine reported it (usually absolute). */
    path: z.string(),
    op: z.enum(FILE_OPS),
    toolId: z.string().optional(),
    ...agent,
  }),
  z.object({
    type: z.literal('subagent.started'),
    agentId: z.string(),
    description: z.string(),
    agentType: z.string().optional(),
  }),
  z.object({ type: z.literal('subagent.progress'), agentId: z.string(), text: z.string() }),
  z.object({ type: z.literal('subagent.finished'), agentId: z.string(), ok: z.boolean() }),
  z.object({
    type: z.literal('usage'),
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number().optional(),
    cacheWriteTokens: z.number().optional(),
    costUsd: z.number().optional(),
    /** True if the numbers are totals for the whole engine session (e.g. after a resume), not just this turn. */
    cumulative: z.boolean(),
  }),
  z.object({
    type: z.literal('limits'),
    /** e.g. "five_hour", "seven_day". */
    window: z.string(),
    /** 0..1 share of the window used, when reported. */
    utilization: z.number().optional(),
    /** Epoch milliseconds. */
    resetsAt: z.number().optional(),
    status: z.string().optional(),
  }),
  z.object({ type: z.literal('diagnostic'), level: z.enum(['info', 'warn', 'error']), text: z.string() }),
  z.object({ type: z.literal('error'), message: z.string(), fatal: z.boolean(), code: z.string().optional() }),
  z.object({
    type: z.literal('turn.finished'),
    ok: z.boolean(),
    /** Final answer text, when the engine reports one. */
    result: z.string().optional(),
    durationMs: z.number().optional(),
    numTurns: z.number().optional(),
  }),
  /** An event the parser does not understand. Kept in the log, hidden in the UI. */
  z.object({ type: z.literal('raw'), data: z.unknown() }),
]);
export type EngineEvent = z.infer<typeof EngineEventSchema>;

/** Events the session manager and router add (not produced by parsers). */
export const RunEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('run.started'),
    engine: EngineIdSchema,
    mode: z.enum(['direct', 'auto']),
    prompt: z.string(),
    cwd: z.string(),
    command: z.string(),
  }),
  z.object({
    type: z.literal('run.exited'),
    status: z.enum(['ok', 'error', 'cancelled', 'interrupted']),
    exitCode: z.number().nullable(),
    message: z.string().optional(),
  }),
  z.object({ type: z.literal('run.stalled'), silentMs: z.number() }),
  z.object({ type: z.literal('route.changed'), backend: z.enum(['cloud', 'local']), reason: z.string() }),
]);
export type RunEvent = z.infer<typeof RunEventSchema>;

export type AnyEvent = EngineEvent | RunEvent;

/** An event as stored and sent to the UI: stamped with order and time by the session manager. */
export type SessionEvent = AnyEvent & { seq: number; ts: number; turn: number };

export type EventOf<T extends AnyEvent['type']> = Extract<AnyEvent, { type: T }>;

const OUTPUT_HEAD = 4000;
const OUTPUT_TAIL = 1000;

/** Keeps the start and end of a long tool output. */
export function truncateOutput(text: string): string {
  if (text.length <= OUTPUT_HEAD + OUTPUT_TAIL + 100) return text;
  const cut = text.length - OUTPUT_HEAD - OUTPUT_TAIL;
  return `${text.slice(0, OUTPUT_HEAD)}\n… [${cut} characters omitted] …\n${text.slice(-OUTPUT_TAIL)}`;
}
