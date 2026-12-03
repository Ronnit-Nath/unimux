import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-wt-')));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import {
  closeWorktreeWorkspace,
  createWorktreeAgent,
  typeCommandAtPrompt,
  worktreeWorkspaceStatus,
  type WorktreeActionDeps,
} from '../electron/host/worktreeActions';
import { MuxStateManager } from '../electron/main/muxState';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import { SessionStore } from '../electron/main/sessionStore';
import { getGitStatus } from '../electron/main/workspaceTracker';
import { createWorktree, mainRepoRoot, removeWorktree, worktreeStatus } from '../electron/main/worktreeManager';
import { buildShortcutMap, matchAppShortcut } from '../src/shared/shortcuts';
import { findPane } from '../src/shared/splitTree';
import type { Workspace, WorkspaceMetadata } from '../src/shared/types';
import {
  branchNameError,
  isWorktreeAgent,
  groupWorkspacesByRepo,
  sameRepo,
  worktreeCloseWarnings,
  worktreeFolderName,
  worktreePathFor,
} from '../src/shared/worktrees';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Unimux Test', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

let repo = '';
beforeAll(() => {
  repo = path.join(tmpRoot, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
});

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('D1: branch names and worktree folders', () => {
  it('accepts ordinary branch names', () => {
    for (const name of ['feature', 'feat/login', 'fix-123', 'user/ronnit/try.2', 'v1.2']) {
      expect(branchNameError(name), name).toBeNull();
    }
  });

  it('rejects names git or Windows would refuse, with a reason', () => {
    for (const name of [
      '', ' ', 'has space', '-leading', 'trailing/', 'trailing.', 'a..b', 'a//b', 'x.lock', 'a~b', 'a^b', 'a:b',
      'a?b', 'a*b', 'a[b', 'a\\b', '@', 'a@{b', '.hidden', 'feat/.hidden', 'con', 'feat/nul', 'x'.repeat(201),
    ]) {
      expect(branchNameError(name), JSON.stringify(name)).toEqual(expect.any(String));
    }
  });

  it('puts each worktree in one folder next to the repo', () => {
    expect(worktreeFolderName('feat/login')).toBe('feat-login');
    expect(worktreePathFor('D:\\code\\app', 'feat/login')).toBe('D:\\code\\app-worktrees\\feat-login');
    expect(worktreePathFor('D:\\code\\app\\', 'fix')).toBe('D:\\code\\app-worktrees\\fix');
    expect(worktreePathFor('/home/me/app', 'fix')).toBe('/home/me/app-worktrees/fix');
  });

  it('a worktree agent is an agent id from the list (E0) or a plain shell', () => {
    expect(isWorktreeAgent('claude')).toBe(true);
    expect(isWorktreeAgent('my-agent')).toBe(true);
    expect(isWorktreeAgent('shell')).toBe(true);
    expect(isWorktreeAgent('rm -rf')).toBe(false);
  });

  it('compares repo folders ignoring slashes and case', () => {
    expect(sameRepo('D:\\Code\\App', 'd:/code/app/')).toBe(true);
    expect(sameRepo('D:\\code\\app', 'D:\\code\\app2')).toBe(false);
  });

  it('warns about uncommitted and unpushed work before removing', () => {
    expect(worktreeCloseWarnings({ exists: true, dirty: 0, unpushed: 0 })).toEqual([]);
    expect(worktreeCloseWarnings({ exists: true, dirty: 1, unpushed: 0 })).toEqual(['1 uncommitted change']);
    expect(worktreeCloseWarnings({ exists: true, dirty: 3, unpushed: 2 })).toEqual(['3 uncommitted changes', '2 commits not pushed']);
    expect(worktreeCloseWarnings({ exists: false, dirty: 0, unpushed: 0 })).toEqual([]);
  });
});

describe('D1: git worktrees (temporary repo)', () => {
  it('finds the main repo from a subfolder or from one of its worktrees', async () => {
    fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
    expect(await mainRepoRoot(path.join(repo, 'sub'))).toBe(repo);
    const wt = await createWorktree({ repoPath: repo, branch: 'probe' });
    expect(await mainRepoRoot(wt.path)).toBe(repo);
    await removeWorktree(repo, wt.path, { force: false });
  });

  it('refuses a folder that is not a git repo', async () => {
    const plain = fs.mkdtempSync(path.join(tmpRoot, 'plain-'));
    await expect(mainRepoRoot(plain)).rejects.toThrow(/not a git repo/i);
    await expect(createWorktree({ repoPath: plain, branch: 'x' })).rejects.toThrow(/not a git repo/i);
  });

  it('adds a worktree on a new branch under <repo>-worktrees, based on the branch the repo is on', async () => {
    const wt = await createWorktree({ repoPath: repo, branch: 'feat/one' });
    expect(wt).toMatchObject({
      repoRoot: repo,
      path: path.join(tmpRoot, 'repo-worktrees', 'feat-one'),
      branch: 'feat/one',
      baseBranch: 'main',
      newBranch: true,
    });
    expect(fs.existsSync(path.join(wt.path, 'a.txt'))).toBe(true);
    expect(git(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/one');
  });

  it('checks out an existing branch instead of creating it', async () => {
    git(repo, 'branch', 'existing');
    const wt = await createWorktree({ repoPath: repo, branch: 'existing' });
    expect(wt.newBranch).toBe(false);
    expect(git(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('existing');
  });

  it('refuses a folder that already exists, and a branch checked out elsewhere', async () => {
    await expect(createWorktree({ repoPath: repo, branch: 'feat/one' })).rejects.toThrow(/already exists/i);
    await expect(createWorktree({ repoPath: repo, branch: 'main' })).rejects.toThrow(/main/);
    await expect(createWorktree({ repoPath: repo, branch: 'bad name' })).rejects.toThrow(/branch/i);
  });

  it('reports uncommitted files and commits that are on no remote and not in the base branch', async () => {
    const wt = await createWorktree({ repoPath: repo, branch: 'status-check' });
    expect(await worktreeStatus(wt.path, 'main')).toEqual({ exists: true, dirty: 0, unpushed: 0 });
    fs.writeFileSync(path.join(wt.path, 'new.txt'), 'x');
    fs.appendFileSync(path.join(wt.path, 'a.txt'), 'two\n');
    expect(await worktreeStatus(wt.path, 'main')).toMatchObject({ dirty: 2, unpushed: 0 });
    git(wt.path, 'add', '.');
    git(wt.path, 'commit', '-q', '-m', 'work');
    expect(await worktreeStatus(wt.path, 'main')).toEqual({ exists: true, dirty: 0, unpushed: 1 });
    expect(await worktreeStatus(path.join(tmpRoot, 'gone'), 'main')).toEqual({ exists: false, dirty: 0, unpushed: 0 });
  });

  it('removes a clean worktree but keeps a dirty one unless forced; the branch stays', async () => {
    const clean = await createWorktree({ repoPath: repo, branch: 'rm-clean' });
    await removeWorktree(repo, clean.path, { force: false });
    expect(fs.existsSync(clean.path)).toBe(false);
    expect(git(repo, 'branch', '--list', 'rm-clean')).toContain('rm-clean');

    const dirty = await createWorktree({ repoPath: repo, branch: 'rm-dirty' });
    fs.writeFileSync(path.join(dirty.path, 'scratch.txt'), 'x');
    await expect(removeWorktree(repo, dirty.path, { force: false })).rejects.toThrow(/uncommitted|modified|untracked/i);
    expect(fs.existsSync(dirty.path)).toBe(true);
    await removeWorktree(repo, dirty.path, { force: true });
    expect(fs.existsSync(dirty.path)).toBe(false);
  });

  it("the metadata poll names each folder's repo (the main worktree, also from a worktree)", async () => {
    const wt = await createWorktree({ repoPath: repo, branch: 'poll' });
    expect(await getGitStatus(repo)).toMatchObject({ branch: 'main', repoRoot: repo });
    expect(await getGitStatus(wt.path)).toMatchObject({ branch: 'poll', repoRoot: repo });
    expect(await getGitStatus(fs.mkdtempSync(path.join(tmpRoot, 'plain-')))).toBeUndefined();
  });

  it('removing a worktree whose folder is already gone just forgets it', async () => {
    const wt = await createWorktree({ repoPath: repo, branch: 'rm-gone' });
    fs.rmSync(wt.path, { recursive: true, force: true });
    await removeWorktree(repo, wt.path, { force: false });
    expect(git(repo, 'worktree', 'list')).not.toContain('rm-gone');
  });
});

function setupActions() {
  const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
  const typed: Array<[string, string]> = [];
  const killed: string[] = [];
  const deps: WorktreeActionDeps = {
    mux,
    killSurface: (sid) => killed.push(sid),
    typeAtPrompt: async (sid, command) => {
      typed.push([sid, command]);
    },
  };
  return { mux, deps, typed, killed };
}

describe('D1: new agent + worktree', () => {
  it('creates the worktree, a new workspace in it, and starts the agent there', async () => {
    const { mux, deps, typed } = setupActions();
    const before = mux.getWorkspaces().length;
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'agent/a', agent: 'claude' });
    const ws = mux.getWorkspace(res.workspaceId)!;
    expect(mux.getWorkspaces()).toHaveLength(before + 1);
    expect(mux.getActiveWorkspace().id).toBe(ws.id);
    expect(ws.cwd).toBe(path.join(tmpRoot, 'repo-worktrees', 'agent-a'));
    expect(ws.customTitle).toBe('agent/a');
    expect(ws.worktree).toEqual({ repoRoot: repo, path: ws.cwd, branch: 'agent/a', baseBranch: 'main', agent: 'claude' });
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    expect(res.surfaceId).toBe(sid);
    expect(mux.getSurface(sid)).toMatchObject({ type: 'terminal', cwd: ws.cwd });
    await vi.waitFor(() => expect(typed).toEqual([[sid, 'claude']]));
  });

  it('types the agent and Enter (CR, never LF) once the shell is at its prompt', async () => {
    let phase: 'prompt' | 'running' | undefined;
    const writes: string[] = [];
    const shell = {
      phase: () => phase,
      waitForPrompt: async () => {
        phase = 'prompt';
      },
      write: (data: string) => {
        writes.push(data);
        return true;
      },
    };
    await typeCommandAtPrompt(shell, 'claude');
    expect(writes).toEqual(['claude\r']);
    // Never into a command the user started meanwhile.
    phase = 'running';
    shell.waitForPrompt = async () => {};
    await expect(typeCommandAtPrompt(shell, 'codex')).rejects.toThrow(/running/);
    expect(writes).toEqual(['claude\r']);
  });

  it('a shell agent types nothing', async () => {
    const { deps, typed } = setupActions();
    await createWorktreeAgent(deps, { repoPath: repo, branch: 'agent/shell', agent: 'shell' });
    await new Promise((r) => setTimeout(r, 20));
    expect(typed).toEqual([]);
  });

  it('a failed git worktree add creates no workspace', async () => {
    const { mux, deps } = setupActions();
    const before = mux.getWorkspaces().length;
    await expect(createWorktreeAgent(deps, { repoPath: repo, branch: 'main', agent: 'codex' })).rejects.toThrow();
    await expect(createWorktreeAgent(deps, { repoPath: repo, branch: 'ok', agent: 'rm -rf' as never })).rejects.toThrow(/agent/i);
    await expect(createWorktreeAgent(deps, { repoPath: 'relative\\path', branch: 'ok2', agent: 'shell' })).rejects.toThrow(/folder/i);
    expect(mux.getWorkspaces()).toHaveLength(before);
  });

  it("goes next to the repo's other workspaces, so the sidebar group stays together", async () => {
    const { mux, deps } = setupActions();
    // [home, repo workspace, other]
    const repoWs = mux.createWorkspace({ cwd: repo }).workspace;
    mux.createWorkspace({ cwd: tmpRoot });
    mux.setMetadata({ [repoWs.id]: { ports: [], git: { branch: 'main', dirty: false, ahead: 0, behind: 0, repoRoot: repo } } });
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'agent/next', agent: 'shell' });
    const ids = mux.getWorkspaces().map((w) => w.id);
    expect(ids.indexOf(res.workspaceId)).toBe(ids.indexOf(repoWs.id) + 1);
  });

  it('the worktree is saved with the session and restored', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 's-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
    const { workspace } = mux.createWorkspace({
      cwd: repo,
      worktree: { repoRoot: repo, path: repo, branch: 'b', baseBranch: 'main', agent: 'codex' },
    });
    mux.flushSave();
    const again = new MuxStateManager(new SessionStore(dir), [], 'sock');
    expect(again.getWorkspace(workspace.id)?.worktree).toEqual({ repoRoot: repo, path: repo, branch: 'b', baseBranch: 'main', agent: 'codex' });
  });
});

