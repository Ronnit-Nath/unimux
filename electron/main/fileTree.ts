import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  entryGitStatus,
  fileNameError,
  joinRel,
  parentRel,
  parseGitStatusZ,
  sortEntries,
  type FileEntry,
  type GitStatusMap,
} from '../../src/shared/fileTree';

/**
 * E13: the file explorer's folder reads and edits. Runs in the host. A folder is listed only
 * when it's expanded (so node_modules' contents load only when asked for), and only inside a
 * folder an open workspace is in (`roots`). Git status is read once per folder and cached until
 * the watcher reports a change (`invalidate`) or 3 s pass.
 */

const MAX_ENTRIES = 5000;
const GIT_CACHE_MS = 3000;

interface GitCache {
  at: number;
  map: Promise<GitStatusMap | null>;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 15000 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
}

const sameRoot = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export class FileTreeService {
  private readonly roots: () => string[];
  private readonly gitCache = new Map<string, GitCache>();

  constructor(opts: { roots: () => string[] }) {
    this.roots = opts.roots;
  }

  /** The absolute path of `rel` in `root`; throws for a root that isn't open or a path that leaves it. */
  resolve(root: string, rel: string): string {
    if (typeof root !== 'string' || !path.isAbsolute(root) || !this.roots().some((r) => sameRoot(r, root))) {
      throw new Error(`Not an open workspace folder: ${root}`);
    }
    const base = path.resolve(root);
    const abs = path.resolve(base, rel || '.');
    const back = path.relative(base, abs);
    if (back.startsWith('..') || path.isAbsolute(back)) throw new Error(`Outside the workspace folder: ${rel}`);
    return abs;
  }

  invalidate(root?: string): void {
    if (root === undefined) this.gitCache.clear();
    else for (const key of [...this.gitCache.keys()]) if (sameRoot(key, root)) this.gitCache.delete(key);
  }

  private gitStatus(root: string): Promise<GitStatusMap | null> {
    const key = path.resolve(root).toLowerCase();
    const cached = this.gitCache.get(key);
    if (cached && Date.now() - cached.at < GIT_CACHE_MS) return cached.map;
    const map = (async () => {
      try {
        const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
        const out = await git(root, ['-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-z', '--ignored=matching', '-unormal']);
        return parseGitStatusZ(out, prefix);
      } catch {
        return null; // not a repo, or git isn't installed
      }
    })();
    this.gitCache.set(key, { at: Date.now(), map });
    return map;
  }

  async list(root: string, rel: string): Promise<{ entries: FileEntry[]; truncated?: boolean }> {
    const dir = this.resolve(root, rel);
    const relDir = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const [dirents, map] = await Promise.all([fs.promises.readdir(dir, { withFileTypes: true }), this.gitStatus(root)]);
    const entries: FileEntry[] = [];
    for (const d of dirents) {
      if (d.name === '.git') continue;
      let kind: 'dir' | 'file' = d.isDirectory() ? 'dir' : 'file';
      if (d.isSymbolicLink()) {
        try {
          kind = fs.statSync(path.join(dir, d.name)).isDirectory() ? 'dir' : 'file';
        } catch {
          kind = 'file';
        }
      }
      const entryRel = joinRel(relDir, d.name);
      const entry: FileEntry = { name: d.name, rel: entryRel, kind };
      if (map) {
        const g = entryGitStatus(map, entryRel, kind === 'dir');
        if (g.status) entry.git = g.status;
        if (g.ignored) entry.ignored = true;
      }
      entries.push(entry);
    }
    const sorted = sortEntries(entries);
    return sorted.length > MAX_ENTRIES ? { entries: sorted.slice(0, MAX_ENTRIES), truncated: true } : { entries: sorted };
  }

  /** A new empty file or folder in `relDir`; returns its relative path. */
  async create(root: string, relDir: string, name: string, kind: 'file' | 'dir'): Promise<string> {
    const err = fileNameError(name);
    if (err) throw new Error(err);
    const target = this.resolve(root, joinRel(relDir, name));
    if (fs.existsSync(target)) throw new Error(`${name} already exists`);
    if (kind === 'dir') await fs.promises.mkdir(target);
    else await fs.promises.writeFile(target, '', { flag: 'wx' });
    this.invalidate(root);
    return joinRel(relDir, name);
  }

  /** Renames in place (same folder); returns the new relative path. */
  async rename(root: string, rel: string, newName: string): Promise<string> {
    const err = fileNameError(newName);
    if (err) throw new Error(err);
    if (!rel) throw new Error("The workspace folder itself can't be renamed here");
    const from = this.resolve(root, rel);
    const newRel = joinRel(parentRel(rel), newName);
    const to = this.resolve(root, newRel);
    // A change of case only ("readme" -> "README") is the same file on Windows.
    if (fs.existsSync(to) && from.toLowerCase() !== to.toLowerCase()) throw new Error(`${newName} already exists`);
    await fs.promises.rename(from, to);
    this.invalidate(root);
    return newRel;
  }
}
