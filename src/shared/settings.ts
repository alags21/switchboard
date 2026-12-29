import { z } from 'zod';

const engineSettings = z
  .object({
    /** Absolute path to the CLI, if it should not be looked up. */
    path: z.string().optional(),
    model: z.string().optional(),
  })
  .prefault({});

export const SettingsSchema = z.object({
  engines: z.object({ claude: engineSettings, codex: engineSettings, qwen: engineSettings }).prefault({}),
  /** Engine pre-selected in Dispatch. "auto" = Claude Code with local fallback. */
  defaultEngine: z.enum(['auto', 'claude', 'codex', 'qwen']).default('auto'),
  defaultPermission: z.enum(['read-only', 'auto-edit', 'full-auto']).default('auto-edit'),
  /** A run that prints nothing for this long is flagged as stalled. */
  stallMinutes: z.number().min(1).max(120).default(5),
  router: z
    .object({
      upstream: z.string().default('https://api.anthropic.com'),
      maxLatencyMs: z.number().min(100).default(2000),
      failThreshold: z.number().int().min(1).default(2),
      recoverThreshold: z.number().int().min(1).default(3),
      holdSeconds: z.number().min(0).default(30),
      probeSeconds: z.number().min(1).default(5),
    })
    .prefault({}),
  local: z
    .object({
      /** Base URL of the local OpenAI- and Anthropic-compatible server. */
      baseUrl: z.string().default('http://127.0.0.1:8080'),
      model: z.string().default('local-model'),
      contextTokens: z.number().int().min(4096).default(65536),
      /** Optional command that starts the local server (run in a minimized window). */
      startCommand: z.string().optional(),
    })
    .prefault({}),
  /** Phone access (docs/REMOTE.md). Off by default. */
  remote: z
    .object({
      enabled: z.boolean().default(false),
      port: z.number().int().min(1024).max(65535).default(8765),
    })
    .prefault({}),
  recentProjects: z.array(z.string()).max(20).default([]),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});
