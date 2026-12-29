import { sanitizeText, sanitizeJsonLine, sanitizeStderr } from './sanitize-fixtures.mjs';

const home = 'C:\\Users\\jdoe';
const cwd = 'C:\\Users\\jdoe\\tmp\\fx\\claude';

describe('fixture sanitizer', () => {
  it('replaces the recording directory and home in plain, JSON-escaped, forward-slash and slug forms', () => {
    const text = [
      cwd,
      JSON.stringify({ cwd }),
      'C:/Users/jdoe/tmp/fx/claude/calc.py',
      'C:\\Users\\jdoe\\.claude\\projects\\C--Users-jdoe-tmp-fx-claude\\x.jsonl',
      'C:\\Users\\jdoe\\AppData',
    ].join('\n');
    const out = sanitizeText(text, { home, cwd });
    expect(out).not.toMatch(/jdoe/);
    expect(out).toContain('C:\\work\\demo');
    expect(out).toContain(JSON.stringify({ cwd: 'C:\\work\\demo' }));
    expect(out).toContain('C:/work/demo/calc.py');
    expect(out).toContain('C:\\Users\\user\\AppData');
  });

  it('empties personal lists in init events and drops MCP tools', () => {
    const line = JSON.stringify({
      type: 'system',
      subtype: 'init',
      tools: ['Read', 'mcp__todo__add'],
      skills: ['mine:skill'],
      plugins: [{ name: 'p' }],
      mcp_servers: [{ name: 'todo' }],
      session_id: 's1',
    });
    const out = JSON.parse(sanitizeJsonLine(line));
    expect(out.tools).toEqual(['Read']);
    expect(out.skills).toEqual([]);
    expect(out.plugins).toEqual([]);
    expect(out.mcp_servers).toEqual([]);
    expect(out.session_id).toBe('s1');
  });

  it('keeps other lines byte-identical', () => {
    const line = '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}';
    expect(sanitizeJsonLine(line)).toBe(line);
  });

  it('neutralizes stderr lines about the user MCP servers', () => {
    expect(sanitizeStderr('ok\nMCP server "todoist" needs auth\nbye')).toBe(
      'ok\n[sanitized: MCP server notice]\nbye',
    );
  });
});
