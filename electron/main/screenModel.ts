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

  resize(cols: number, rows: number): void {
    this.term.resize(cols, rows);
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
  snapshot(): Promise<{ replay: string; seq: number }> {
    const seq = this.seq;
    return new Promise((resolve) => {
      // Runs right after the chunks before it are parsed, before any later chunk.
      this.term.write('', () => resolve({ replay: this.serializer.serialize(), seq }));
    });
  }

  dispose(): void {
    this.term.dispose();
  }
}
