// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, TerminalSurface, Workspace } from '../src/shared/types';
import { NewAgentDialog } from '../src/renderer/components/NewAgentDialog';
import { WorktreeCloseDialog } from '../src/renderer/components/WorktreeCloseDialog';
import { Sidebar } from '../src/renderer/components/Sidebar';
import { requestCloseSurface, requestCloseWorkspace } from '../src/renderer/services/closeActions';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const api = {
  windowIsMaximized: vi.fn(async () => false),
  onMaximizedChange: vi.fn(() => () => {}),
  updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
  selectSurface: vi.fn(async () => {}),
  selectWorkspace: vi.fn(async () => {}),
  closeWorkspace: vi.fn(async () => {}),
  closeSurface: vi.fn(async () => {}),
  createWorkspace: vi.fn(async () => {}),
  createWorktreeAgent: vi.fn(async (): Promise<unknown> => ({ workspaceId: 'ws_new', surfaceId: 's_new', path: 'D:\\code\\app-worktrees\\x' })),
  worktreeStatus: vi.fn(async (): Promise<unknown> => ({ exists: true, dirty: 0, unpushed: 0, path: 'D:\\code\\app-worktrees\\feat', branch: 'feat' })),
  closeWorktreeWorkspace: vi.fn(async (): Promise<unknown> => ({ closed: true, removed: true })),
  pickFolder: vi.fn(async (): Promise<string | null> => 'D:\\code\\picked'),
  checkAgentsInstalled: vi.fn(async (): Promise<Record<string, boolean>> => ({})),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function term(id: string, cwd: string): TerminalSurface {
  return { id, type: 'terminal', title: id, cwd, createdAt: 0 };
}

function ws(id: string, cwd: string, surfaceIds: string[], worktree?: Workspace['worktree']): Workspace {
  return {
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds, activeSurfaceId: surfaceIds[0] },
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

const WT = { repoRoot: 'D:\\code\\app', path: 'D:\\code\\app-worktrees\\feat', branch: 'feat', baseBranch: 'main', agent: 'claude' as const };

function snapshot(): MuxStateSnapshot {
  const gitMeta = (repoRoot: string) => ({ ports: [], git: { branch: 'main', dirty: false, ahead: 0, behind: 0, repoRoot } });
  return {
    workspaces: [
      ws('home', 'C:\\Users\\me', ['s_home']),
      ws('app', 'D:\\code\\app', ['s_app']),
      ws('feat', WT.path, ['s_feat'], WT),
      ws('lib', 'D:\\code\\lib', ['s_lib1', 's_lib2']),
    ],
    surfaces: {
      s_home: term('s_home', 'C:\\Users\\me'),
      s_app: term('s_app', 'D:\\code\\app'),
      s_feat: term('s_feat', WT.path),
      s_lib1: term('s_lib1', 'D:\\code\\lib'),
      s_lib2: term('s_lib2', 'D:\\code\\lib'),
    },
    activeWorkspaceId: 'app',
    notifications: [],
    metadata: { app: gitMeta('D:\\code\\app'), feat: gitMeta('D:\\code\\app'), lib: gitMeta('D:\\code\\lib') },
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
  };
}

let root: Root | null = null;
function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null;

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot());
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('D1: New Agent + Worktree dialog', () => {
  it("opens with the active workspace's repo, and suggests every repo already open", () => {
    render(<NewAgentDialog />);
    expect($('[role="dialog"]')).toBeNull();
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    expect($<HTMLInputElement>('input[name="repo"]')!.value).toBe('D:\\code\\app');
    const options = Array.from(document.querySelectorAll('datalist option')).map((o) => o.getAttribute('value'));
    expect(options).toEqual(['D:\\code\\app', 'D:\\code\\lib']);
    expect($<HTMLInputElement>('input[name="agent"][value="claude"]')!.checked).toBe(true);
    // The repo is known, so the branch field has the focus.
    expect((document.activeElement as HTMLInputElement).name).toBe('branch');
  });

  it('explains an invalid branch name and keeps Create disabled until it is valid', () => {
    render(<NewAgentDialog />);
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    const create = button('Create')!;
    expect(create.disabled).toBe(true);
    setInput($<HTMLInputElement>('input[name="branch"]')!, 'bad name');
    expect($('[data-branch-error]')!.textContent).toMatch(/spaces/);
    expect(button('Create')!.disabled).toBe(true);
    setInput($<HTMLInputElement>('input[name="branch"]')!, 'feat/login');
    expect($('[data-branch-error]')).toBeNull();
    expect($('[data-worktree-path]')!.textContent).toContain('D:\\code\\app-worktrees\\feat-login');
    expect(button('Create')!.disabled).toBe(false);
  });

  it('Browse fills in the picked folder', async () => {
    render(<NewAgentDialog />);
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    click(button('Browse…'));
    await flush();
    expect(api.pickFolder).toHaveBeenCalledWith('D:\\code\\app');
    expect($<HTMLInputElement>('input[name="repo"]')!.value).toBe('D:\\code\\picked');
  });

  it('creates the worktree with the chosen agent and closes', async () => {
    render(<NewAgentDialog />);
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    setInput($<HTMLInputElement>('input[name="branch"]')!, 'feat/login');
    click($('input[name="agent"][value="codex"]'));
    click(button('Create'));
    await flush();
    expect(api.createWorktreeAgent).toHaveBeenCalledWith({ repoPath: 'D:\\code\\app', branch: 'feat/login', agent: 'codex' });
    expect(useMuxStore.getState().newAgentOpen).toBe(false);
  });

  it("shows git's reason when it fails, and stays open", async () => {
    api.createWorktreeAgent.mockRejectedValueOnce(
      new Error("Error invoking remote method 'worktree:create': Error: 'main' is already used by worktree at 'D:/code/app'"),
    );
    render(<NewAgentDialog />);
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    setInput($<HTMLInputElement>('input[name="branch"]')!, 'main');
    click(button('Create'));
    await flush();
    expect($('[role="alert"]')!.textContent).toBe("'main' is already used by worktree at 'D:/code/app'");
    expect(useMuxStore.getState().newAgentOpen).toBe(true);
  });
});

describe('D1: closing a worktree workspace asks keep or remove', () => {
  it('a plain workspace closes at once; a worktree workspace asks', () => {
    requestCloseWorkspace('app');
    expect(api.closeWorkspace).toHaveBeenCalledWith('app');
    requestCloseWorkspace('feat');
    expect(api.closeWorkspace).toHaveBeenCalledTimes(1);
    expect(useMuxStore.getState().closeWorktreeId).toBe('feat');
  });

  it("closing the last tab of a worktree workspace asks too; other tabs close at once", () => {
    requestCloseSurface('s_lib1');
    expect(api.closeSurface).toHaveBeenCalledWith('s_lib1');
    requestCloseSurface('s_feat');
    expect(api.closeSurface).toHaveBeenCalledTimes(1);
    expect(useMuxStore.getState().closeWorktreeId).toBe('feat');
  });

  it('clean worktree: Keep closes without removing, Remove removes without force', async () => {
    render(<WorktreeCloseDialog />);
    act(() => useMuxStore.getState().setCloseWorktreeId('feat'));
    await flush();
    expect(api.worktreeStatus).toHaveBeenCalledWith('feat');
    expect($('[data-worktree-warnings]')).toBeNull();
    click(button('Keep worktree'));
    await flush();
    expect(api.closeWorktreeWorkspace).toHaveBeenLastCalledWith('feat', { remove: false, force: false });
    expect(useMuxStore.getState().closeWorktreeId).toBeNull();

    act(() => useMuxStore.getState().setCloseWorktreeId('feat'));
    await flush();
    click(button('Remove worktree'));
    await flush();
    expect(api.closeWorktreeWorkspace).toHaveBeenLastCalledWith('feat', { remove: true, force: false });
  });

  it('dirty or unpushed worktree: warns, and Remove then forces', async () => {
    api.worktreeStatus.mockResolvedValueOnce({ exists: true, dirty: 3, unpushed: 2, path: WT.path, branch: 'feat' });
    render(<WorktreeCloseDialog />);
    act(() => useMuxStore.getState().setCloseWorktreeId('feat'));
    await flush();
    const warnings = $('[data-worktree-warnings]')!.textContent;
    expect(warnings).toContain('3 uncommitted changes');
    expect(warnings).toContain('2 commits not pushed');
    click(button('Remove worktree'));
    await flush();
    expect(api.closeWorktreeWorkspace).toHaveBeenLastCalledWith('feat', { remove: true, force: true });
  });

  it("a removal git refuses is reported (the workspace is already closed)", async () => {
    api.closeWorktreeWorkspace.mockResolvedValueOnce({ closed: true, removed: false, error: 'Permission denied' });
    render(<WorktreeCloseDialog />);
    act(() => useMuxStore.getState().setCloseWorktreeId('feat'));
    await flush();
    click(button('Remove worktree'));
    await flush();
    expect($('[role="alert"]')!.textContent).toContain('Permission denied');
    click(button('Close'));
    expect(useMuxStore.getState().closeWorktreeId).toBeNull();
  });

  it('Cancel closes nothing', async () => {
    render(<WorktreeCloseDialog />);
    act(() => useMuxStore.getState().setCloseWorktreeId('feat'));
    await flush();
    click(button('Cancel'));
    expect(api.closeWorktreeWorkspace).not.toHaveBeenCalled();
    expect(useMuxStore.getState().closeWorktreeId).toBeNull();
  });
});

describe('D1: sidebar', () => {
  it("groups the repo's workspaces under its name; lone folders get no header", () => {
    render(<Sidebar />);
    const headers = Array.from(document.querySelectorAll('[data-repo-group]')).map((h) => h.getAttribute('data-repo-group'));
    expect(headers).toEqual(['app']);
    // The worktree workspace sits in the app group, after "app".
    const group = $('[data-repo-group="app"]')!.parentElement!;
    expect(group.textContent).toContain('feat');
    expect($('[data-worktree-chip]')).not.toBeNull();
  });
});
