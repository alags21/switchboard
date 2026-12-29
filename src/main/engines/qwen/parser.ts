import type { EngineEvent } from '@shared/events';
import { StreamJsonParser } from '../common';
import type { EngineParser, ParserOptions } from '../types';

/** Qwen Code stream-json → normalized events: Claude's schema plus `goal_state` and Qwen tool names. */
export function createParser(opts: ParserOptions = {}): EngineParser {
  return new StreamJsonParser('qwen', {
    cumulativeUsage: opts.resumed === true,
    extra(obj): EngineEvent[] | null {
      if (obj.type === 'system' && obj.subtype !== 'init') return [];
      return null;
    },
  });
}