describe('D1: closing a worktree workspace', () => {
  it('reports the worktree status of a workspace, or null when it has none', async () => {
    const { mux, deps } = setupActions();
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'close/status', agent: 'shell' });
    const ws = mux.getWorkspace(res.workspaceId)!;
    fs.writeFileSync(path.join(ws.cwd, 'x.txt'), 'x');
    expect(await worktreeWorkspaceStatus(deps, ws.id)).toMatchObject({ branch: 'close/status', path: ws.cwd, exists: true, dirty: 1 });
    expect(await worktreeWorkspaceStatus(deps, mux.getWorkspaces()[0].id)).toBeNull();
  });

  it('keep: closes the workspace and its shells, the worktree stays', async () => {
    const { mux, deps, killed } = setupActions();
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'close/keep', agent: 'shell' });
    const wtPath = mux.getWorkspace(res.workspaceId)!.cwd;
    expect(await closeWorktreeWorkspace(deps, res.workspaceId, { remove: false, force: false })).toEqual({ closed: true, removed: false });
    expect(mux.getWorkspace(res.workspaceId)).toBeUndefined();
    expect(killed).toEqual([res.surfaceId]);
    expect(fs.existsSync(wtPath)).toBe(true);
  });

  it('remove: closes the workspace, then removes the worktree (force needed when dirty)', async () => {
    const { mux, deps, killed } = setupActions();
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'close/remove', agent: 'shell' });
    const wtPath = mux.getWorkspace(res.workspaceId)!.cwd;
    fs.writeFileSync(path.join(wtPath, 'x.txt'), 'x');
    expect(await closeWorktreeWorkspace(deps, res.workspaceId, { remove: true, force: true })).toEqual({ closed: true, removed: true });
    expect(killed).toEqual([res.surfaceId]);
    expect(fs.existsSync(wtPath)).toBe(false);
  });

  it('a removal git refuses still closes the workspace and says why', async () => {
    const { mux, deps } = setupActions();
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'close/refused', agent: 'shell' });
    const wtPath = mux.getWorkspace(res.workspaceId)!.cwd;
    fs.writeFileSync(path.join(wtPath, 'x.txt'), 'x');
    const out = await closeWorktreeWorkspace(deps, res.workspaceId, { remove: true, force: false });
    expect(out).toMatchObject({ closed: true, removed: false, error: expect.stringMatching(/uncommitted|modified|untracked/i) });
    expect(fs.existsSync(wtPath)).toBe(true);
  });
});

