import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-review-')));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { parseUnifiedDiff, sideBySide } from '../src/shared/diff';
import { reviewCommit, reviewDiff, reviewDiscard, reviewOpenPr, reviewPush } from '../electron/main/reviewGit';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,4 +1,4 @@',
  ' one',
  '-two',
  '+TWO',
  '+two and a half',
  ' three',
  '-four',
  'diff --git a/old.txt b/new.txt',
  'similarity index 100%',
  'rename from old.txt',
  'rename to new.txt',
  'diff --git a/logo.png b/logo.png',
  'new file mode 100644',
  'Binary files /dev/null and b/logo.png differ',
  'diff --git a/gone.ts b/gone.ts',
  'deleted file mode 100644',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  '',
].join('\n');

describe('E1: parsing a diff', () => {
  it('files with status, counts and hunks; renames, binary and deleted files', () => {
    const files = parseUnifiedDiff(DIFF);
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions, Boolean(f.binary)])).toEqual([
      ['src/a.ts', 'modified', 2, 2, false],
      ['new.txt', 'renamed', 0, 0, false],
      ['logo.png', 'added', 0, 0, true],
      ['gone.ts', 'deleted', 0, 1, false],
    ]);
    expect(files[1].oldPath).toBe('old.txt');
    expect(files[0].hunks[0].lines.map((l) => [l.type, l.oldNo ?? null, l.newNo ?? null, l.text])).toEqual([
      ['ctx', 1, 1, 'one'],
      ['del', 2, null, 'two'],
      ['add', null, 2, 'TWO'],
      ['add', null, 3, 'two and a half'],
      ['ctx', 3, 4, 'three'],
      ['del', 4, null, 'four'],
    ]);
  });

  it('side by side: removed and added lines pair up, the rest sit on one side', () => {
    const rows = sideBySide(parseUnifiedDiff(DIFF)[0].hunks[0]);
    expect(rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ['one', 'one'],
      ['two', 'TWO'],
      [null, 'two and a half'],
      ['three', 'three'],
      ['four', null],
    ]);
  });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, stdio: 'pipe' }).toString();
}

function setup() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'r-'));
  const remote = path.join(dir, 'remote.git');
  const repo = path.join(dir, 'repo');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const wt = path.join(dir, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'agent/x', wt);
  // The agent committed one change and left another uncommitted, plus a new file.
  fs.writeFileSync(path.join(wt, 'a.txt'), 'one\nTWO\n');
  git(wt, 'commit', '-q', '-am', 'agent work');
  fs.writeFileSync(path.join(wt, 'a.txt'), 'one\nTWO\nthree\n');
  fs.writeFileSync(path.join(wt, 'new.md'), '# hi\n');
  return { repo, wt, remote };
}

describe("E1: an agent's worktree against its base branch", () => {
  it('shows committed and uncommitted changes and new files, since the branch left main', async () => {
    const { wt } = setup();
    const res = await reviewDiff(wt, 'main');
    expect(res.baseLabel).toBe('main');
    expect(res.files.map((f) => [f.path, f.status])).toEqual([
      ['a.txt', 'modified'],
      ['new.md', 'added'],
    ]);
    expect(res.files[0].hunks[0].lines.filter((l) => l.type !== 'ctx').map((l) => l.type + l.text)).toEqual(['deltwo', 'addTWO', 'addthree']);
    expect(res.files[1].hunks[0].lines.map((l) => l.text)).toEqual(['# hi']);
    expect(res.uncommitted).toBe(2);
    expect(res.branch).toBe('agent/x');
  });

  it('a workspace without a base branch shows its uncommitted changes (against HEAD)', async () => {
    const { wt } = setup();
    const res = await reviewDiff(wt, undefined);
    expect(res.baseLabel).toBe('HEAD');
    expect(res.files[0].hunks[0].lines.filter((l) => l.type !== 'ctx').map((l) => l.type + l.text)).toEqual(['addthree']);
  });

  it('Commit stages everything with the message; Discard drops uncommitted work only', async () => {
    const { wt } = setup();
    await expect(reviewCommit(wt, '  ')).rejects.toThrow(/message/i);
    await reviewCommit(wt, 'finish it\n\nwith details');
    expect(git(wt, 'log', '-1', '--format=%B').trim()).toBe('finish it\n\nwith details');
    expect((await reviewDiff(wt, 'main')).uncommitted).toBe(0);
    fs.writeFileSync(path.join(wt, 'a.txt'), 'scrap\n');
    fs.writeFileSync(path.join(wt, 'tmp.log'), 'x');
    await reviewDiscard(wt);
    expect(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('one\nTWO\nthree\n');
    expect(fs.existsSync(path.join(wt, 'tmp.log'))).toBe(false);
    expect(git(wt, 'log', '-1', '--format=%s').trim()).toBe('finish it');
  });

  it('Push sends the branch to origin (setting its upstream)', async () => {
    const { wt, remote } = setup();
    await reviewCommit(wt, 'work');
    await reviewPush(wt);
    expect(git(remote, 'branch', '--list', 'agent/x').trim()).toContain('agent/x');
  });

  it("Open PR says so when gh isn't installed", async () => {
    const { wt } = setup();
    await expect(reviewOpenPr(wt, { PATH: '' })).rejects.toThrow(/gh/);
  });

  it('the review calls are host methods with checked arguments', () => {
    for (const m of ['review:diff', 'review:commit', 'review:push', 'review:open-pr', 'review:discard']) {
      expect(HOST_METHOD_NAMES).toContain(m);
      expect(IPC_SCHEMAS[m]).toBeDefined();
    }
    expect(validateIpcArgs('review:commit', ['ws_1', 'message'])).toBe(true);
    expect(validateIpcArgs('review:commit', ['ws_1', 42])).toBe(false);
  });
});
