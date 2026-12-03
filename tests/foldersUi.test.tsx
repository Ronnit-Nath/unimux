// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, Surface, Workspace } from '../src/shared/types';
import { FileMenu } from '../src/renderer/components/FileMenu';
import { CloseFolderDialog } from '../src/renderer/components/CloseFolderDialog';
import { Notice } from '../src/renderer/components/Notice';
import { requestCloseFolder } from '../src/renderer/services/closeActions';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const api = {
  pickFolder: vi.fn(async (): Promise<string | null> => 'D:\\code\\picked'),
  openFolder: vi.fn(async (): Promise<unknown> => ({ workspaceId: 'w2', created: true })),
  addFolderToWorkspace: vi.fn(async (): Promise<unknown> => ({ workspaceId: 'w', surfaceId: 's2' })),
  pinRecentFolder: vi.fn(async () => {}),
  removeRecentFolder: vi.fn(async () => {}),
  closeWorkspace: vi.fn(async () => {}),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function snapshot(surfaces: Record<string, Surface>): MuxStateSnapshot {
  const ws: Workspace = {
    id: 'w', title: 'app', color: '#fff', cwd: 'D:\\code\\app',
    root: { kind: 'pane', id: 'p', surfaceIds: Object.keys(surfaces), activeSurfaceId: Object.keys(surfaces)[0] },
    focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  return {
    workspaces: [ws],
    surfaces,
    activeWorkspaceId: 'w',
    notifications: [],
    metadata: {},
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [
      { path: 'D:\\code\\pinned', pinned: true, openedAt: 1 },
      { path: 'D:\\code\\recent', openedAt: 2 },
    ],
  };
}
const term = (id: string, extra: Partial<Surface> = {}): Surface => ({ id, type: 'terminal', title: id, cwd: 'D:\\code\\app', createdAt: 0, ...extra }) as Surface;

let root: Root | null = null;
async function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const item = (text: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"], button')).find((b) => b.textContent?.trim().startsWith(text)) ?? null;
const click = async (el: Element | null) => {
  if (!el) throw new Error('missing element');
  await act(async () => (el as HTMLElement).click());
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot({ s: term('s') }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('E14: File menu (title bar)', () => {
  it('Open Folder… picks a folder and opens it', async () => {
    await render(<FileMenu />);
    await click($('button[aria-label="File"]'));
    expect($('[role="menu"]')).not.toBeNull();
    expect(item('Open Folder')!.textContent).toContain('Ctrl+O');
    await click(item('Open Folder'));
    expect(api.pickFolder).toHaveBeenCalledWith('D:\\code\\app', 'Open Folder');
    expect(api.openFolder).toHaveBeenCalledWith('D:\\code\\picked');
    expect($('[role="menu"]')).toBeNull();
  });

  it('Open Recent lists pinned folders first; pin and remove act on one entry', async () => {
    await render(<FileMenu />);
    await click($('button[aria-label="File"]'));
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-recent-folder]')).map((r) => r.dataset.recentFolder);
    expect(rows).toEqual(['D:\\code\\pinned', 'D:\\code\\recent']);
    await click($('[data-recent-folder="D:\\\\code\\\\recent"] button[aria-label="Pin"]'));
    expect(api.pinRecentFolder).toHaveBeenCalledWith('D:\\code\\recent', true);
    await click($('[data-recent-folder="D:\\\\code\\\\pinned"] button[aria-label="Unpin"]'));
    expect(api.pinRecentFolder).toHaveBeenCalledWith('D:\\code\\pinned', false);
    await click($('[data-recent-folder="D:\\\\code\\\\recent"] button[aria-label="Remove from list"]'));
    expect(api.removeRecentFolder).toHaveBeenCalledWith('D:\\code\\recent');
    expect(api.openFolder).not.toHaveBeenCalled();
    await click($('[data-recent-folder="D:\\\\code\\\\recent"] [role="menuitem"]'));
    expect(api.openFolder).toHaveBeenCalledWith('D:\\code\\recent');
  });

  it('Add Folder to Workspace picks a folder and opens a shell there in this workspace', async () => {
    await render(<FileMenu />);
    await click($('button[aria-label="File"]'));
    await click(item('Add Folder to Workspace'));
    expect(api.addFolderToWorkspace).toHaveBeenCalledWith('D:\\code\\picked');
  });

  it("a folder that can't be opened says why", async () => {
    api.openFolder.mockRejectedValueOnce(new Error("Error invoking remote method 'folders:open': Error: Folder not found: D:\\code\\recent"));
    await render(<><FileMenu /><Notice /></>);
    await click($('button[aria-label="File"]'));
    await click($('[data-recent-folder="D:\\\\code\\\\recent"] [role="menuitem"]'));
    expect($('[role="status"][data-notice]')!.textContent).toContain('Folder not found: D:\\code\\recent');
  });
});

describe('E14: Close Folder', () => {
  it('closes at once when nothing runs there', async () => {
    await render(<CloseFolderDialog />);
    act(() => requestCloseFolder('w'));
    expect(api.closeWorkspace).toHaveBeenCalledWith('w');
    expect($('[role="dialog"]')).toBeNull();
  });

  it('asks first when agents (or commands) are running in the workspace', async () => {
    useMuxStore.getState().setSnapshot(
      snapshot({
        s: term('s', { agent: { state: 'running', source: 'process', since: 0, agentName: 'claude' } }),
        t: term('t', { shell: { phase: 'running', changedAt: 0 } }),
      }),
    );
    await render(<CloseFolderDialog />);
    act(() => requestCloseFolder('w'));
    expect(api.closeWorkspace).not.toHaveBeenCalled();
    expect($('[role="dialog"]')!.textContent).toContain('1 agent and 1 command');
    await click(item('Cancel'));
    expect($('[role="dialog"]')).toBeNull();
    expect(api.closeWorkspace).not.toHaveBeenCalled();
    act(() => requestCloseFolder('w'));
    await click(item('Close Folder'));
    expect(api.closeWorkspace).toHaveBeenCalledWith('w');
  });
});
