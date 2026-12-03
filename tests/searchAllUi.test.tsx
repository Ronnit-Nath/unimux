// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';

const { reveal, focus, whenReady } = vi.hoisted(() => ({
  reveal: vi.fn((..._args: unknown[]) => true),
  focus: vi.fn(),
  whenReady: vi.fn(async (..._args: unknown[]) => true),
}));
vi.mock('../src/renderer/services/terminalRegistry', () => ({ terminalRegistry: { revealMatch: reveal, focus, whenReady } }));

import { SearchAllPanel } from '../src/renderer/components/SearchAllPanel';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const api = {
  searchAll: vi.fn(async () => [
    {
      workspaceId: 'w1', paneId: 'p1', surfaceId: 'a', total: 2,
      matches: [
        { line: 9, col: 0, length: 5, fromEnd: 0, lineFromEnd: 0, matchText: 'error', lineText: 'error again', text: 'error again', excerptCol: 0 },
        { line: 3, col: 7, length: 5, fromEnd: 1, lineFromEnd: 6, matchText: 'error', lineText: 'build: error TS2322', text: 'build: error TS2322', excerptCol: 7 },
      ],
    },
    { workspaceId: 'w2', paneId: 'p2', surfaceId: 'c', total: 1, matches: [{ line: 0, col: 0, length: 5, fromEnd: 0, lineFromEnd: 1, matchText: 'Error', lineText: 'Error: boom', text: 'Error: boom', excerptCol: 0 }] },
  ]),
  selectSurface: vi.fn(async () => {}),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

const ws = (id: string, title: string, sid: string): Workspace => ({
  id, title, color: '#fff', cwd: '',
  root: { kind: 'pane', id: `p_${id}`, surfaceIds: [sid], activeSurfaceId: sid }, focusedPaneId: `p_${id}`, zoomedPaneId: null,
  statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
});
function snapshot(): MuxStateSnapshot {
  return {
    workspaces: [ws('w1', 'api', 'a'), ws('w2', 'agents', 'c')],
    surfaces: {
      a: { id: 'a', type: 'terminal', title: 'server · pwsh', cwd: '', createdAt: 0 },
      c: { id: 'c', type: 'terminal', title: 'claude · pwsh', cwd: '', createdAt: 0 },
    },
    activeWorkspaceId: 'w1',
    notifications: [],
    metadata: {},
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [],
  };
}

let root: Root | null = null;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function render() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SearchAllPanel />));
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
function typeQuery(value: string) {
  const input = $<HTMLInputElement>('input[name="search-all"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = (k: string) =>
  act(async () => {
    $('input[name="search-all"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });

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

describe('E5: search all panes', () => {
  it('searches as you type (once, after a pause) and groups results by pane', async () => {
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    typeQuery('e');
    typeQuery('er');
    typeQuery('error');
    await wait(300);
    expect(api.searchAll).toHaveBeenCalledTimes(1);
    expect(api.searchAll).toHaveBeenCalledWith('error', { caseSensitive: false, regex: false });
    const groups = Array.from(document.querySelectorAll('[data-search-group]')).map((g) => g.textContent);
    expect(groups[0]).toContain('api / server · pwsh');
    expect(groups[1]).toContain('agents / claude · pwsh');
    expect(document.querySelectorAll('[data-search-hit]')).toHaveLength(3);
    expect($('[data-search-summary]')!.textContent).toContain('3 matches in 2 panes');
    // The match is highlighted.
    expect($('[data-search-hit] mark')!.textContent).toBe('error');
  });

  it('Enter jumps to the selected match: selects the pane and scrolls to it', async () => {
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    typeQuery('error');
    await wait(300);
    await key('ArrowDown');
    await key('Enter');
    await wait(100);
    expect(api.selectSurface).toHaveBeenCalledWith('a');
    // After the pane has attached and replayed its output.
    expect(whenReady).toHaveBeenCalledWith('a', expect.any(Number));
    expect(reveal).toHaveBeenCalledWith('a', expect.objectContaining({ lineFromEnd: 6, col: 7, matchText: 'error', lineText: 'build: error TS2322' }));
    expect(useMuxStore.getState().searchAllOpen).toBe(false);
  });

  it("the jump uses the shown results' own match, even when the query changed since", async () => {
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    typeQuery('error');
    await wait(300);
    typeQuery('errorx'); // not searched yet
    await key('Enter');
    await wait(100);
    expect(reveal).toHaveBeenCalledWith('a', expect.objectContaining({ matchText: 'error', lineFromEnd: 0 }));
  });

  it('a failed search clears the results, so nothing stale can be picked', async () => {
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    typeQuery('error');
    await wait(300);
    api.searchAll.mockRejectedValueOnce(new Error("Error invoking remote method 'search:all': Error: Invalid regular expression: /foo(/: Unterminated group"));
    typeQuery('foo(');
    await wait(300);
    expect(document.querySelectorAll('[data-search-hit]')).toHaveLength(0);
    expect($('[data-search-summary]')!.textContent).toContain('Invalid regular expression');
    await key('Enter');
    await wait(100);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("says so when the line isn't in the pane's scrollback any more", async () => {
    reveal.mockReturnValueOnce(false);
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    typeQuery('error');
    await wait(300);
    await key('Enter');
    await wait(100);
    expect(useMuxStore.getState().notice?.text).toMatch(/isn't in .* scrollback/);
  });

  it('other dialogs close it (no stacked modals)', () => {
    for (const open of [
      () => useMuxStore.getState().setFleetOpen(true),
      () => useMuxStore.getState().setCommandPaletteOpen(true),
      () => useMuxStore.getState().setNotificationsOpen(true),
      () => useMuxStore.getState().setSettingsOpen(true),
      () => useMuxStore.getState().setShortcutsOpen(true),
      () => useMuxStore.getState().setNewAgentOpen(true),
    ]) {
      act(() => useMuxStore.getState().setSearchAllOpen(true));
      act(open);
      expect(useMuxStore.getState().searchAllOpen).toBe(false);
    }
  });

  it('case and regex toggles are passed on', async () => {
    act(() => useMuxStore.getState().setSearchAllOpen(true));
    await render();
    act(() => ($('input[name="search-case"]') as HTMLInputElement).click());
    act(() => ($('input[name="search-regex"]') as HTMLInputElement).click());
    typeQuery('err\\w+');
    await wait(300);
    expect(api.searchAll).toHaveBeenLastCalledWith('err\\w+', { caseSensitive: true, regex: true });
  });
});
