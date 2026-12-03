import type { Workspace } from './types';

/**
 * E13: file explorer helpers shared by the host (which reads folders and runs git) and the
 * renderer (tree rows, drag and drop). No Node imports: bundled into the renderer.
 * Relative paths (`rel`) always use '/', relative to the explorer's folder ('' = the folder).
 */

export type GitFileStatus = 'conflict' | 'modified' | 'deleted' | 'renamed' | 'added' | 'untracked';

export interface FileEntry {
  name: string;
  rel: string;
  kind: 'dir' | 'file';
  git?: GitFileStatus;
  /** gitignored (shown dimmed). */
  ignored?: boolean;
}

/** Strongest first: a folder shows the strongest status of anything inside it. */
const STATUS_RANK: Record<GitFileStatus, number> = { conflict: 6, modified: 5, deleted: 4, renamed: 3, added: 2, untracked: 1 };

export interface GitStatusMap {
  files: Map<string, GitFileStatus>;
  /** Untracked folders ("notes/"): everything inside is untracked. */
  untrackedDirs: string[];
  /** Ignored paths; a trailing '/' marks a folder (everything inside is ignored). */
  ignored: string[];
}

function statusFromXY(x: string, y: string): GitFileStatus {
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflict';
  if (x === 'R' || x === 'C') return 'renamed';
  if (x === 'A') return y === 'D' ? 'deleted' : 'added';
  if (x === 'D' || y === 'D') return 'deleted';
  return 'modified';
}

/**
 * `git status --porcelain=v1 -z --ignored=matching -unormal` output. Paths are relative to the
 * repo's top folder; `prefix` (git rev-parse --show-prefix, e.g. "pkg/") makes them relative to
 * the explorer's folder inside it, dropping everything outside.
 */
export function parseGitStatusZ(out: string, prefix = ''): GitStatusMap {
  const map: GitStatusMap = { files: new Map(), untrackedDirs: [], ignored: [] };
  const records = out.split('\0');
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    const full = rec.slice(3);
    // A rename or copy is followed by its old name.
    if (x === 'R' || x === 'C') i++;
    if (prefix && !full.startsWith(prefix)) continue;
    const p = full.slice(prefix.length);
    if (!p) continue;
    if (x === '?' && y === '?') {
      if (p.endsWith('/')) map.untrackedDirs.push(p.slice(0, -1));
      else map.files.set(p, 'untracked');
    } else if (x === '!' && y === '!') {
      map.ignored.push(p);
    } else {
      map.files.set(p, statusFromXY(x, y));
    }
  }
  return map;
}

const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);

/** An entry's colour and dimming. Folders take the strongest status of anything inside them. */
export function entryGitStatus(map: GitStatusMap, rel: string, isDir: boolean): { status?: GitFileStatus; ignored?: boolean } {
  for (const ig of map.ignored) {
    if (ig.endsWith('/') ? under(rel, ig.slice(0, -1)) : rel === ig) return { ignored: true };
  }
  if (map.untrackedDirs.some((d) => under(rel, d))) return { status: 'untracked' };
  if (!isDir) {
    const s = map.files.get(rel);
    return s ? { status: s } : {};
  }
  let best: GitFileStatus | undefined;
  for (const [p, s] of map.files) {
    if (p.startsWith(`${rel}/`) && (!best || STATUS_RANK[s] > STATUS_RANK[best])) best = s;
  }
  if (!best && map.untrackedDirs.some((d) => d.startsWith(`${rel}/`))) best = 'untracked';
  return best ? { status: best } : {};
}

/** Folders first, then by name ignoring case (numbers in natural order). */
export function sortEntries<T extends Pick<FileEntry, 'name' | 'kind'>>(entries: T[]): T[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.kind === 'dir') - Number(a.kind === 'dir') ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
}

export type FileIconKind = 'code' | 'json' | 'text' | 'image' | 'config' | 'file';

const ICONS: Array<[RegExp, FileIconKind]> = [
  [/\.(m?[jt]sx?|cjs|py|rb|go|rs|java|kt|cs|cpp|cc|c|h|hpp|php|swift|sh|ps1|bash|lua|vue|svelte|css|scss|html?)$/i, 'code'],
  [/\.(json|jsonc|ya?ml|toml|xml)$/i, 'json'],
  [/\.(md|markdown|txt|rst|log|csv)$/i, 'text'],
  [/\.(png|jpe?g|gif|svg|webp|ico|bmp)$/i, 'image'],
  [/^\.|\.(lock|ini|cfg|conf|env)$/i, 'config'],
];

export function fileIconKind(name: string): FileIconKind {
  return ICONS.find(([re]) => re.test(name))?.[1] ?? 'file';
}

/**
 * A path as one argument for the pane's shell: PowerShell and Bash single quotes (PowerShell
 * doubles a quote inside, Bash closes and escapes it), double quotes for cmd and unknown shells.
 * Windows file names can't contain a double quote.
 */
export function quotePathForShell(p: string, shellName: string | undefined): string {
  const shell = (shellName ?? '').toLowerCase();
  if (shell === 'powershell' || shell === 'pwsh') return `'${p.replace(/'/g, "''")}'`;
  if (shell === 'bash' || shell === 'sh' || shell === 'zsh' || shell === 'wsl') return `'${p.replace(/'/g, "'\\''")}'`;
  return `"${p}"`;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Why `name` can't be a new or renamed file/folder name, or null when it can. */
export function fileNameError(name: string): string | null {
  if (!name.trim()) return 'Enter a name';
  if (/[\\/]/.test(name)) return "A name can't contain \\ or /";
  if (/[<>:"|?*\x00-\x1f]/.test(name)) return 'A name can\'t contain < > : " | ? or *';
  if (name === '.' || name === '..') return 'Not a valid name';
  if (/[. ]$/.test(name)) return "A name can't end with a dot or a space";
  if (RESERVED.test(name)) return `"${name}" is reserved on Windows`;
  if (name.length > 255) return 'Name is too long';
  return null;
}

function normalize(p: string): string[] {
  const parts: string[] = [];
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part.toLowerCase());
  }
  return parts;
}

/** `p` is `folder` or below it (case and slashes ignored; '..' resolved first). */
export function isInsideFolder(folder: string, p: string): boolean {
  const a = normalize(folder);
  const b = normalize(p);
  return b.length >= a.length && a.every((part, i) => part === b[i]);
}

/** 'src' + 'a.ts' -> 'src/a.ts'; '' + 'a.ts' -> 'a.ts'. */
export function joinRel(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** The parent folder of a relative path ('src/a.ts' -> 'src', 'a.ts' -> ''). */
export function parentRel(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i === -1 ? '' : rel.slice(0, i);
}

/** An absolute path for `rel` with the folder's own separator. */
export function absPath(root: string, rel: string): string {
  if (!rel) return root;
  const sep = root.includes('\\') || /^[A-Za-z]:/.test(root) ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`;
}

/** The folder the explorer shows for a workspace: its worktree, the folder it was created in, else its cwd. */
export function explorerRoot(ws: Pick<Workspace, 'cwd' | 'folder' | 'worktree'>): string {
  return ws.worktree?.path ?? ws.folder ?? ws.cwd;
}

/** Every folder the explorer may read or change: each workspace's worktree, folder and cwd. */
export function explorerRoots(workspaces: ReadonlyArray<Pick<Workspace, 'cwd' | 'folder' | 'worktree'>>): string[] {
  const out: string[] = [];
  for (const w of workspaces) for (const p of [w.worktree?.path, w.folder, w.cwd]) if (p && !out.includes(p)) out.push(p);
  return out;
}
