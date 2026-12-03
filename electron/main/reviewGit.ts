import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseUnifiedDiff, type FileDiff } from '../../src/shared/diff';
import { findOnPath } from './agentInstall';

/**
 * E1: review an agent's work. Runs git (execFile, no shell) in the workspace's folder, in the
 * host. The diff is everything since the branch left its base branch (the merge-base): the
 * agent's commits, uncommitted changes and new files. Without a base branch, changes against
 * HEAD (uncommitted work only).
 */

export interface ReviewDiff {
  /** The commit the diff starts from. */
  base: string;
  /** "main", or "HEAD" without a base branch. */
  baseLabel: string;
  branch: string;
  files: FileDiff[];
  /** Changed or new files not committed yet. */
  uncommitted: number;
  /** More files than are shown. */
  truncated?: boolean;
  /** The GitHub CLI (gh) is on PATH, for Open PR. */
  ghAvailable: boolean;
}

const MAX_FILES = 300;
const MAX_NEW_FILE_BYTES = 256 * 1024;

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, env, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || '').trim() || err.message;
        reject(new Error(detail.split('\n').slice(-3).join('\n')));
      } else resolve(String(stdout));
    });
  });
}

const git = (cwd: string, ...args: string[]) => run('git', ['-c', 'core.quotepath=off', ...args], cwd);

/** A new (untracked) file as an all-added diff; large or binary files show without lines. */
function newFileDiff(folder: string, rel: string): FileDiff {
  const file: FileDiff = { path: rel, status: 'added', additions: 0, deletions: 0, hunks: [] };
  try {
    const abs = path.join(folder, rel);
    const size = fs.statSync(abs).size;
    if (size > MAX_NEW_FILE_BYTES) {
      file.binary = true;
      return file;
    }
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) {
      file.binary = true;
      return file;
    }
    const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    file.additions = lines.length;
    if (lines.length > 0) {
      file.hunks.push({
        header: `@@ -0,0 +1,${lines.length} @@`,
        lines: lines.map((text, i) => ({ type: 'add' as const, newNo: i + 1, text })),
      });
    }
  } catch {
    file.binary = true;
  }
  return file;
}

function countStatus(porcelainZ: string): number {
  let n = 0;
  const recs = porcelainZ.split('\0');
  for (let i = 0; i < recs.length; i++) {
    if (recs[i].length < 4) continue;
    n++;
    if (recs[i][0] === 'R' || recs[i][0] === 'C') i++;
  }
  return n;
}

export async function reviewDiff(folder: string, baseBranch: string | undefined): Promise<ReviewDiff> {
  const branch = (await git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
  let base = 'HEAD';
  let baseLabel = 'HEAD';
  if (baseBranch) {
    try {
      base = (await git(folder, 'merge-base', `refs/heads/${baseBranch}`, 'HEAD')).trim();
      baseLabel = baseBranch;
    } catch {
      // The base branch is gone: compare with HEAD.
    }
  }
  const [diff, untracked, status] = await Promise.all([
    git(folder, 'diff', '--no-color', '--no-ext-diff', '-M', base, '--'),
    git(folder, 'ls-files', '--others', '--exclude-standard', '-z'),
    git(folder, 'status', '--porcelain', '-z'),
  ]);
  const files = parseUnifiedDiff(diff);
  for (const rel of untracked.split('\0').filter(Boolean)) {
    if (files.length >= MAX_FILES + 1) break;
    files.push(newFileDiff(folder, rel));
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    base,
    baseLabel,
    branch,
    files: files.slice(0, MAX_FILES),
    uncommitted: countStatus(status),
    ...(files.length > MAX_FILES ? { truncated: true } : {}),
    ghAvailable: findOnPath('gh') !== null,
  };
}

/** Commits everything (new files too) with `message`. */
export async function reviewCommit(folder: string, message: string): Promise<void> {
  if (!message.trim()) throw new Error('Enter a commit message');
  await git(folder, 'add', '-A');
  await git(folder, 'commit', '-q', '-m', message.trim());
}

/** Pushes the branch to origin and sets its upstream. */
export async function reviewPush(folder: string): Promise<void> {
  await git(folder, 'push', '-u', 'origin', 'HEAD');
}

/** `gh pr create --fill` for the branch (push first); resolves to the pull request's URL. */
export async function reviewOpenPr(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<{ url: string }> {
  const gh = findOnPath('gh', env);
  if (!gh) throw new Error("The GitHub CLI (gh) isn't installed: https://cli.github.com");
  const out = await run(gh, ['pr', 'create', '--fill'], folder, { ...process.env, ...env, GH_PROMPT_DISABLED: '1' });
  const url = out.split(/\r?\n/).map((l) => l.trim()).reverse().find((l) => /^https?:\/\//.test(l));
  if (!url) throw new Error(out.trim() || 'gh did not print a pull request URL');
  return { url };
}

/** Drops uncommitted changes and new files (ignored files such as node_modules stay). Commits are kept. */
export async function reviewDiscard(folder: string): Promise<void> {
  await git(folder, 'reset', '-q', '--hard', 'HEAD');
  await git(folder, 'clean', '-q', '-fd');
}
