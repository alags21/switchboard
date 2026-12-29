import { spawn } from 'node:child_process';

/** Quotes one argument for a Windows command line. */
function winQuote(arg: string): string {
  return /[\s"&|<>^()%!]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

/** Opens a new terminal window running a command (used for CLI sign-in flows, which need a real terminal). */
export function openInTerminal(command: string, args: string[], title: string): void {
  if (process.platform === 'win32') {
    const line = [command, ...args].map(winQuote).join(' ');
    // `start` opens a new console window; `cmd /k` keeps it open so the user can read the result.
    spawn('cmd.exe', ['/d', '/c', 'start', `"${title}"`, 'cmd.exe', '/k', line], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    }).unref();
  } else if (process.platform === 'darwin') {
    const line = [command, ...args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    spawn('osascript', ['-e', `tell application "Terminal" to do script "${line.replace(/"/g, '\\"')}"`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } else {
    spawn('x-terminal-emulator', ['-e', command, ...args], { detached: true, stdio: 'ignore' }).unref();
  }
}
