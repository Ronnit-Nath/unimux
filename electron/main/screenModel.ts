import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/headless';
import type { WindowsPty } from '../../src/shared/windowsPty';

/**
 * An accurate model of one terminal's screen and scrollback, kept in main with
 * @xterm/headless (A4). read-screen, replay on attach and (later) prompt detection and
 * search read from it. Writes are parsed asynchronously; the async readers wait for them.
 */
export class ScreenModel {
  private readonly term: Terminal;
  private readonly serializer = new SerializeAddon();
  /** Number of chunks written so far. */
  seq = 0;
  /** Set while restored text is parsed at its saved width: the size to return to. */
  private pendingSize: { cols: number; rows: number } | null = null;

  /** `windowsPty`: set for ConPTY output, or a resize can lose lines (see windowsPtyFor). */
  constructor(opts: { cols: number; rows: number; scrollback: number; windowsPty?: WindowsPty }) {
    this.term = new Terminal({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: opts.scrollback,
      allowProposedApi: true,
      ...(opts.windowsPty ? { windowsPty: opts.windowsPty } : {}),
    });
    this.term.loadAddon(this.serializer);
  }

  write(data: string): void {
    this.seq++;
    this.term.write(data);
  }

  /** Resolves once everything written so far has been parsed. */
  flush(): Promise<void> {
    return new Promise((resolve) => this.term.write('', resolve));
  }

  /**
   * C2: writes saved scrollback at the width it was saved at (it uses relative cursor moves and
   * wraps at that width), then returns to the current size, or to the latest resize() made
   * while it was being parsed. Reflow takes care of the width change.
   */
  writeRestored(data: string, cols: number): void {
    this.pendingSize = { cols: this.term.cols, rows: this.term.rows };
    this.term.resize(Math.max(10, Math.floor(cols)), this.term.rows);
    this.seq++;
    this.term.write(data, () => {
      const size = this.pendingSize;
      this.pendingSize = null;
      if (size) this.term.resize(size.cols, size.rows);
    });
  }

  /** In order with the output: what was written before is parsed at the old size, what follows at the new. */
  resize(cols: number, rows: number): void {
    if (this.pendingSize) this.pendingSize = { cols, rows };
    else this.term.write('', () => this.term.resize(cols, rows));
  }

  /** The size the screen has (or will have, once restored text is parsed). */
  get size(): { cols: number; rows: number } {
    return this.pendingSize ?? { cols: this.term.cols, rows: this.term.rows };
  }

  /** The width the screen is laid out at now. */
  get cols(): number {
    return this.term.cols;
  }

  /** Whether a full-screen app (vim, less, a TUI) switched to the alternate screen. */
  get alternateScreen(): boolean {
    return this.term.buffer.active.type === 'alternate';
  }

  /**
   * The last `lines` logical lines of text (soft-wrapped rows joined, trailing blanks and
   * attributes dropped), up to the cursor or the last non-empty row.
   */
  async readScreen(lines: number): Promise<string> {
    await this.flush();
    const buf = this.term.buffer.active;
    let last = buf.baseY + buf.cursorY;
    for (let y = buf.length - 1; y > last; y--) {
      if (buf.getLine(y)?.translateToString(true)) {
        last = y;
        break;
      }
    }
    const logical: string[] = [];
    for (let y = 0; y <= last; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && logical.length > 0) logical[logical.length - 1] += text;
      else logical.push(text);
    }
    while (logical.length > 1 && logical[logical.length - 1] === '') logical.pop();
    const count = Math.max(1, Math.floor(lines));
    return logical.slice(-count).join('\n');
  }

  /**
   * Serialized screen + scrollback (with colours and modes) for a renderer to replay, and
   * the number of chunks it covers: the renderer drops live chunks with seq <= this.
   */
  snapshot(): Promise<{ replay: string; seq: number; cols: number; rows: number }> {
    const seq = this.seq;
    return new Promise((resolve) => {
      // Runs right after the chunks before it are parsed, before any later chunk. The size is
      // the one the replay is laid out at.
      this.term.write('', () =>
        resolve({ replay: this.serializer.serialize(), seq, cols: this.term.cols, rows: this.term.rows }),
      );
    });
  }

  /**
   * C2: the screen and up to `lines` of scrollback as terminal output to save, without the
   * alternate screen, terminal modes or the final cursor move (so it ends at its last cell).
   */
  async savedText(lines: number): Promise<string> {
    await this.flush();
    const text = this.serializer
      .serialize({ scrollback: lines, excludeModes: true, excludeAltBuffer: true })
      // The serializer ends with the cursor move, then the cursor's colour when it differs from
      // the last cell's. Both go: the restored separator resets the colour itself.
      .replace(/(?:\x1b\[[0-9;]*[ABCDGHfm])+$/, '');
    return compactBlankLines(text);
  }

  dispose(): void {
    this.term.dispose();
  }
}

const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g;
const isBlank = (line: string) => line.replace(ESCAPES, '').trim() === '';

/**
 * C2: saved scrollback keeps at most one blank line in a row and none at the end. Every restore
 * starts the new shell on a blank screen, so without this each restart would add a screenful
 * of empty lines to the saved text. Colour changes on dropped lines are kept.
 */
export function compactBlankLines(text: string): string {
  const out: string[] = [];
  let carry = '';
  let blankRun = 0;
  for (const line of text.split('\r\n')) {
    if (isBlank(line)) {
      blankRun++;
      if (blankRun > 1) {
        carry += (line.match(/\x1b\[[0-9;]*m/g) ?? []).join('');
        continue;
      }
    } else {
      blankRun = 0;
    }
    out.push(carry + line);
    carry = '';
  }
  while (out.length > 1 && isBlank(out[out.length - 1])) carry = (out.pop()!.match(/\x1b\[[0-9;]*m/g) ?? []).join('') + carry;
  return out.join('\r\n') + carry;
}
