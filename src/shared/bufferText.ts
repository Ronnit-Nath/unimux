/**
 * An xterm buffer as logical lines (soft-wrapped rows joined), built the same way by the host's
 * screen model (@xterm/headless) and the renderer's xterm. E5's jump depends on both sides
 * producing identical text. A row that wraps onto the next keeps its trailing blanks (they are
 * part of the line; ConPTY often leaves them as untouched cells), and only a logical line's last
 * row is trimmed: the way xterm's own search reads wrapped lines.
 */

export interface BufferLineLike {
  isWrapped: boolean;
  translateToString(trimRight?: boolean): string;
}

export interface BufferLike {
  length: number;
  getLine(y: number): BufferLineLike | undefined;
}

export interface LogicalLine {
  text: string;
  /** The buffer rows the line spans, and where each starts in `text`. */
  rows: Array<{ y: number; start: number }>;
}

/** The last row worth reading: the cursor's row, or a later one that has text. */
export function lastContentRow(buf: BufferLike, cursorRow: number): number {
  for (let y = buf.length - 1; y > cursorRow; y--) {
    if (buf.getLine(y)?.translateToString(true)) return y;
  }
  return cursorRow;
}

/** Rows 0..last as logical lines (trailing empty lines kept: callers decide). */
export function logicalLines(buf: BufferLike, last: number): LogicalLine[] {
  const out: LogicalLine[] = [];
  for (let y = 0; y <= last; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    const continues = buf.getLine(y + 1)?.isWrapped === true && y + 1 <= last;
    const text = line.translateToString(!continues);
    const prev = out[out.length - 1];
    if (line.isWrapped && prev) {
      prev.rows.push({ y, start: prev.text.length });
      prev.text += text;
    } else {
      out.push({ text, rows: [{ y, start: 0 }] });
    }
  }
  return out;
}

/** Drops empty lines at the end (a prompt line may be blank below the output). */
export function trimTrailingEmpty<T extends { text: string }>(lines: T[]): T[] {
  let end = lines.length;
  while (end > 1 && lines[end - 1].text === '') end--;
  return lines.slice(0, end);
}
