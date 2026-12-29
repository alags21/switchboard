import { StringDecoder } from 'node:string_decoder';

export interface LineSplitterOptions {
  /** A line longer than this (without a newline) is emitted truncated, so a broken process can't exhaust memory. */
  maxLineBytes?: number;
}

/** Turns a stream of chunks into complete lines: handles partial lines, CRLF and UTF-8 split across chunks. */
export class LineSplitter {
  private decoder = new StringDecoder('utf8');
  private pending = '';
  private readonly max: number;

  constructor(opts: LineSplitterOptions = {}) {
    this.max = opts.maxLineBytes ?? 16 * 1024 * 1024;
  }

  push(chunk: Buffer | string): string[] {
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const parts = this.pending.split('\n');
    this.pending = parts.pop() ?? '';
    const lines = parts.map(stripCr).filter((l) => l.length > 0);
    if (this.pending.length > this.max) {
      lines.push(`${this.pending.slice(0, this.max)} [line truncated]`);
      this.pending = '';
    }
    return lines;
  }

  end(): string[] {
    const rest = stripCr(this.pending + this.decoder.end());
    this.pending = '';
    return rest.length > 0 ? [rest] : [];
  }
}

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}
