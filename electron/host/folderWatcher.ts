import fs from 'node:fs';
import path from 'node:path';

/**
 * E13: live updates for the file explorer. One recursive fs.watch per folder the explorer
 * shows (ReadDirectoryChangesW on Windows, cheap even for big repos). Changes are collected for
 * `debounceMs` and reported once: the folders whose contents changed ('' = the root), and
 * whether git's own files changed (statuses may differ even when no file in the tree did).
 */
export class FolderWatcher {
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly pending = new Map<string, { dirs: Set<string>; git: boolean; timer: NodeJS.Timeout }>();

  constructor(
    private readonly onChange: (root: string, dirs: string[], git: boolean) => void,
    private readonly debounceMs = 300,
  ) {}

  /** Watch exactly these folders (others stop). */
  watch(roots: string[]): void {
    const wanted = new Set(roots.map((r) => path.resolve(r)));
    for (const [root, w] of this.watchers) {
      if (!wanted.has(root)) {
        w.close();
        this.watchers.delete(root);
        const p = this.pending.get(root);
        if (p) clearTimeout(p.timer);
        this.pending.delete(root);
      }
    }
    for (const root of wanted) {
      if (this.watchers.has(root)) continue;
      try {
        const w = fs.watch(root, { recursive: true }, (_event, filename) => this.record(root, filename ? String(filename) : ''));
        w.on('error', () => {
          w.close();
          this.watchers.delete(root);
        });
        this.watchers.set(root, w);
      } catch {
        // The folder is gone or can't be watched: the explorer still has Refresh.
      }
    }
  }

  private record(root: string, filename: string): void {
    const rel = filename.replace(/\\/g, '/');
    let p = this.pending.get(root);
    if (!p) {
      p = {
        dirs: new Set(),
        git: false,
        timer: setTimeout(() => {
          const done = this.pending.get(root);
          this.pending.delete(root);
          if (done) this.onChange(root, [...done.dirs], done.git);
        }, this.debounceMs),
      };
      this.pending.set(root, p);
    }
    if (rel === '.git' || rel.startsWith('.git/')) {
      p.git = true;
      return;
    }
    const i = rel.lastIndexOf('/');
    if (p.dirs.size < 500) p.dirs.add(i === -1 ? '' : rel.slice(0, i));
  }

  dispose(): void {
    this.watch([]);
  }
}
