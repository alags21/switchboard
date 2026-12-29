import type { EngineEvent, EngineId } from '@shared/events';

/** How much an engine may do without asking. Headless runs can never answer a prompt (see docs/PLAN.md). */
export type { PermissionLevel } from '@shared/sessions';
import type { PermissionLevel } from '@shared/sessions';

export interface RunRequest {
  prompt: string;
  cwd: string;
  permission: PermissionLevel;
  model?: string;
  /** The engine's own session id from a previous turn, to continue that conversation. */
  resumeId?: string;
  /** Session id to assign to a new conversation, when the engine accepts one. */
  newSessionId?: string;
}

/** Everything needed to start the process. Built by a pure function, so it is unit-testable. */
export interface SpawnSpec {
  /** Bare command name ("claude") or an absolute path to the binary. */
  command: string;
  args: string[];
  cwd: string;
  /** Extra environment variables (merged over the app's environment). */
  env: Record<string, string>;
}

/** Stateful translator from one engine's JSON lines to normalized events. One instance per process run. */
export interface EngineParser {
  /** Called with each parsed JSON object from stdout, in order. */
  parse(obj: unknown): EngineEvent[];
}

export interface ParserOptions {
  /** The run continues an earlier engine session (some engines then report cumulative usage). */
  resumed?: boolean;
}

export interface EngineInfo {
  id: EngineId;
  displayName: string;
  /** Executable name looked up on PATH and in known install folders. */
  binary: string;
  /** Shown when the CLI is missing. */
  installHint: string;
  /** Command that prints login status, and how to read it. */
  authStatusArgs: string[];
  /** Command that starts the CLI's own login flow (run in a terminal window). */
  loginArgs: string[];
}

export interface EngineAdapter extends EngineInfo {
  buildCommand(req: RunRequest, binaryPath: string): SpawnSpec;
  createParser(opts?: ParserOptions): EngineParser;
  /** Reads the auth status command's stdout. */
  parseAuthStatus(stdout: string, exitCode: number | null): AuthStatus;
}

export interface AuthStatus {
  loggedIn: boolean;
  /** e.g. "Claude subscription", "ChatGPT". */
  method?: string;
  account?: string;
  /** Epoch ms when the login expires, if known. */
  expiresAt?: number;
  detail?: string;
}
