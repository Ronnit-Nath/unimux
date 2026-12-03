// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostUpdateDialog } from '../src/renderer/components/HostUpdateDialog';
import { ExplorerPanel, forgetExplorerState } from '../src/renderer/components/ExplorerPanel';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

let statusCb: ((s: { outdated: string | null }) => void) | null = null;
const api = {
  hostStatus: vi.fn(async (): Promise<{ outdated: string | null }> => ({ outdated: 'The background host was started by an older version of Unimux.' })),
  onHostStatus: vi.fn((cb: typeof statusCb) => {
    statusCb = cb;
    return () => (statusCb = null);
  }),
  restartHost: vi.fn(async () => {}),
  listFolder: vi.fn(async (): Promise<unknown> => ({ entries: [] })),
  watchFolders: vi.fn(async () => {}),
  onFolderChanged: vi.fn(() => () => {}),
  checkAgentsInstalled: vi.fn(async () => ({})),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

let root: Root | null = null;
let host: HTMLDivElement;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const text = () => host.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
async function render() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<HostUpdateDialog />));
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.setState({ hostRestartPrompt: null });
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe('the background host runs an older build', () => {
  it('asks "Unimux was updated, restart the background host?" with Restart and Later', async () => {
    await render();
    expect(text()).toContain('Unimux was updated, restart the background host?');
    expect(text()).toContain('started by an older version');
    expect(button('Restart')).toBeTruthy();
    expect(button('Later')).toBeTruthy();
  });

  it('Restart restarts the host and closes once it is back', async () => {
    let done!: () => void;
    api.restartHost.mockImplementationOnce(() => new Promise<void>((r) => (done = r)));
    await render();
    await act(async () => button('Restart')!.click());
    expect(api.restartHost).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Restarting');
    await act(async () => {
      done();
      statusCb?.({ outdated: null });
    });
    await flush();
    expect(text()).toBe('');
  });

  it('a failed restart says why and keeps the offer', async () => {
    api.restartHost.mockRejectedValueOnce(new Error("Error invoking remote method 'host:restart': Error: The Unimux background host didn't start."));
    await render();
    await act(async () => button('Restart')!.click());
    await flush();
    expect(text()).toContain("The Unimux background host didn't start.");
    expect(button('Restart')).toBeTruthy();
  });

  it('Later dismisses it until the next attach finds the host outdated again', async () => {
    await render();
    await act(async () => button('Later')!.click());
    expect(text()).toBe('');
    expect(api.restartHost).not.toHaveBeenCalled();
    await act(async () => statusCb?.({ outdated: 'The background host was started by an older version of Unimux.' }));
    expect(text()).toContain('Unimux was updated');
  });

  it('is not shown for a host that runs the current build', async () => {
    api.hostStatus.mockResolvedValueOnce({ outdated: null });
    await render();
    expect(text()).toBe('');
  });

  it('"Restart background host" in the palette asks the same question for a current host', async () => {
    api.hostStatus.mockResolvedValueOnce({ outdated: null });
    await render();
    await act(async () => useMuxStore.getState().setHostRestartPrompt('manual'));
    expect(text()).toContain('Restart the background host?');
    expect(button('Restart')).toBeTruthy();
    expect(button('Cancel')).toBeTruthy();
  });
});

describe('after the host restarts', () => {
  it("the Explorer lists the folder again instead of keeping the old host's error", async () => {
    forgetExplorerState();
    const statusListeners: ((s: { outdated: string | null }) => void)[] = [];
    api.onHostStatus.mockImplementation((cb) => {
      statusListeners.push(cb!);
      return () => {};
    });
    api.listFolder.mockRejectedValueOnce(new Error("The background host is running an older version of Unimux and can't do this yet."));
    api.listFolder.mockResolvedValue({ entries: [{ name: 'notes.txt', rel: 'notes.txt', kind: 'file' }] });
    useMuxStore.setState({
      snapshot: {
        workspaces: [{ id: 'w', title: 'w', color: '#fff', cwd: 'D:\\x', folder: 'D:\\x', root: { kind: 'pane', id: 'p', surfaceIds: [], activeSurfaceId: '' }, focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 }],
        surfaces: {}, activeWorkspaceId: 'w', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
      },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<ExplorerPanel />));
    await flush();
    expect(text()).toContain('older version of Unimux');
    await act(async () => statusListeners.forEach((cb) => cb({ outdated: null })));
    await flush();
    expect(text()).toContain('notes.txt');
    expect(text()).not.toContain('older version');
  });
});