function ws(id: string, cwd: string, worktree?: Workspace['worktree']): Workspace {
  return {
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: [`s_${id}`], activeSurfaceId: `s_${id}` },
    focusedPaneId: `p_${id}`,
    zoomedPaneId: null,
    cwd,
    statuses: {},
    progress: null,
    logs: [],
    unreadCount: 0,
    createdAt: 0,
    updatedAt: 0,
    ...(worktree ? { worktree } : {}),
  };
}

describe('D1: sidebar groups workspaces by repo', () => {
  const git = (repoRoot: string): WorkspaceMetadata => ({ ports: [], git: { branch: 'main', dirty: false, ahead: 0, behind: 0, repoRoot } });

  it('groups by repo in order of first appearance, keeping each workspace index', () => {
    const list = [
      ws('home', 'C:\\Users\\me'),
      ws('app', 'D:\\code\\app'),
      ws('lib', 'D:\\code\\lib'),
      ws('app-wt', 'D:\\code\\app-worktrees\\feat', { repoRoot: 'D:\\code\\app', path: 'D:\\code\\app-worktrees\\feat', branch: 'feat', agent: 'claude' }),
    ];
    const groups = groupWorkspacesByRepo(list, { app: git('D:\\code\\app'), lib: git('D:/code/lib') });
    expect(groups.map((g) => ({ label: g.label, header: g.showHeader, items: g.items.map((i) => `${i.workspace.id}@${i.index}`) }))).toEqual([
      { label: '', header: false, items: ['home@0'] },
      { label: 'app', header: true, items: ['app@1', 'app-wt@3'] },
      { label: 'lib', header: false, items: ['lib@2'] },
    ]);
  });

  it('a lone worktree workspace still shows its repo', () => {
    const groups = groupWorkspacesByRepo(
      [ws('wt', 'D:\\x-worktrees\\b', { repoRoot: 'D:\\x', path: 'D:\\x-worktrees\\b', branch: 'b', agent: 'shell' })],
      {},
    );
    expect(groups).toEqual([expect.objectContaining({ label: 'x', showHeader: true })]);
  });
});

