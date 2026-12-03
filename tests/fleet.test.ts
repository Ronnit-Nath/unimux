import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { getGitStatus, gitTarget } from '../electron/main/workspaceTracker';
import { fleetCounts, fleetEntries, gitBadges } from '../src/shared/fleet';
import { buildShortcutMap, matchAppShortcut } from '../src/shared/shortcuts';
import type { AgentStatus, MuxStateSnapshot, PaneState, TerminalSurface, Workspace, WorkspaceMetadata } from '../src/shared/types';

function term(id: string, state?: PaneState, since = 0, extra: Partial<AgentStatus> = {}): TerminalSurface {
  return {
    id,
    type: 'terminal',
    title: id,
    cwd: 'C:\\',
    createdAt: 0,
    ...(state ? { agent: { state, source: 'report', since, agentName: 'claude', message: `${id} says hi`, ...extra } } : {}),
  };
}

function ws(id: string, ids: string[]): Workspace {
  return {
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: ids, activeSurfaceId: ids[0] },
    focusedPaneId: `p_${id}`,
    zoomedPaneId: null,
    cwd: 'C:\\',
    statuses: {},
    progress: null,
    logs: [],
    unreadCount: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

function snap(metadata: Record<string, WorkspaceMetadata> = {}): Pick<MuxStateSnapshot, 'workspaces' | 'surfaces' | 'metadata'> {
  const surfaces = {
    run1: term('run1', 'running', 10),
    idle1: term('idle1', 'idle', 5),
    wait2: term('wait2', 'waiting', 30),
    err1: term('err1', 'error', 40),
    wait1: term('wait1', 'waiting', 20),
    shell: term('shell'),
  };
  return {
    workspaces: [ws('one', ['run1', 'idle1', 'wait2']), ws('two', ['err1', 'wait1', 'shell'])],
    surfaces,
    metadata,
  };
}

describe('D2: fleet entries', () => {
  it('every agent across workspaces (plain shells left out), waiting first, oldest first within a state', () => {
    expect(fleetEntries(snap()).map((e) => e.surface.id)).toEqual(['wait1', 'wait2', 'err1', 'run1', 'idle1']);
  });

  it('carries the workspace, message, agent and time in state', () => {
    const e = fleetEntries(snap()).find((x) => x.surface.id === 'err1')!;
    expect(e).toMatchObject({ workspace: { id: 'two' }, paneId: 'p_two', state: 'error', since: 40, message: 'err1 says hi', agentName: 'claude' });
  });

  it('filters by state', () => {
    expect(fleetEntries(snap(), 'waiting').map((e) => e.surface.id)).toEqual(['wait1', 'wait2']);
    expect(fleetEntries(snap(), 'idle').map((e) => e.surface.id)).toEqual(['idle1']);
    expect(fleetEntries(snap(), 'all')).toHaveLength(5);
  });

  it('counts per state for the filter chips', () => {
    expect(fleetCounts(snap())).toEqual({ all: 5, waiting: 2, running: 1, error: 1, idle: 1 });
  });

  it("takes the branch and dirty/ahead status from the agent's workspace", () => {
    const e = fleetEntries(
      snap({ two: { ports: [], git: { branch: 'feat/x', dirty: true, ahead: 2, behind: 1, aheadOfBase: 3 } } }),
    ).find((x) => x.surface.id === 'err1')!;
    expect(e.git).toMatchObject({ branch: 'feat/x', dirty: true, ahead: 2, behind: 1, aheadOfBase: 3 });
  });
});

describe('D2: git badges', () => {
  it('branch, dirty, ahead/behind its upstream, and commits ahead of its base branch', () => {
    expect(gitBadges(undefined)).toEqual([]);
    expect(gitBadges({ branch: 'main', dirty: false, ahead: 0, behind: 0 })).toEqual([{ kind: 'branch', text: 'main' }]);
    expect(gitBadges({ branch: 'feat', dirty: true, ahead: 2, behind: 1, aheadOfBase: 3 }, 'main')).toEqual([
      { kind: 'branch', text: 'feat' },
      { kind: 'dirty', text: 'dirty' },
      { kind: 'ahead', text: '↑2 ↓1' },
      { kind: 'base', text: '+3 vs main' },
    ]);
  });
});

describe('D2: ahead of the base branch (temporary repo)', () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-fleet-')));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', '-c', 'core.autocrlf=false', ...args], {
      cwd: tmp,
      encoding: 'utf8',
      windowsHide: true,
    });

  it('counts commits on the branch that its base branch lacks (a new branch has no upstream to compare with)', async () => {
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(tmp, 'a.txt'), '1');
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    git('checkout', '-q', '-b', 'feat');
    expect(await getGitStatus(tmp, 'main')).toMatchObject({ branch: 'feat', ahead: 0, aheadOfBase: 0 });
    fs.writeFileSync(path.join(tmp, 'b.txt'), '2');
    git('add', '.');
    git('commit', '-q', '-m', 'two');
    expect(await getGitStatus(tmp, 'main')).toMatchObject({ branch: 'feat', ahead: 0, aheadOfBase: 1 });
    // Without a base (a plain workspace) nothing extra is asked.
    expect((await getGitStatus(tmp))?.aheadOfBase).toBeUndefined();
    // A base branch that's gone: left out rather than wrong.
    expect((await getGitStatus(tmp, 'deleted-branch'))?.aheadOfBase).toBeUndefined();
  });

  it("a worktree workspace's git status comes from its worktree, even after a cd elsewhere", async () => {
    const other = fs.mkdtempSync(path.join(tmp, 'other-'));
    execFileSync('git', ['init', '-q', '-b', 'elsewhere'], { cwd: other, windowsHide: true });
    // The workspace's folder follows the focused terminal's cd.
    const moved = { ...ws('wt', ['s']), cwd: other, worktree: { repoRoot: tmp, path: tmp, branch: 'feat', baseBranch: 'main', agent: 'claude' as const } };
    expect(gitTarget(moved)).toEqual({ cwd: tmp, baseBranch: 'main' });
    const target = gitTarget(moved);
    expect(await getGitStatus(target.cwd, target.baseBranch)).toMatchObject({ branch: 'feat', aheadOfBase: 1 });
    // A plain workspace follows its folder, with no base branch.
    expect(gitTarget({ ...ws('plain', ['s']), cwd: other })).toEqual({ cwd: other });
  });
});

describe('D2: wiring', () => {
  it('Ctrl+Shift+A opens the fleet view', () => {
    const map = buildShortcutMap({});
    expect(matchAppShortcut(map, { key: 'A', code: 'KeyA', ctrl: true, shift: true, alt: false })?.action).toBe('fleet-view');
  });
});
