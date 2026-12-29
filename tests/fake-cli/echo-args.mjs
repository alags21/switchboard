#!/usr/bin/env node
// Test helper: prints its arguments and whether stdin is closed, as JSON lines, then exits with $FAKE_EXIT.
const lines = [
  { type: 'args', args: process.argv.slice(2) },
  { type: 'cwd', cwd: process.cwd() },
];
let stdinData = '';
process.stdin.on('data', (d) => (stdinData += d));
process.stdin.on('end', () => {
  lines.push({ type: 'stdin', closed: true, data: stdinData });
  for (const l of lines) process.stdout.write(JSON.stringify(l) + '\n');
  process.stderr.write('a diagnostic on stderr\n');
  process.exit(Number(process.env.FAKE_EXIT ?? 0));
});
// If stdin is never closed, the parent's run would hang; report that after a short wait instead.
setTimeout(() => {
  process.stdout.write(JSON.stringify({ type: 'stdin', closed: false }) + '\n');
  process.exit(3);
}, 5000).unref();
