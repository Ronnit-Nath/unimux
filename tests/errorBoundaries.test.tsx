// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, TerminalSurface, Workspace } from '../src/shared/types';

/**
 * A crash in one panel (Settings, the Explorer, a pane, the sidebar, any dialog) shows an
 * error card with "Reload this panel" and the error text in that panel's place, and goes to
 * main.log; the rest of the window keeps working. Each panel below is a stand-in that throws
 * while its name is in `h.crash`.
 */
const h = vi.hoisted(() => {
  const crash = new Set<string>();
  const boom = (name: string) => {
    if (crash.has(name)) throw new Error(`${name} exploded`);
  };
  const logRendererError = { calls: [] as unknown[] };
  // browserBridge subscribes when it's imported, before beforeAll runs.
  const api = new Proxy({} as Record<string, unknown>, {
    get: (_t, prop: string) => {
      if (prop === 'logRendererError') return (r: unknown) => logRendererError.calls.push(r);
      if (prop === 'getInitialState') return async () => (globalThis as { __snap?: unknown }).__snap;
      if (prop.startsWith('on')) return () => () => {};
      return async () => undefined;
    },
  });
  (window as unknown as { unimux: unknown }).unimux = api;
  // Every dialog: renders "<name> ok", and throws while crashing (like a crash on mount).
  const dialog = (name: string) => () => {
    boom(name);
    return `${name} ok`;
  };
  return { crash, boom, dialog, log: logRendererError };
});

vi.mock('../src/renderer/services/terminalRegistry', () => ({
  terminalRegistry: new Proxy({}, { get: () => () => undefined }),
}));
vi.mock('../src/renderer/components/TerminalSurface', () => ({
  TerminalSurfaceView: (p: { surface: { id: string } }) => {
    h.boom(`term:${p.surface.id}`);
    return <div data-term={p.surface.id} />;
  },
}));
vi.mock('../src/renderer/components/AgentsSection', () => ({
  AgentsSection: () => {
    h.boom('Sidebar');
    return null;
  },
  KeysSection: () => null,
}));
vi.mock('../src/renderer/components/ExplorerPanel', () => ({
  ExplorerPanel: () => {
    h.boom('Explorer');
    return <div>explorer ok</div>;
  },
}));
vi.mock('../src/renderer/components/SettingsModal', () => ({ SettingsModal: h.dialog('Settings') }));
vi.mock('../src/renderer/components/CommandPalette', () => ({ CommandPalette: h.dialog('Command palette') }));
vi.mock('../src/renderer/components/NotificationDrawer', () => ({ NotificationDrawer: h.dialog('Notifications') }));
vi.mock('../src/renderer/components/ShortcutsModal', () => ({ ShortcutsModal: h.dialog('Keyboard shortcuts') }));
vi.mock('../src/renderer/components/NewAgentDialog', () => ({ NewAgentDialog: h.dialog('New agent') }));
vi.mock('../src/renderer/components/FleetView', () => ({ FleetView: h.dialog('Fleet view') }));
vi.mock('../src/renderer/components/WorktreeCloseDialog', () => ({ WorktreeCloseDialog: h.dialog('Close worktree') }));
vi.mock('../src/renderer/components/CloseFolderDialog', () => ({ CloseFolderDialog: h.dialog('Close folder') }));
vi.mock('../src/renderer/components/ReviewPanel', () => ({ ReviewPanel: h.dialog('Review') }));
vi.mock('../src/renderer/components/QuickReply', () => ({ QuickReply: h.dialog('Quick reply') }));
vi.mock('../src/renderer/components/SearchAllPanel', () => ({ SearchAllPanel: h.dialog('Search everywhere') }));
vi.mock('../src/renderer/components/Notice', () => ({ Notice: h.dialog('Notice') }));

import { App } from '../src/renderer/App';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { RendererErrorLog } from '../electron/main/fileLog';
import { validateIpcArgs } from '../electron/main/security';

const term = (id: string): TerminalSurface => ({ id, type: 'terminal', title: id, cwd: 'C:\\', createdAt: 0 });
function snapshot(): MuxStateSnapshot {
  const ws: Workspace = {
    id: 'w1', title: 'w1', color: '#fff', cwd: 'C:\\', folder: 'C:\\',
    root: {
      kind: 'split', id: 'sp', direction: 'horizontal', ratio: 0.5,
      first: { kind: 'pane', id: 'p1', surfaceIds: ['s1'], activeSurfaceId: 's1' },
      second: { kind: 'pane', id: 'p2', surfaceIds: ['s2'], activeSurfaceId: 's2' },
    },
    focusedPaneId: 'p1', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  return {
    workspaces: [ws], surfaces: { s1: term('s1'), s2: term('s2') }, activeWorkspaceId: 'w1',
    notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: 'pipe', recentFolders: [],
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const text = () => host!.textContent ?? '';
const cards = () => [...host!.querySelectorAll('[role="alert"]')].map((e) => e.getAttribute('aria-label'));
function button(label: string): HTMLButtonElement {
  const b = [...host!.querySelectorAll('button')].find((x) => x.textContent === label);
  if (!b) throw new Error(`no button ${label}`);
  return b;
}
const click = (label: string) => act(async () => button(label).click());

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  h.crash.clear();
  h.log.calls.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useMuxStore.setState({ snapshot: null, sidebarView: 'workspaces', notice: null });
  useMuxStore.getState().closeAllOverlays();
  (globalThis as { __snap?: unknown }).__snap = snapshot();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<App />));
  await flush();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});

