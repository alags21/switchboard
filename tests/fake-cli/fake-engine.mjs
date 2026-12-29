#!/usr/bin/env node
// Test helper that behaves like an engine CLI. Configured by environment variables:
//   FAKE_FIXTURE    path of a recorded .jsonl to print line by line
//   FAKE_DELAY_MS   delay between lines (default 5)
//   FAKE_NOISE      a non-JSON line to print before the fixture
//   FAKE_STDERR     text to write to stderr
//   FAKE_HANG=1     keep running after printing (for cancel/stall tests)
//   FAKE_EXIT       exit code (default 0)
//   FAKE_RECORD     file to append {args, env: {ANTHROPIC_BASE_URL}} to, as a JSON line
import { appendFileSync, readFileSync } from 'node:fs';

const env = process.env;
if (env.FAKE_RECORD) {
  appendFileSync(
    env.FAKE_RECORD,
    JSON.stringify({ args: process.argv.slice(2), env: { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL ?? null } }) + '\n',
  );
}
const lines = env.FAKE_FIXTURE
  ? readFileSync(env.FAKE_FIXTURE, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
  : [];
const delay = Number(env.FAKE_DELAY_MS ?? 5);
if (env.FAKE_NOISE) process.stdout.write(env.FAKE_NOISE + '\n');
if (env.FAKE_STDERR) process.stderr.write(env.FAKE_STDERR + '\n');

let i = 0;
function next() {
  if (i < lines.length) {
    process.stdout.write(lines[i++] + '\n');
    setTimeout(next, delay);
  } else if (env.FAKE_HANG === '1') {
    setInterval(() => {}, 1000);
  } else {
    process.exit(Number(env.FAKE_EXIT ?? 0));
  }
}
next();
