import { execCapture } from '../../src/main/engines/detect';

describe('execCapture', () => {
  // Recorded: `codex login status` prints "Logged in using ChatGPT" to stderr, not stdout.
  it('captures stderr as well as stdout, since some CLIs print status to stderr', async () => {
    const r = await execCapture(process.execPath, [
      '-e',
      "process.stdout.write('out line\\n'); process.stderr.write('Logged in using ChatGPT\\n')",
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('out line');
    expect(r.stdout).toContain('Logged in using ChatGPT');
  });
});
