import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineEvent } from '../../src/shared/events';
import type { EngineParser } from '../../src/main/engines/types';

const ROOT = join(__dirname, '..', 'fixtures');

/** The recorded JSON objects of a fixture, one per non-empty line. */
export function fixtureObjects(engine: string, name: string): unknown[] {
  return readFileSync(join(ROOT, engine, name), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);
}

/** Runs every object of a fixture through a fresh parser and returns all events in order. */
export function parseFixture(engine: string, name: string, createParser: () => EngineParser): EngineEvent[] {
  const parser = createParser();
  return fixtureObjects(engine, name).flatMap((obj) => parser.parse(obj));
}

export function ofType<T extends EngineEvent['type']>(events: EngineEvent[], type: T) {
  return events.filter((e): e is Extract<EngineEvent, { type: T }> => e.type === type);
}
