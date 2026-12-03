import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { branchNameError, worktreePathFor, type WorktreeStatus } from '../../src/shared/worktrees';

/**
 * D1: git worktrees for New Agent + Worktree. Runs in the host (plain Node, no Electron). Every
 * git call uses execFile with an argument list, so no shell parses branch names or paths.
 */

export class WorktreeError extends Error {}

interface GitResult {
  stdout: string;
  stderr: string;
}

function runGit(args: string[], cwd: string, timeout = 30_000): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message).trim();
          reject(new WorktreeError(cleanGitMessage(detail)));
        } else {
          resolve({ stdout: String(stdout), stderr: String(stderr) });
        }
      },
    );
  });
}

/** git's message without "fatal:"/"error:" prefixes and hint lines, on one line. */
function cleanGitMessage(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^hint:/i.test(l))
    .map((l) => l.replace(/^(fatal|error|warning):\s*/i, '').trim())
    .join(' ')
    .slice(0, 500);
}

/** The main worktree's folder from `git rev-parse --git-common-dir` (".../repo/.git" -> ".../repo"). */
export function repoRootFromCommonDir(commonDir: string): string {
  const resolved = path.resolve(commonDir.trim());
  return path.basename(resolved).toLowerCase() === '.git' ? path.dirname(resolved) : resolved;
}

/** The repo's main worktree, from any folder inside it or inside one of its worktrees. */
export async function mainRepoRoot(dir: string): Promise<string> {
  if (!dir || !path.isAbsolute(dir) || !fs.existsSync(dir)) throw new WorktreeError(`Folder not found: ${dir}`);
  try {
    const { stdout } = await runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir, 5000);
    return repoRootFromCommonDir(stdout);
  } catch {
    throw new WorktreeError(`Not a git repo: ${dir}`);
  }
}

async function currentBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd, 5000);
    return stdout.trim() || undefined;
  } catch {
    return undefined; // detached HEAD
  }
}

async function localBranchExists(cwd: string, branch: string): Promise<boolean> {
  try {
    await runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], cwd, 5000);
    return true;
  } catch {
    return false;
  }
}

export interface CreatedWorktree {
  repoRoot: string;
  path: string;
  branch: string;
  baseBranch?: string;
  /** True when the branch was made for this worktree; false when an existing branch was checked out. */
  newBranch: boolean;
}

/**
 * `git worktree add` under `<repo>/../<repo>-worktrees/<branch>`: checks out `branch` when it
 * exists, else creates it from what the main worktree has checked out.
 */
export async function createWorktree(opts: { repoPath: string; branch: string }): Promise<CreatedWorktree> {
  const branch = opts.branch.trim();
  const invalid = branchNameError(branch);
  if (invalid) throw new WorktreeError(`Invalid branch name: ${invalid}`);
  const repoRoot = await mainRepoRoot(opts.repoPath);
  const target = path.resolve(worktreePathFor(repoRoot, branch));
  if (fs.existsSync(target)) throw new WorktreeError(`A folder already exists at ${target}`);
  const baseBranch = await currentBranch(repoRoot);
  const exists = await localBranchExists(repoRoot, branch);
  const args = exists ? ['worktree', 'add', target, branch] : ['worktree', 'add', '-b', branch, target];
  await runGit(args, repoRoot, 120_000);
  return { repoRoot, path: target, branch, ...(baseBranch ? { baseBranch } : {}), newBranch: !exists };
}

/** Changed/untracked files, and commits that are on no remote and not in `baseBranch`. */
export async function worktreeStatus(worktreePath: string, baseBranch?: string): Promise<WorktreeStatus> {
  if (!fs.existsSync(worktreePath)) return { exists: false, dirty: 0, unpushed: 0 };
  const status = await runGit(['status', '--porcelain=v1', '--untracked-files=all'], worktreePath, 10_000);
  const dirty = status.stdout.split(/\r?\n/).filter((l) => l.trim()).length;
  const exclude = ['--remotes'];
  if (baseBranch && (await localBranchExists(worktreePath, baseBranch))) exclude.push(`refs/heads/${baseBranch}`);
  let unpushed = 0;
  try {
    const { stdout } = await runGit(['rev-list', '--count', 'HEAD', '--not', ...exclude], worktreePath, 10_000);
    unpushed = Number(stdout.trim()) || 0;
  } catch {
    unpushed = 0; // no commits yet
  }
  return { exists: true, dirty, unpushed };
}

const DIRTY_REFUSAL = /contains modified or untracked files|is dirty/i;

/**
 * `git worktree remove`. The branch is kept. Without `force` a worktree with uncommitted or
 * untracked files is refused. Shells that were just closed may still hold the folder on Windows
 * for a moment, so other failures are retried.
 */
export async function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  opts: { force: boolean; attempts?: number; delayMs?: number },
): Promise<void> {
  if (!fs.existsSync(worktreePath)) {
    await runGit(['worktree', 'prune'], repoRoot, 10_000);
    return;
  }
  const attempts = opts.attempts ?? 12;
  const args = ['worktree', 'remove', ...(opts.force ? ['--force'] : []), worktreePath];
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await runGit(args, repoRoot, 60_000);
      return;
    } catch (err) {
      last = err;
      if (DIRTY_REFUSAL.test(String((err as Error).message))) {
        throw new WorktreeError(`The worktree has uncommitted or untracked files: ${worktreePath}`);
      }
      if (!fs.existsSync(worktreePath)) {
        await runGit(['worktree', 'prune'], repoRoot, 10_000).catch(() => undefined);
        return;
      }
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 400));
    }
  }
  throw last instanceof Error ? last : new WorktreeError(String(last));
}
