import { findProblems } from './check-hygiene.mjs';

describe('repo hygiene check', () => {
  it('flags a real user home path on Windows and macOS', () => {
    expect(findProblems('a.ts', 'const p = "C:\\\\Users\\\\jdoe\\\\code";')).toHaveLength(1);
    expect(findProblems('a.ts', 'cd /Users/jdoe/code')).toHaveLength(1);
    expect(findProblems('a.ts', 'C:\\Users\\jdoe\\AppData')).toHaveLength(1);
  });

  it('flags a home path in slug form (Claude project folders)', () => {
    expect(findProblems('a.jsonl', 'projects\\\\C--Users-jdoe-AppData-Local-x')).toHaveLength(1);
    expect(findProblems('a.jsonl', 'projects\\\\C--Users-user-work')).toEqual([]);
  });

  it('allows the placeholder home used in fixtures and docs', () => {
    expect(findProblems('a.ts', 'C:\\Users\\user\\code and C:\\\\Users\\\\user and /Users/user/x')).toEqual([]);
    expect(findProblems('a.md', '%USERPROFILE%\\.local\\bin')).toEqual([]);
  });

  it('flags token-shaped secrets', () => {
    expect(findProblems('a.ts', 'token = "ghp_' + 'a'.repeat(36) + '"')).toHaveLength(1);
    expect(findProblems('a.ts', 'key: sk-ant-' + 'b'.repeat(40))).toHaveLength(1);
  });

  it('does not flag ordinary text', () => {
    expect(findProblems('a.ts', 'const skills = ["sk-"]; // sk- prefix check')).toEqual([]);
  });
});
