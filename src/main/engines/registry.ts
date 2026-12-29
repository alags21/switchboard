import type { EngineId } from '@shared/events';
import { claude } from './claude';
import { codex } from './codex';
import { qwen } from './qwen';
import type { EngineAdapter } from './types';

/** All engines. Adding one: a folder with its adapter, and one entry here. */
export const ENGINES: Record<EngineId, EngineAdapter> = { claude, codex, qwen };

/** Engines that run on the local model server, which handles one request at a time. */
export const LOCAL_ENGINES: ReadonlySet<EngineId> = new Set(['qwen']);
