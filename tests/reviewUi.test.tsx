// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { FileDiff } from '../src/shared/diff';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';
import { ReviewPanel } from '../src/renderer/components/ReviewPanel';
import { AgentsSection } from '../src/renderer/components/AgentsSection';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const FILES: FileDiff[] = [
  {
    path: 'a.txt', status: 'modified', additions: 2, deletions: 1,
    hunks: [{ header: '@@ -1,2 +1,3 @@', lines: [
      { type: 'ctx', oldNo: 1, newNo: 1, text: 'one' },
      { type: 'del', oldNo: 2, text: 'two' },
      { type: 'add', newNo: 2, text: 'TWO' },
      { type: 'add', newNo: 3, text: 'three' },
    ] }],
  },
  { path: 'new.md', status: 'added', additions: 1, deletions: 0, hunks: [{ header: '@@ -0,0 +1,1 @@', lines: [{ type: 'add', newNo: 1, text: '# hi' }] }] },
];

let gh = true;
const api = {
  reviewDiff: vi.fn(async () => ({ base: 'abc', baseLabel: 'main', branch: 'agent/x', files: FILES, uncommitted: 2, ghAvailable: gh })),
  reviewCommit: vi.fn(async () => {}),
  reviewPush: vi.fn(async () => {}),
  reviewOpenPr: vi.fn(async () => ({ url: 'https://github.com/o/r/pull/7' })),
  reviewDiscard: vi.fn(async () => {}),
  openExternalUrl: vi.fn(),
  selectSurface: vi.fn(async () => {}),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function snapshot(dirty: boolean): MuxStateSnapshot {
  const ws: Workspace = {
    id: 'w', title: 'agent/x', color: '#fff', cwd: 'D:\\wt', folder: 'D:\\wt',
    worktree: { repoRoot: 'D:\\repo', path: 'D:\\wt', branch: 'agent/x', baseBranch: 'main', agent: 'claude' },
    root: { kind: 'pane', id: 'p', surfaceIds: ['s'], activeSurfaceId: 's' }, focusedPaneId: 'p', zoomedPaneId: null,
    statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  return {
    workspaces: [ws],
    surfaces: { s: { id: 's', type: 'terminal', title: 's', cwd: 'D:\\wt', createdAt: 0, agent: { state: 'idle', source: 'process', since: 0, agentName: 'claude' } } },
    activeWorkspaceId: 'w',
    notifications: [],
    metadata: { w: { ports: [], git: { branch: 'agent/x', dirty, ahead: 0, behind: 0 } } },
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [],
  };
}

let root: Root | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await flush();
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null;
const click = async (el: Element | null) => {
  if (!el) throw new Error('missing element');
  await act(async () => (el as HTMLElement).click());
  await flush();
};
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  gh = true;
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot(true));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe("E1: review an agent's work", () => {
  it('lists the changed files and shows the selected one side by side', async () => {
    act(() => useMuxStore.getState().setReviewWorkspaceId('w'));
    await render(<ReviewPanel />);
    expect(api.reviewDiff).toHaveBeenCalledWith('w');
    expect($('[role="dialog"]')!.textContent).toContain('agent/x vs main');
    expect(Array.from(document.querySelectorAll('[data-review-file]')).map((f) => (f as HTMLElement).dataset.reviewFile)).toEqual(['a.txt', 'new.md']);
    const cells = (side: 'left' | 'right') =>
      Array.from(document.querySelectorAll(`[data-side="${side}"]`)).map((c) => c.textContent);
    expect(cells('left')).toEqual(['one', 'two', '']);
    expect(cells('right')).toEqual(['one', 'TWO', 'three']);
    await click($('[data-review-file="new.md"]'));
    expect(cells('right')).toEqual(['# hi']);
  });

  it('Commit with a message, then the diff is read again', async () => {
    act(() => useMuxStore.getState().setReviewWorkspaceId('w'));
    await render(<ReviewPanel />);
    expect(button('Commit')!.disabled).toBe(true);
    typeInto($<HTMLTextAreaElement>('textarea[name="commit-message"]')!, 'Agent: finish login');
    await click(button('Commit'));
    expect(api.reviewCommit).toHaveBeenCalledWith('w', 'Agent: finish login');
    expect(api.reviewDiff).toHaveBeenCalledTimes(2);
  });

  it('Push, and Open PR (only with gh) which opens the pull request', async () => {
    act(() => useMuxStore.getState().setReviewWorkspaceId('w'));
    await render(<ReviewPanel />);
    await click(button('Push'));
    expect(api.reviewPush).toHaveBeenCalledWith('w');
    await click(button('Open PR'));
    expect(api.reviewOpenPr).toHaveBeenCalledWith('w');
    expect(api.openExternalUrl).toHaveBeenCalledWith('https://github.com/o/r/pull/7');
  });

  it("Open PR is disabled without gh, and says why", async () => {
    gh = false;
    act(() => useMuxStore.getState().setReviewWorkspaceId('w'));
    await render(<ReviewPanel />);
    expect(button('Open PR')!.disabled).toBe(true);
    expect(button('Open PR')!.title).toMatch(/gh/);
  });

  it('Discard asks first', async () => {
    act(() => useMuxStore.getState().setReviewWorkspaceId('w'));
    await render(<ReviewPanel />);
    await click(button('Discard…'));
    expect(api.reviewDiscard).not.toHaveBeenCalled();
    expect($('[data-discard-confirm]')!.textContent).toContain('2 uncommitted');
    await click(button('Discard changes'));
    expect(api.reviewDiscard).toHaveBeenCalledWith('w');
  });

  it("an agent's card has a changes badge while its worktree has uncommitted changes", async () => {
    const ws = snapshot(true).workspaces[0];
    await render(<AgentsSection workspace={ws} />);
    await click($('[data-review-badge]'));
    expect(useMuxStore.getState().reviewWorkspaceId).toBe('w');
    act(() => useMuxStore.getState().setSnapshot(snapshot(false)));
    await flush();
    expect($('[data-review-badge]')).toBeNull();
  });
});
