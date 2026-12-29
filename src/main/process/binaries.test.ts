import { resolveBinary, knownDirs } from './binaries';

/** A fake file system: the set of existing files. */
const fs = (...files: string[]) => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return (p: string) => set.has(p.toLowerCase());
};

const winEnv = {
  PATH: 'C:\\Windows\\system32;C:\\Users\\user\\AppData\\Roaming\\npm',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  APPDATA: 'C:\\Users\\user\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local',
  USERPROFILE: 'C:\\Users\\user',
};

describe('resolveBinary on Windows', () => {
  it('finds an npm .cmd shim on PATH and ignores the extensionless sh shim next to it', () => {
    const exists = fs(
      'C:\\Users\\user\\AppData\\Roaming\\npm\\codex',
      'C:\\Users\\user\\AppData\\Roaming\\npm\\codex.cmd',
    );
    expect(resolveBinary('codex', { platform: 'win32', env: winEnv, exists })).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\npm\\codex.cmd',
    );
  });

  it('prefers .exe over .cmd in the same folder (PATHEXT order)', () => {
    const exists = fs('C:\\tools\\x.cmd', 'C:\\tools\\x.exe');
    expect(resolveBinary('x', { platform: 'win32', env: { ...winEnv, PATH: 'C:\\tools' }, exists })).toBe(
      'C:\\tools\\x.exe',
    );
  });

  it('falls back to known install folders when PATH lacks them (Start menu launch)', () => {
    const exists = fs('C:\\Users\\user\\.local\\bin\\claude.exe');
    expect(resolveBinary('claude', { platform: 'win32', env: { ...winEnv, PATH: 'C:\\Windows' }, exists })).toBe(
      'C:\\Users\\user\\.local\\bin\\claude.exe',
    );
  });

  it('uses an explicit override when it exists, and ignores a missing one', () => {
    const exists = fs('D:\\bin\\claude.exe', 'C:\\Users\\user\\.local\\bin\\claude.exe');
    expect(resolveBinary('claude', { platform: 'win32', env: winEnv, exists, override: 'D:\\bin\\claude.exe' })).toBe(
      'D:\\bin\\claude.exe',
    );
    expect(resolveBinary('claude', { platform: 'win32', env: winEnv, exists, override: 'E:\\nope.exe' })).toBe(
      'C:\\Users\\user\\.local\\bin\\claude.exe',
    );
  });

  it('can be limited to PATH only (tests use fake engines and must not find real ones)', () => {
    const exists = fs('C:\\Users\\user\\.local\\bin\\claude.exe', 'C:\\fake\\claude.exe');
    const env = { ...winEnv, PATH: 'C:\\empty' };
    expect(resolveBinary('claude', { platform: 'win32', env, exists, searchKnownDirs: false })).toBeNull();
    expect(
      resolveBinary('claude', { platform: 'win32', env: { ...env, PATH: 'C:\\fake' }, exists, searchKnownDirs: false }),
    ).toBe('C:\\fake\\claude.exe');
  });

  it('returns null when the binary is nowhere', () => {
    expect(resolveBinary('qwen', { platform: 'win32', env: winEnv, exists: fs() })).toBeNull();
  });

  it('lists the usual Windows install folders', () => {
    const dirs = knownDirs('win32', winEnv);
    expect(dirs).toContain('C:\\Users\\user\\AppData\\Roaming\\npm');
    expect(dirs).toContain('C:\\Users\\user\\.local\\bin');
  });
});

describe('resolveBinary on macOS/Linux', () => {
  const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };

  it('finds a binary on PATH without extensions', () => {
    expect(resolveBinary('claude', { platform: 'linux', env, exists: fs('/usr/bin/claude') })).toBe('/usr/bin/claude');
  });

  it('falls back to Homebrew and user folders', () => {
    expect(resolveBinary('codex', { platform: 'darwin', env, exists: fs('/opt/homebrew/bin/codex') })).toBe(
      '/opt/homebrew/bin/codex',
    );
    expect(resolveBinary('claude', { platform: 'linux', env, exists: fs('/home/u/.local/bin/claude') })).toBe(
      '/home/u/.local/bin/claude',
    );
  });
});
