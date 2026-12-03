import type { MuxStateSnapshot, Workspace, WorkspaceMetadata, WorktreeAgent } from './types';

/**
 * D1: New Agent + Worktree. Pure helpers shared by the host (which runs git) and the renderer
 * (dialog previews, sidebar groups). No Node imports: this file is bundled into the renderer.
 */

export const WORKTREE_AGENTS: ReadonlyArray<{ id: WorktreeAgent; label: string; command?: string }> = [
  { id: 'claude', label: 'Claude Code', command: 'claude' },
  { id: 'codex', label: 'Codex', command: 'codex' },
  { id: 'shell', label: 'Shell' },
];

export function isWorktreeAgent(value: unknown): value is WorktreeAgent {
  return WORKTREE_AGENTS.some((a) => a.id === value);
}

/** What's typed into the new workspace's shell, or undefined for a plain shell. */
export function agentCommand(agent: WorktreeAgent): string | undefined {
  return WORKTREE_AGENTS.find((a) => a.id === agent)?.command;
}

/** Folder names Windows reserves, with or without an extension. */
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Why `name` can't be a branch for a new worktree, or null when it can. Follows
 * `git check-ref-format --branch`, plus what a Windows folder name can't be.
 */
export function branchNameError(name: string): string | null {
  if (name.trim() === '') return 'Enter a branch name';
  if (name.length > 200) return 'Branch name is too long (200 characters at most)';
  if (/[\s\x00-\x1f\x7f]/.test(name)) return "Branch names can't contain spaces";
  if (/[~^:?*[\\]/.test(name)) return "Branch names can't contain ~ ^ : ? * [ or \\";
  if (name.startsWith('-')) return "Branch names can't start with -";
  if (name === '@' || name.includes('@{')) return "Branch names can't be @ or contain @{";
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return 'Slashes must separate names';
  if (name.includes('..')) return "Branch names can't contain ..";
  if (name.endsWith('.')) return "Branch names can't end with .";
  const parts = name.split('/');
  if (parts.some((p) => p.startsWith('.'))) return "No part of a branch name can start with .";
  if (parts.some((p) => p.endsWith('.lock'))) return "No part of a branch name can end with .lock";
  if (parts.some((p) => RESERVED_WINDOWS_NAMES.test(p))) return `"${parts.find((p) => RESERVED_WINDOWS_NAMES.test(p))}" is reserved on Windows`;
  return null;
}

/** The worktree's folder name: the branch with slashes turned into dashes ("feat/x" -> "feat-x"). */
export function worktreeFolderName(branch: string): string {
  return branch.replace(/\//g, '-');
}

function splitPath(p: string): { sep: string; parts: string[]; prefix: string } {
  const sep = p.includes('\\') || /^[A-Za-z]:/.test(p) ? '\\' : '/';
  const trimmed = p.replace(/[\\/]+$/, '');
  const prefix = p.startsWith('/') ? '/' : '';
  return { sep, parts: trimmed.split(/[\\/]+/).filter(Boolean), prefix };
}

/** The last part of a folder path ("D:\\code\\app" -> "app"). */
export function folderName(p: string): string {
  const { parts } = splitPath(p);
  return parts[parts.length - 1] ?? p;
}

/** `<repo>/../<repo>-worktrees/<branch>`, with the repo path's own separator. */
export function worktreePathFor(repoRoot: string, branch: string): string {
  const { sep, parts, prefix } = splitPath(repoRoot);
  const name = parts.pop() ?? 'repo';
  return prefix + [...parts, `${name}-worktrees`, worktreeFolderName(branch)].join(sep);
}

/** Same repo folder, ignoring slash direction, a trailing slash and case. */
export function repoKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function sameRepo(a: string, b: string): boolean {
  return repoKey(a) === repoKey(b);
}

/** The repo a workspace belongs to: its worktree's, else the one its folder is in (metadata poll). */
export function workspaceRepoRoot(ws: Workspace, meta: WorkspaceMetadata | undefined): string | undefined {
  return ws.worktree?.repoRoot ?? meta?.git?.repoRoot;
}

/** Every repo an open workspace is in, once each, in workspace order (the New Agent dialog's suggestions). */
export function knownRepos(snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'metadata'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ws of snapshot.workspaces) {
    const root = workspaceRepoRoot(ws, snapshot.metadata[ws.id]);
    if (root && !seen.has(repoKey(root))) {
      seen.add(repoKey(root));
      out.push(root);
    }
  }
  return out;
}

export interface RepoGroup {
  /** Null for workspaces outside any repo (each is its own group). */
  repoRoot: string | null;
  label: string;
  /** A header names the repo when it has several workspaces, or a worktree workspace. */
  showHeader: boolean;
  /** `index` is the workspace's place in the list (Ctrl+1..9 and drag-reorder use it). */
  items: Array<{ workspace: Workspace; index: number }>;
}

/** Sidebar groups: workspaces of the same repo together, groups in order of first appearance. */
export function groupWorkspacesByRepo(workspaces: Workspace[], metadata: Record<string, WorkspaceMetadata>): RepoGroup[] {
  const groups: RepoGroup[] = [];
  const byKey = new Map<string, RepoGroup>();
  workspaces.forEach((workspace, index) => {
    const root = workspaceRepoRoot(workspace, metadata[workspace.id]);
    if (!root) {
      groups.push({ repoRoot: null, label: '', showHeader: false, items: [{ workspace, index }] });
      return;
    }
    const key = repoKey(root);
    let group = byKey.get(key);
    if (!group) {
      group = { repoRoot: root, label: folderName(root), showHeader: false, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push({ workspace, index });
  });
  for (const g of groups) {
    if (g.repoRoot) g.showHeader = g.items.length > 1 || g.items.some((i) => i.workspace.worktree);
  }
  return groups;
}

export interface WorktreeStatus {
  /** The worktree folder still exists. */
  exists: boolean;
  /** Changed or untracked files. */
  dirty: number;
  /** Commits on no remote and not in the base branch. */
  unpushed: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What removing the worktree would lose, one line each (empty when nothing). */
export function worktreeCloseWarnings(status: WorktreeStatus): string[] {
  if (!status.exists) return [];
  const out: string[] = [];
  if (status.dirty > 0) out.push(plural(status.dirty, 'uncommitted change', 'uncommitted changes'));
  if (status.unpushed > 0) out.push(plural(status.unpushed, 'commit not pushed', 'commits not pushed'));
  return out;
}
