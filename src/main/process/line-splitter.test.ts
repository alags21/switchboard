import { LineSplitter } from './line-splitter';

const enc = (s: string) => Buffer.from(s, 'utf8');

describe('LineSplitter', () => {
  it('emits complete lines and keeps a partial line until it is finished', () => {
    const s = new LineSplitter();
    expect(s.push(enc('{"a":1}\n{"b"'))).toEqual(['{"a":1}']);
    expect(s.push(enc(':2}\n'))).toEqual(['{"b":2}']);
    expect(s.end()).toEqual([]);
  });

  it('strips CR from CRLF line endings', () => {
    const s = new LineSplitter();
    expect(s.push(enc('one\r\ntwo\r\n'))).toEqual(['one', 'two']);
  });

  it('decodes a multi-byte character split across chunks', () => {
    const bytes = enc('é→✓\n');
    const s = new LineSplitter();
    const out = [...s.push(bytes.subarray(0, 1)), ...s.push(bytes.subarray(1, 4)), ...s.push(bytes.subarray(4))];
    expect(out).toEqual(['é→✓']);
  });

  it('returns the last unterminated line at the end', () => {
    const s = new LineSplitter();
    expect(s.push(enc('a\nb'))).toEqual(['a']);
    expect(s.end()).toEqual(['b']);
  });

  it('skips empty lines', () => {
    const s = new LineSplitter();
    expect(s.push(enc('\n\na\n\n'))).toEqual(['a']);
  });

  it('accepts strings as well as buffers', () => {
    const s = new LineSplitter();
    expect(s.push('x\ny\n')).toEqual(['x', 'y']);
  });

  it('caps a runaway line without a newline instead of growing forever', () => {
    const s = new LineSplitter({ maxLineBytes: 1024 });
    const out = s.push(enc('z'.repeat(5000)));
    expect(out).toHaveLength(1);
    expect(out[0]!.length).toBeLessThanOrEqual(1024 + 100);
    expect(out[0]).toContain('[line truncated]');
  });
});