describe('error boundaries', () => {
  it('a crash in Settings shows its card with the error, logs it, and leaves the window working', async () => {
    h.crash.add('Settings');
    await act(async () => useMuxStore.getState().setSettingsOpen(true));
    expect(cards()).toEqual(['Settings stopped working']);
    expect(text()).toContain('Settings exploded');
    expect(button('Reload this panel')).toBeTruthy();
    // The rest of the window is still there.
    expect(host!.querySelectorAll('[data-term]').length).toBe(2);
    expect(text()).toContain('Command Palette');
    expect(h.log.calls).toContainEqual(
      expect.objectContaining({ source: 'Settings', message: 'Settings exploded', componentStack: expect.any(String) }),
    );

    // Reload while it still crashes: the card again. Once fixed, the panel itself.
    await click('Reload this panel');
    expect(cards()).toEqual(['Settings stopped working']);
    h.crash.delete('Settings');
    await click('Reload this panel');
    expect(cards()).toEqual([]);
    expect(text()).toContain('Settings ok');
  });

  it("a dialog's card closes the dialog, and the next open starts over", async () => {
    h.crash.add('Settings');
    await act(async () => useMuxStore.getState().setSettingsOpen(true));
    await click('Close');
    expect(useMuxStore.getState().settingsOpen).toBe(false);
    h.crash.delete('Settings');
    await act(async () => useMuxStore.getState().setSettingsOpen(true));
    expect(cards()).toEqual([]);
    expect(text()).toContain('Settings ok');
  });

  it.each<[string, () => void]>([
    ['Command palette', () => useMuxStore.getState().setCommandPaletteOpen(true)],
    ['Notifications', () => useMuxStore.getState().setNotificationsOpen(true)],
    ['Keyboard shortcuts', () => useMuxStore.getState().setShortcutsOpen(true)],
    ['New agent', () => useMuxStore.getState().setNewAgentOpen(true)],
    ['Fleet view', () => useMuxStore.getState().setFleetOpen(true)],
    ['Close worktree', () => useMuxStore.getState().setCloseWorktreeId('w1')],
    ['Close folder', () => useMuxStore.getState().setCloseFolderId('w1')],
    ['Review', () => useMuxStore.getState().setReviewWorkspaceId('w1')],
    ['Quick reply', () => useMuxStore.getState().setQuickReplySurfaceId('s1')],
    ['Search everywhere', () => useMuxStore.getState().setSearchAllOpen(true)],
    ['Notice', () => useMuxStore.getState().showNotice('hello')],
  ])('the %s dialog has its own boundary', async (name, open) => {
    h.crash.add(name);
    await act(async () => open());
    expect(cards()).toEqual([`${name} stopped working`]);
    expect(host!.querySelectorAll('[data-term]').length).toBe(2);
  });

  it('a crash in the Explorer shows its card in the sidebar', async () => {
    h.crash.add('Explorer');
    await act(async () => useMuxStore.getState().setSidebarView('explorer'));
    expect(cards()).toEqual(['Explorer stopped working']);
    expect(host!.querySelector('aside, [class*="sidebar"]')?.textContent ?? text()).toContain('Explorer exploded');
    expect(host!.querySelectorAll('[data-term]').length).toBe(2);
    h.crash.delete('Explorer');
    await click('Reload this panel');
    expect(text()).toContain('explorer ok');
  });

  it('a crash in the sidebar shows its card and keeps the panes', async () => {
    h.crash.add('Sidebar');
    await act(async () => useMuxStore.getState().setSnapshot({ ...snapshot(), activeWorkspaceId: 'w1' }));
    expect(cards()).toEqual(['Sidebar stopped working']);
    expect(host!.querySelectorAll('[data-term]').length).toBe(2);
  });

  it('a crash in one pane shows its card and keeps the other pane', async () => {
    h.crash.add('term:s2');
    await act(async () => useMuxStore.getState().setSnapshot(snapshot()));
    expect(cards()).toEqual(['Pane stopped working']);
    expect([...host!.querySelectorAll('[data-term]')].map((e) => e.getAttribute('data-term'))).toEqual(['s1']);
    expect(text()).toContain('term:s2 exploded');
  });
});

describe('main.log for renderer errors', () => {
  it('writes the panel, message, stack and component stack', () => {
    const lines: string[] = [];
    new RendererErrorLog((m) => lines.push(m)).report({
      source: 'Settings',
      message: "Cannot read properties of undefined (reading 'map')",
      stack: 'TypeError: x\n    at useInstalledAgents (a.js:1:2)',
      componentStack: '\n    at AgentListEditor\n    at SettingsModal',
    });
    expect(lines[0]).toBe(
      "renderer error in Settings: Cannot read properties of undefined (reading 'map')\n" +
        '  TypeError: x\n  at useInstalledAgents (a.js:1:2)\n  component stack:\n    at AgentListEditor\n    at SettingsModal',
    );
  });

  it('logs at most `limit` a minute, then says how many it left out', () => {
    let t = 0;
    const lines: string[] = [];
    const log = new RendererErrorLog((m) => lines.push(m), 2, () => t);
    for (let i = 0; i < 5; i++) log.report({ source: 'Pane', message: `e${i}` });
    expect(lines).toHaveLength(2);
    t = 60_000;
    log.report({ source: 'Pane', message: 'later' });
    expect(lines.slice(2)).toEqual(['renderer: 3 more error(s) not logged', 'renderer error in Pane: later']);
  });

  it('main accepts a report only in its expected shape', () => {
    expect(validateIpcArgs('sys:log-error', [{ source: 'Settings', message: 'x', componentStack: 'y' }])).toBe(true);
    expect(validateIpcArgs('sys:log-error', [{ source: 'Settings' }])).toBe(false);
    expect(validateIpcArgs('sys:log-error', [{ source: 'S', message: 'x', extra: 1 }])).toBe(false);
    expect(validateIpcArgs('sys:log-error', [{ source: 'S', message: 'x'.repeat(5000) }])).toBe(false);
  });
});
