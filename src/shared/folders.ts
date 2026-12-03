import { collectPanes } from './splitTree';
import type { MuxStateSnapshot, TerminalSurface, Workspace } from './types';
import { repoKey } from './worktrees';

/**
 * E14: open and close folders (like VS Code). Pure helpers for the host (which keeps the
 * recent list) and the renderer (File menu, palette).
 */

export interface RecentFolder {
  path: string;
  /** Pinned folders stay at the top and are never dropped from the list. */
  pinned?: boolean;
  openedAt: number;
}

export const MAX_RECENT_FOLDERS = 15;

/** Same folder, ignoring slash direction, a trailing slash and case (Windows paths). */
export function sameFolder(a: string, b: string): boolean {
  return repoKey(a) === repoKey(b);
}

/** `folder` opened now: first in the list (kept pinned if it was), at most 15 unpinned ones. */
export function addRecentFolder(list: readonly RecentFolder[], folder: string, now: number): RecentFolder[] {
  const old = list.find((f) => sameFolder(f.path, folder));
  const next: RecentFolder[] = [
    { path: folder, openedAt: now, ...(old?.pinned ? { pinned: true } : {}) },
    ...list.filter((f) => !sameFolder(f.path, folder)),
  ];
  let unpinned = 0;
  return next.filter((f) => f.pinned || ++unpinned <= MAX_RECENT_FOLDERS);
}

export function removeRecentFolder(list: readonly RecentFolder[], folder: string): RecentFolder[] {
  return list.filter((f) => !sameFolder(f.path, folder));
}

export function setRecentFolderPinned(list: readonly RecentFolder[], folder: string, pinned: boolean): RecentFolder[] {
  return list.map((f) => {
    if (!sameFolder(f.path, folder)) return f;
    const { pinned: _old, ...rest } = f;
    return pinned ? { ...rest, pinned: true } : rest;
  });
}

/** Pinned first, then the most recently opened. */
export function sortedRecentFolders(list: readonly RecentFolder[]): RecentFolder[] {
  return [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.openedAt - a.openedAt);
}

/** Recent folders from an untrusted file: well-formed entries only, at most 50. */
export function sanitizeRecentFolders(value: unknown): RecentFolder[] {
  if (!Array.isArray(value)) return [];
  const out: RecentFolder[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    if (typeof r.path !== 'string' || !r.path || r.path.length > 4096) continue;
    if (out.some((f) => sameFolder(f.path, r.path as string))) continue;
    out.push({ path: r.path, openedAt: Number(r.openedAt) || 0, ...(r.pinned === true ? { pinned: true } : {}) });
    if (out.length >= 50) break;
  }
  return out;
}

/** The open workspace whose folder is `folder` (its own folder, or its worktree's). */
export function findWorkspaceForFolder(workspaces: readonly Workspace[], folder: string): Workspace | undefined {
  return workspaces.find(
    (w) =>
      sameFolder(w.cwd, folder) ||
      (w.folder !== undefined && sameFolder(w.folder, folder)) ||
      (w.worktree && sameFolder(w.worktree.path, folder)),
  );
}

/** What closing a workspace would stop: live agents, and commands running in its shells. */
export function closeFolderWork(
  snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>,
  workspaceId: string,
): { agents: number; commands: number } {
  const ws = snapshot.workspaces.find((w) => w.id === workspaceId);
  let agents = 0;
  let commands = 0;
  if (!ws) return { agents, commands };
  for (const pane of collectPanes(ws.root)) {
    for (const sid of pane.surfaceIds) {
      const t = snapshot.surfaces[sid];
      if (t?.type !== 'terminal' || (t as TerminalSurface).lastExitCode !== undefined) continue;
      if (t.agent && !t.agent.exit) agents++;
      else if (t.shell?.phase === 'running') commands++;
    }
  }
  return { agents, commands };
}

/** `--open-folder <path>` / `--open-folder=<path>` from a launch (Explorer's "Open in Unimux"). */
export function openFolderArg(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--open-folder=')) return cleanFolderArg(a.slice('--open-folder='.length));
    if (a === '--open-folder') {
      const next = argv[i + 1];
      return next && !next.startsWith('--') ? cleanFolderArg(next) : undefined;
    }
  }
  return undefined;
}

/**
 * Explorer's "%V" of a drive root is `"C:\"`, and Windows reads its `\"` as an escaped quote,
 * so the argument arrives as `C:"`. A stray trailing quote is dropped; a bare drive gets its `\`.
 */
function cleanFolderArg(raw: string): string | undefined {
  let s = raw.replace(/"+$/, '');
  if (/^[A-Za-z]:$/.test(s)) s += '\\';
  return s || undefined;
}
