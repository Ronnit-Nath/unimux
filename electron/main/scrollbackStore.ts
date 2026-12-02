import fs from 'node:fs';
import path from 'node:path';

const ID_PATTERN = /^[\w-]{1,128}$/;
/** A terminal's saved scrollback is never larger than this (it's capped in lines first). */
export const MAX_SCROLLBACK_BYTES = 4 * 1024 * 1024;
/** First line of a saved file: the width the text was laid out at (it wraps and moves the cursor at that width). */
const HEADER = /^unimux-scrollback cols=(\d{1,4})\n/;
/** Files saved before the header existed came from 80-column PTYs at best: a guess. */
const DEFAULT_COLS = 80;

export interface SavedScrollback {
  /** Serialized terminal output (ScreenModel.savedText). */
  text: string;
  /** The terminal's width when it was saved. */
  cols: number;
}

/**
 * C2: each terminal's scrollback, saved as serialized terminal output in
 * `<user data>/scrollback/<surfaceId>.txt` (the per-user AppData folder), so a host that starts
 * after a reboot or crash can show it again. Turned off by the `restoreScrollback` setting.
 */
export class ScrollbackStore {
  constructor(private readonly dir: string) {}

  private file(surfaceId: string): string {
    if (!ID_PATTERN.test(surfaceId)) throw new Error(`Invalid surface id: ${surfaceId}`);
    return path.join(this.dir, `${surfaceId}.txt`);
  }

  save(surfaceId: string, saved: SavedScrollback): void {
    const file = this.file(surfaceId);
    const cols = Math.max(10, Math.min(9999, Math.floor(saved.cols) || DEFAULT_COLS));
    const text = `unimux-scrollback cols=${cols}\n${saved.text}`;
    if (Buffer.byteLength(text) > MAX_SCROLLBACK_BYTES) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  load(surfaceId: string): SavedScrollback | null {
    if (!ID_PATTERN.test(surfaceId)) return null;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file(surfaceId), 'utf8');
    } catch {
      return null;
    }
    const header = HEADER.exec(raw);
    if (!header) return { text: raw, cols: DEFAULT_COLS };
    return { text: raw.slice(header[0].length), cols: Math.max(10, Number(header[1])) };
  }

  /** Deletes the scrollback of every surface not in `keep` (closed panes). */
  retain(keep: Set<string>): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const id = name.replace(/\.txt(\.tmp)?$/, '');
      if (keep.has(id) && name.endsWith('.txt')) continue;
      try {
        fs.unlinkSync(path.join(this.dir, name));
      } catch {
        // already gone
      }
    }
  }

  clear(): void {
    this.retain(new Set());
  }
}