describe('D1: wiring', () => {
  it('Ctrl+Shift+N opens New Agent + Worktree', () => {
    const map = buildShortcutMap({});
    expect(matchAppShortcut(map, { key: 'N', code: 'KeyN', ctrl: true, shift: true, alt: false })?.action).toBe('new-agent-worktree');
  });

  it('the host methods are forwarded and their arguments checked', () => {
    for (const m of ['worktree:create', 'worktree:status', 'worktree:close-workspace']) {
      expect(HOST_METHOD_NAMES).toContain(m);
      expect(IPC_SCHEMAS[m]).toBeDefined();
    }
    expect(IPC_SCHEMAS['sys:pick-folder']).toBeDefined();
    expect(validateIpcArgs('worktree:create', [{ repoPath: 'D:\\r', branch: 'b', agent: 'claude' }])).toBe(true);
    expect(validateIpcArgs('worktree:create', [{ repoPath: 'D:\\r', branch: 'b', agent: 'bash -c x' }])).toBe(false);
    expect(validateIpcArgs('worktree:create', [{ repoPath: 'D:\\r', branch: 'b', agent: 'shell', extra: 1 }])).toBe(false);
    expect(validateIpcArgs('worktree:close-workspace', ['ws_1', { remove: true, force: false }])).toBe(true);
    expect(validateIpcArgs('worktree:close-workspace', ['ws_1', { remove: 'yes', force: false }])).toBe(false);
  });
});
