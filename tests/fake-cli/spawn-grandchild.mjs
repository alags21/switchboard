#!/usr/bin/env node
// Test helper: starts a long-running grandchild, prints both pids, then waits forever.
import { spawn } from 'node:child_process';

const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
process.stdout.write(JSON.stringify({ type: 'pids', parent: process.pid, grandchild: child.pid }) + '\n');
setInterval(() => {}, 1000);
