/**
 * E5: search everywhere (Ctrl+Shift+G). Matching for one pane's lines (the host's screen
 * model: logical lines, soft wraps joined; see bufferText.ts). Each match says where its line is
 * counted from the bottom and what it matched: the renderer finds that line in its own xterm
 * buffer (which ends with the same output even when its scrollback is longer or shorter),
 * checks the text and selects it. Nothing is re-searched there, so xterm's own regex rules
 * can't pick a different match.
 */

export interface SearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
}

/** [line, col, length] for every match, top to bottom. */
export type FoundMatch = [number, number, number];

export interface LineMatch {
  /** Logical line index, from the top of the pane's buffer. */
  line: number;
  /** The same line counted from the bottom (0 = the last line). */
  lineFromEnd: number;
  col: number;
  length: number;
  /** 0 = the last match in the pane, 1 = the one before it, ... */
  fromEnd: number;
  /** Exactly what matched, and the whole line it's on (to find and check it in the renderer). */
  matchText: string;
  lineText: string;
  /** The line, or an excerpt around the match for a long one. */
  text: string;
  /** Where the match starts in `text`. */
  excerptCol: number;
}

/** Excerpt length and how much comes before the match, so the match is always near the start. */
const EXCERPT = 100;
const LEAD = 24;
/** Lines longer than this are cut for the result (the line itself is kept for checking). */
const MAX_LINE_TEXT = 2000;

/** The pattern a query searches with (flags 'g', plus 'i' unless case matters). Throws for an invalid regex. */
export function compileSearch(query: string, opts: SearchOptions): RegExp {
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

/**
 * Every non-overlapping match, top to bottom. Kept free of imports and closures: the host runs
 * its source text in a worker thread for regex searches (see searchPanes.ts).
 */
export function findMatches(lines: string[], source: string, flags: string): FoundMatch[] {
  const re = new RegExp(source, flags);
  const found: FoundMatch[] = [];
  for (let line = 0; line < lines.length; line++) {
    const text = lines[line];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      found.push([line, m.index, m[0].length]);
    }
  }
  return found;
}

/** The newest `max` of `found` as results (newest first), with the total count. */
export function matchesFrom(lines: string[], found: FoundMatch[], max: number): { matches: LineMatch[]; total: number } {
  const total = found.length;
  const matches: LineMatch[] = [];
  for (let i = total - 1; i >= 0 && matches.length < max; i--) {
    const [line, col, length] = found[i];
    const lineText = lines[line];
    // Never pulled back from the line's end: the row is narrower than the excerpt, and a match
    // far into it would be cut off.
    const start = lineText.length > EXCERPT ? Math.max(0, col - LEAD) : 0;
    const excerpt = lineText.slice(start, start + EXCERPT);
    matches.push({
      line,
      lineFromEnd: lines.length - 1 - line,
      col,
      length,
      fromEnd: total - 1 - i,
      matchText: lineText.slice(col, col + length),
      lineText: lineText.length > MAX_LINE_TEXT ? lineText.slice(0, MAX_LINE_TEXT) : lineText,
      text: `${start > 0 ? '…' : ''}${excerpt}${start + EXCERPT < lineText.length ? '…' : ''}`,
      excerptCol: col - start + (start > 0 ? 1 : 0),
    });
  }
  return { matches, total };
}

/** Matches in `lines`, newest first; at most `max` (the newest) with the total count. */
export function searchLines(lines: string[], query: string, opts: SearchOptions = {}, max = 50): { matches: LineMatch[]; total: number } {
  if (!query) return { matches: [], total: 0 };
  const re = compileSearch(query, opts);
  return matchesFrom(lines, findMatches(lines, re.source, re.flags), max);
}
