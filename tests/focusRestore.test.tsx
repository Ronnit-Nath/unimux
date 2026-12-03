// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, TerminalSurface, Workspace } from '../src/shared/types';

// browserBridge subscribes when it's imported, before beforeAll runs.
vi.hoisted(() => {
  (window as unknown as { unimux: unknown }).unimux = {
    selectSurface: async () => {},
    onBrowserBridgeRequest: () => () => {},
  };
});

const focusCalls: string[] = [];
vi.mock('../src/renderer/services/terminalRegistry', () => ({
  terminalRegistry: { focus: (id: string) => focusCalls.push(id) },
}));
// The real terminal needs xterm; this stand-in shows what PaneView hands it.
vi.mock('../src/renderer/components/TerminalSurface', () => ({
  TerminalSurfaceView: (p: { surface: { id: string }; isFocused: boolean }) => (
    <div data-term={p.surface.id} data-focused={String(p.isFocused)} />
  ),
}));

import { WorkspaceView } from '../src/renderer/components/WorkspaceView';
import { useRestoreTerminalFocus } from '../src/renderer/hooks/useRestoreTerminalFocus';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const term = (id: string): TerminalSurface => ({ id, type: 'terminal', title: id, cwd: 'C:\\', createdAt: 0 });
function ws(id: string, sid: string): Workspace {
  return {
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: [sid], activeSurfaceId: sid },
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
function snapshot(active: string): MuxStateSnapshot {
  return {
    workspaces: [ws('a', 'sa'), ws('b', 'sb')],
    surfaces: { sa: term('sa'), sb: term('sb') },
    activeWorkspaceId: active,
    notifications: [],
    metadata: {},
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
const flushFrames = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  focusCalls.length = 0;
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot('a'));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('keyboard focus follows the pane you jump to', () => {
  it("only the active workspace's focused pane counts as focused, so a workspace that becomes active takes the focus", () => {
    const Views: React.FC = () => {
      const snap = useMuxStore((s) => s.snapshot)!;
      return (
        <>
          {snap.workspaces.map((w) => (
            <WorkspaceView key={w.id} workspace={w} isActiveWorkspace={w.id === snap.activeWorkspaceId} />
          ))}
        </>
      );
    };
    render(<Views />);
    const focused = (sid: string) => document.querySelector(`[data-term="${sid}"]`)!.getAttribute('data-focused');
    expect(focused('sa')).toBe('true');
    // b's pane is b's focusedPaneId, but b isn't shown.
    expect(focused('sb')).toBe('false');
    act(() => useMuxStore.getState().setSnapshot(snapshot('b')));
    expect(focused('sb')).toBe('true');
    expect(focused('sa')).toBe('false');
  });

  it("closing a dialog that left the focus nowhere gives it back to the active pane's terminal", async () => {
    const Host: React.FC = () => {
      useRestoreTerminalFocus();
      return null;
    };
    render(<Host />);
    act(() => useMuxStore.getState().setFleetOpen(true));
    await flushFrames();
    expect(focusCalls).toEqual([]);
    act(() => useMuxStore.getState().setFleetOpen(false));
    await flushFrames();
    expect(focusCalls).toEqual(['sa']);

    // Every dialog, including the worktree close dialog.
    act(() => useMuxStore.getState().setCloseWorktreeId('a'));
    act(() => useMuxStore.getState().setCloseWorktreeId(null));
    await flushFrames();
    expect(focusCalls).toEqual(['sa', 'sa']);
  });

  it('leaves the focus alone when something already has it (a dialog opened another, or a field got it)', async () => {
    const Host: React.FC = () => {
      useRestoreTerminalFocus();
      return <input data-other />;
    };
    render(<Host />);
    act(() => useMuxStore.getState().setCommandPaletteOpen(true));
    // The palette opens Settings: one dialog follows another, nothing to restore.
    act(() => useMuxStore.getState().setSettingsOpen(true));
    await flushFrames();
    expect(focusCalls).toEqual([]);
    act(() => useMuxStore.getState().setSettingsOpen(false));
    document.querySelector<HTMLInputElement>('[data-other]')!.focus();
    await flushFrames();
    expect(focusCalls).toEqual([]);
  });
});
