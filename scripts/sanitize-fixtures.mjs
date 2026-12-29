#!/usr/bin/env node
// Copies recorded CLI output into tests/fixtures/<engine>/ with personal details removed, so fixtures can be
// committed to a public repo.
//
//   node scripts/sanitize-fixtures.mjs <engine> <source-file> <dest-name> [--home <dir>] [--cwd <dir>]
//
// What it changes:
// - the recording's working directory (--cwd) becomes C:\work\demo, the user's home (--home) becomes C:\Users\user,
//   in plain and JSON-escaped form;
// - lists of the user's own skills, plugins, slash commands and MCP servers in init events are emptied, and MCP
//   tools (mcp__*) are dropped from tool lists;
// - stderr lines that name the user's MCP servers are replaced by a neutral line.
// Every other byte is kept, so parsers are tested against what the CLIs really print.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function sanitizeText(text, { home, cwd }) {
  const pairs = [];
  const add = (from, to) => {
    if (!from) return;
    pairs.push([from, to]);
    pairs.push([from.replaceAll('\\', '\\\\'), to.replaceAll('\\', '\\\\')]);
    pairs.push([from.replaceAll('\\', '/'), to.replaceAll('\\', '/')]);
    // Claude Code names project folders after the path with every non-alphanumeric character as '-'.
    pairs.push([from.replace(/[^A-Za-z0-9]/g, '-'), to.replace(/[^A-Za-z0-9]/g, '-')]);
  };
  add(cwd, 'C:\\work\\demo');
  add(home, 'C:\\Users\\user');
  let out = text;
  for (const [from, to] of pairs.sort((a, b) => b[0].length - a[0].length)) {
    out = out.split(from).join(to);
  }
  return out;
}

const PERSONAL_LISTS = ['slash_commands', 'skills', 'plugins', 'mcp_servers', 'agents', 'commands'];

export function sanitizeJsonLine(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return line;
  }
  if (obj && obj.type === 'system' && (obj.subtype === 'init' || obj.subtype === 'commands_changed')) {
    for (const key of PERSONAL_LISTS) {
      if (Array.isArray(obj[key])) obj[key] = [];
    }
    if (Array.isArray(obj.tools)) obj.tools = obj.tools.filter((t) => typeof t !== 'string' || !t.startsWith('mcp__'));
  }
  return JSON.stringify(obj);
}

export function sanitizeStderr(text) {
  return text
    .split(/\r?\n/)
    .map((l) => (/mcp/i.test(l) && /(auth|login|server)/i.test(l) ? '[sanitized: MCP server notice]' : l))
    .join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const home = opt('--home') ?? process.env.USERPROFILE ?? process.env.HOME;
  const cwd = opt('--cwd');
  const [engine, src, destName] = args;
  if (!engine || !src || !destName) {
    console.error('usage: sanitize-fixtures.mjs <engine> <source-file> <dest-name> [--home dir] [--cwd dir]');
    process.exit(2);
  }
  const raw = readFileSync(src, 'utf8');
  let out = sanitizeText(raw, { home, cwd });
  out = destName.endsWith('.err')
    ? sanitizeStderr(out)
    : out
        .split('\n')
        .map((l) => (l.trim() ? sanitizeJsonLine(l) : l))
        .join('\n');
  const dest = join('tests', 'fixtures', engine, destName);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, out);
  console.log(`${src} -> ${dest}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').pop())) main();
