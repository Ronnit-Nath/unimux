import fs from 'node:fs';
import path from 'node:path';

const ID_PATTERN = /^[\w-]{1,128}$/;
/** A terminal's saved scrollback is never larger than this (it's capped in lines first). */
export const MAX_SCROLLBACK_BYTES = 4 * 1024 * 1024;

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

  save(surfaceId: string, text: string): void {
    const file = this.file(surfaceId);
    if (Buffer.byteLength(text) > MAX_SCROLLBACK_BYTES) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  load(surfaceId: string): string | null {
    if (!ID_PATTERN.test(surfaceId)) return null;
    try {
      return fs.readFileSync(this.file(surfaceId), 'utf8');
    } catch {
      return null;
    }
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
