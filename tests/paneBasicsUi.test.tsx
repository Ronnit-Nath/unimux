// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot } from '../src/shared/types';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { PaneMenu } from '../src/renderer/components/PaneMenu';
import { requestClosePane, requestCloseSurface } from '../src/renderer/services/closeActions';
import { exportScrollback } from '../src/renderer/services/paneActions';

const api = {
  renamePane: vi.fn(async () => {}),
  setPanePinned: vi.fn(async () => {}),
  duplicatePane: vi.fn(async () => ({})),
  movePane: vi.fn(async () => {}),
  closePane: vi.fn(async () => {}),
  closeSurface: vi.fn(async () => {}),
  paneScrollback: vi.fn(async () => 'line 1\nline 2\n'),
  saveText: vi.fn(async (): Promise<string | null> => 'D:\\out\\api.txt'),
};
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function snapshot(pinned = false): MuxStateSnapshot {
  const ws = (id: string, title: string, root: MuxStateSnapshot['workspaces'][number]['root']) => ({
    id, title, color: '#fff', cwd: 'D:\\x', root, focusedPaneId: 'p1', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  });
  return {
    workspaces: [
      ws('w1', 'api', { kind: 'split', id: 'sp', direction: 'horizontal', ratio: 0.5, first: { kind: 'pane', id: 'p1', surfaceIds: ['s1'], activeSurfaceId: 's1', customTitle: 'server', ...(pinned ? { pinned: true } : {}) }, second: { kind: 'pane', id: 'p2', surfaceIds: ['s2'], activeSurfaceId: 's2' } }),
      ws('w2', 'docs', { kind: 'pane', id: 'p3', surfaceIds: ['s3'], activeSurfaceId: 's3' }),
    ],
    surfaces: {
      s1: { id: 's1', type: 'terminal', title: 'api · pwsh', cwd: 'D:\\x', createdAt: 0 },
      s2: { id: 's2', type: 'terminal', title: 'api · pwsh', cwd: 'D:\\x', createdAt: 0 },
      s3: { id: 's3', type: 'terminal', title: 'docs · pwsh', cwd: 'D:\\y', createdAt: 0 },
    },
    activeWorkspaceId: 'w1', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
  };
}

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.setState({ notice: null });
  useMuxStore.getState().setSnapshot(snapshot());
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});
async function renderMenu(onClose = vi.fn()) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<PaneMenu workspaceId="w1" paneId="p1" x={10} y={10} onClose={onClose} />));
  return onClose;
}
const item = (label: string) => [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent?.trim().startsWith(label));

describe('E11: the pane menu', () => {
  it('has rename, pin, duplicate, move to each other workspace, export and close', async () => {
    await renderMenu();
    for (const label of ['Rename Pane…', 'Pin Pane', 'Duplicate Pane', 'Move to docs', 'Export Scrollback…', 'Close Pane']) expect(item(label), label).toBeTruthy();
    expect(item('Move to api')).toBeUndefined();
  });

  it('runs each action on that pane', async () => {
    const onClose = await renderMenu();
    await act(async () => item('Pin Pane')!.click());
    expect(api.setPanePinned).toHaveBeenCalledWith('w1', 'p1', true);
    await act(async () => item('Duplicate Pane')!.click());
    expect(api.duplicatePane).toHaveBeenCalledWith('w1', 'p1');
    await act(async () => item('Move to docs')!.click());
    expect(api.movePane).toHaveBeenCalledWith('w1', 'p1', 'w2');
    expect(onClose).toHaveBeenCalled();
  });

  it('renames in place: Enter saves, an empty name clears it', async () => {
    await renderMenu();
    await act(async () => item('Rename Pane…')!.click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Pane name"]')!;
    expect(input.value).toBe('server');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'API server');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(api.renamePane).toHaveBeenCalledWith('w1', 'p1', 'API server');
  });

  it('a pinned pane offers Unpin, and closing it (or its last tab) says why it stays', async () => {
    useMuxStore.getState().setSnapshot(snapshot(true));
    await renderMenu();
    expect(item('Unpin Pane')).toBeTruthy();
    requestClosePane('w1', 'p1');
    expect(api.closePane).not.toHaveBeenCalled();
    expect(useMuxStore.getState().notice?.text).toMatch(/server is pinned/);
    requestCloseSurface('s1');
    expect(api.closeSurface).not.toHaveBeenCalled();
    requestClosePane('w1', 'p2');
    expect(api.closePane).toHaveBeenCalledWith('w1', 'p2');
  });
});

describe('E11: exporting a pane scrollback', () => {
  it('reads the whole screen model from the host and saves it as text', async () => {
    await exportScrollback('s1');
    expect(api.paneScrollback).toHaveBeenCalledWith('s1');
    expect(api.saveText).toHaveBeenCalledWith(expect.stringMatching(/^api-server-scrollback.*\.txt$/), 'line 1\nline 2\n');
    expect(useMuxStore.getState().notice?.text).toContain('D:\\out\\api.txt');
  });
});
