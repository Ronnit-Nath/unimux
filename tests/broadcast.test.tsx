// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildShortcutMap, matchAppShortcut, findConflicts } from '../src/shared/shortcuts';
import { ShortcutRouter } from '../electron/main/shortcutRouter';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, Surface } from '../src/shared/types';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { routeTerminalInput, startBroadcastChoice, startBroadcast, stopBroadcast, toggleBroadcastSurface } from '../src/renderer/services/broadcast';
import { BroadcastBanner, BroadcastToggle } from '../src/renderer/components/BroadcastBanner';

const api = { ptyWrite: vi.fn(), setBroadcastActive: vi.fn() };
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

const term = (id: string): Surface => ({ id, type: 'terminal', title: id, cwd: 'C:\\', createdAt: 0 });
function snapshot(ids: string[]): MuxStateSnapshot {
  return {
    workspaces: [{ id: 'w', title: 'w', color: '#fff', cwd: 'C:\\', root: { kind: 'pane', id: 'p', surfaceIds: ids, activeSurfaceId: ids[0] }, focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 }],
    surfaces: Object.fromEntries(ids.map((id) => [id, term(id)])),
    activeWorkspaceId: 'w', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
  };
}
const esc = { key: 'Escape', code: 'Escape', ctrl: false, shift: false, alt: false };

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.setState({ broadcast: null, notice: null });
  useMuxStore.getState().setSnapshot(snapshot(['a', 'b', 'c']));
});

describe('E7: Esc stops broadcast input, and only then', () => {
  it('is an app shortcut only while broadcast is on', () => {
    expect(matchAppShortcut(buildShortcutMap({}), esc)).toBeNull();
    expect(matchAppShortcut(buildShortcutMap({}, { broadcast: true }), esc)?.action).toBe('stop-broadcast');
  });

  it("main's intercept follows the same mode", () => {
    const r = new ShortcutRouter();
    expect(r.route({ ...esc, type: 'keyDown' })).toBeNull();
    r.setBroadcast(true);
    expect(r.route({ ...esc, type: 'keyDown' })).toBe('stop-broadcast');
    r.setBroadcast(false);
    expect(r.route({ ...esc, type: 'keyDown' })).toBeNull();
  });

  it('never shows as a conflict with other keys', () => {
    expect(findConflicts({}).some((c) => c.chord === 'escape')).toBe(false);
  });
});

describe('E7: choosing panes and typing into all of them', () => {
  it('starts with the focused pane chosen, needs two to start, and tells main', () => {
    startBroadcastChoice('a');
    expect(useMuxStore.getState().broadcast).toEqual({ phase: 'choosing', surfaceIds: ['a'] });
    expect(startBroadcast()).toBe(false);
    toggleBroadcastSurface('b');
    expect(startBroadcast()).toBe(true);
    expect(useMuxStore.getState().broadcast).toEqual({ phase: 'on', surfaceIds: ['a', 'b'] });
    expect(api.setBroadcastActive).toHaveBeenLastCalledWith(true);
    stopBroadcast();
    expect(useMuxStore.getState().broadcast).toBeNull();
    expect(api.setBroadcastActive).toHaveBeenLastCalledWith(false);
  });

  it('input in a chosen pane goes to every chosen pane, and never to one that was not chosen', () => {
    startBroadcastChoice('a');
    toggleBroadcastSurface('b');
    startBroadcast();
    routeTerminalInput('a', 'ls\r');
    expect(api.ptyWrite.mock.calls).toEqual([['a', 'ls\r'], ['b', 'ls\r']]);
    api.ptyWrite.mockClear();
    routeTerminalInput('c', 'x');
    expect(api.ptyWrite.mock.calls).toEqual([['c', 'x']]);
  });

  it('while still choosing, input stays in its own pane', () => {
    startBroadcastChoice('a');
    toggleBroadcastSurface('b');
    routeTerminalInput('a', 'x');
    expect(api.ptyWrite.mock.calls).toEqual([['a', 'x']]);
  });

  it('a chosen pane that closes drops out; with fewer than two left it stops', () => {
    startBroadcastChoice('a');
    toggleBroadcastSurface('b');
    toggleBroadcastSurface('c');
    startBroadcast();
    useMuxStore.getState().setSnapshot(snapshot(['a', 'b']));
    expect(useMuxStore.getState().broadcast?.surfaceIds).toEqual(['a', 'b']);
    useMuxStore.getState().setSnapshot(snapshot(['a']));
    expect(useMuxStore.getState().broadcast).toBeNull();
    expect(api.setBroadcastActive).toHaveBeenLastCalledWith(false);
  });
});

let root: Root | null = null;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});
async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);

describe('E7: the banner and the pane toggle', () => {
  it('guides the choice, then says how many panes get the input and how to stop', async () => {
    await render(<BroadcastBanner />);
    expect(host.textContent).toBe('');
    await act(async () => startBroadcastChoice('a'));
    expect(host.textContent).toContain('1 pane chosen');
    expect(button('Start')!.disabled).toBe(true);
    await act(async () => toggleBroadcastSurface('b'));
    await act(async () => button('Start')!.click());
    expect(host.textContent).toMatch(/Broadcasting to 2 panes/);
    expect(host.textContent).toMatch(/Esc/);
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    await act(async () => button('Stop')!.click());
    expect(useMuxStore.getState().broadcast).toBeNull();
  });

  it('a pane header toggle while choosing, a badge while on', async () => {
    await render(<BroadcastToggle surfaceId="b" />);
    expect(host.textContent).toBe('');
    await act(async () => startBroadcastChoice('a'));
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    await act(async () => box.click());
    expect(useMuxStore.getState().broadcast?.surfaceIds).toEqual(['a', 'b']);
    await act(async () => startBroadcast());
    expect(host.querySelector('input')).toBeNull();
    expect(host.textContent).toContain('Broadcast');
  });
});
