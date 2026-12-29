#!/usr/bin/env node
// Fails if tracked files contain a real user's home path or a token-shaped secret. The repo is public.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Files that must contain example paths to test this check.
const ALLOW_FILES = new Set(['scripts/check-hygiene.test.mjs', 'scripts/sanitize-fixtures.test.mjs']);
const PLACEHOLDER_USERS = new Set(['user', 'runneradmin', 'public', 'default']);

const RULES = [
  { name: 'Windows home path', re: /[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)([A-Za-z0-9._-]+)/g, user: 1 },
  { name: 'macOS home path', re: /\/Users\/([A-Za-z0-9._-]+)/g, user: 1 },
  { name: 'home path (slug form)', re: /\b[A-Za-z]--Users-([A-Za-z0-9_]+)-/g, user: 1 },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { name: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: 'OpenAI key', re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/g },
];

export function findProblems(file, text) {
  const problems = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      if (rule.user && PLACEHOLDER_USERS.has(m[rule.user].toLowerCase())) continue;
      problems.push(`${file}: ${rule.name}: ${m[0]}`);
    }
  }
  return problems;
}

function main() {
  const files = execSync('git ls-files', { encoding: 'utf8' }).split('\n').filter(Boolean);
  const problems = [];
  for (const f of files) {
    if (ALLOW_FILES.has(f) || /\.(png|ico|icns|jpg|woff2?)$/.test(f) || f === 'package-lock.json') continue;
    let text;
    try {
      text = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    problems.push(...findProblems(f, text));
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} hygiene problem(s). Remove personal paths and secrets before committing.`);
    process.exit(1);
  }
  console.log(`hygiene: ${files.length} tracked files clean`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('scripts/check-hygiene.mjs')) main();
