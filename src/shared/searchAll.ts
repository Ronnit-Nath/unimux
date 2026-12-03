/**
 * E5: search everywhere (Ctrl+Shift+G). Matching for one pane's lines (the host's screen
 * model: logical lines, soft wraps joined). Each match carries its place counted from the
 * bottom (`fromEnd`), which is how the renderer finds the same match in its own xterm buffer:
 * both buffers end with the same output even when their scrollback lengths differ.
 */

export interface SearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
}

export interface LineMatch {
  /** Logical line index, from the top of the pane's buffer. */
  line: number;
  col: number;
  length: number;
  /** 0 = the last match in the pane, 1 = the one before it, ... */
  fromEnd: number;
  /** The line, or an excerpt around the match for a long one. */
  text: string;
  /** Where the match starts in `text`. */
  excerptCol: number;
}

/** Excerpt length and how much comes before the match, so the match is always near the start. */
const EXCERPT = 100;
const LEAD = 24;

function matcher(query: string, opts: SearchOptions): RegExp {
  const flags = opts.caseSensitive ? 'g' : 'gi';
  if (opts.regex) {
    try {
      return new RegExp(query, flags);
    } catch (err) {
      throw new Error(`Invalid regular expression: ${(err as Error).message}`);
    }
  }
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
}

/** Matches in `lines`, newest first; at most `max` (the newest) with the total count. */
export function searchLines(lines: string[], query: string, opts: SearchOptions = {}, max = 50): { matches: LineMatch[]; total: number } {
  if (!query) return { matches: [], total: 0 };
  const re = matcher(query, opts);
  const found: Array<{ line: number; col: number; length: number }> = [];
  lines.forEach((text, line) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      found.push({ line, col: m.index, length: m[0].length });
    }
  });
  const total = found.length;
  const matches: LineMatch[] = [];
  for (let i = total - 1; i >= 0 && matches.length < max; i--) {
    const f = found[i];
    const text = lines[f.line];
    // Never pulled back from the line's end: the row is narrower than the excerpt, and a match
    // far into it would be cut off.
    const start = text.length > EXCERPT ? Math.max(0, f.col - LEAD) : 0;
    const excerpt = text.slice(start, start + EXCERPT);
    matches.push({
      ...f,
      fromEnd: total - 1 - i,
      text: `${start > 0 ? '…' : ''}${excerpt}${start + EXCERPT < text.length ? '…' : ''}`,
      excerptCol: f.col - start + (start > 0 ? 1 : 0),
    });
  }
  return { matches, total };
}
