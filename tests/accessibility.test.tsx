// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { announcementsFor } from '../src/shared/announcements';
import { buildShortcutMap, matchAppShortcut } from '../src/shared/shortcuts';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { AgentStatus, MuxStateSnapshot, Surface } from '../src/shared/types';

const h = vi.hoisted(() => {
  const api = new Proxy({} as Record<string, unknown>, {
    get: (_t, prop: string) => {
      if (prop.startsWith('on')) return () => () => {};
      if (prop in calls) return calls[prop];
      return async () => undefined;
    },
  });
  const calls: Record<string, ReturnType<typeof vi.fn>> = {};
  (window as unknown as { unimux: unknown }).unimux = api;
  return { calls };
});
h.calls.selectWorkspace = vi.fn(async () => {});
h.calls.selectSurface = vi.fn(async () => {});

vi.mock('../src/renderer/services/terminalRegistry', () => ({
  terminalRegistry: new Proxy({}, { get: () => () => undefined }),
}));
vi.mock('../src/renderer/components/TerminalSurface', () => ({ TerminalSurfaceView: () => <div data-term="1" /> }));

import { App } from '../src/renderer/App';
import { Announcer } from '../src/renderer/components/Announcer';
import { Modal } from '../src/renderer/components/Modal';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { cycleRegion, REGIONS } from '../src/renderer/services/regions';
import { effectiveCursorBlink, reducedMotion } from '../src/renderer/services/motion';

const st = (state: AgentStatus['state'], extra: Partial<AgentStatus> = {}): AgentStatus => ({ state, source: 'prompt', since: 0, agentName: 'claude', ...extra });
function snapshot(agents: Record<string, AgentStatus | undefined> = {}): MuxStateSnapshot {
  const term = (id: string, title: string): Surface => ({ id, type: 'terminal', title, cwd: 'D:\\x', createdAt: 0, ...(agents[id] ? { agent: agents[id] } : {}) });
  return {
    workspaces: [
      { id: 'w1', title: 'api-refactor', color: '#5ea1ff', cwd: 'D:\\x', root: { kind: 'split', id: 'sp', direction: 'horizontal', ratio: 0.5, first: { kind: 'pane', id: 'p1', surfaceIds: ['s1', 's3'], activeSurfaceId: 's1' }, second: { kind: 'pane', id: 'p2', surfaceIds: ['s2'], activeSurfaceId: 's2', customTitle: 'tests' } }, focusedPaneId: 'p1', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 },
      { id: 'w2', title: 'docs', color: '#22c55e', cwd: 'D:\\y', root: { kind: 'pane', id: 'p3', surfaceIds: ['s4'], activeSurfaceId: 's4' }, focusedPaneId: 'p3', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 },
    ],
    surfaces: { s1: term('s1', 'x · pwsh'), s2: term('s2', 'x · pwsh'), s3: term('s3', 'y · pwsh'), s4: term('s4', 'docs · pwsh') },
    activeWorkspaceId: 'w1', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
  };
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.setState({ snapshot: null });
  useMuxStore.getState().closeAllOverlays();
});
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

describe('E12: screen reader announcements', () => {
  it('says when an agent starts waiting, hits an error or finishes', () => {
    expect(announcementsFor(snapshot({ s1: st('running') }), snapshot({ s1: st('waiting', { message: 'apply edit?' }) }))).toEqual([
      { text: 'api-refactor is waiting: apply edit?', urgent: true },
    ]);
    expect(announcementsFor(snapshot({ s2: st('running') }), snapshot({ s2: st('error', { message: 'npm test failed' }) }))).toEqual([
      { text: 'api-refactor, tests: error: npm test failed', urgent: true },
    ]);
    expect(announcementsFor(snapshot({ s1: st('running') }), snapshot({ s1: st('idle') }))).toEqual([{ text: 'api-refactor: claude finished', urgent: false }]);
    expect(announcementsFor(snapshot({ s1: st('waiting') }), snapshot({ s1: st('waiting', { message: 'still' }) }))).toEqual([]);
    expect(announcementsFor(null, snapshot({ s1: st('waiting') }))).toEqual([]);
  });

  it('puts them in live regions (urgent ones assertive), unless turned off', async () => {
    useMuxStore.getState().setSnapshot(snapshot({ s1: st('running') }));
    await render(<Announcer />);
    const polite = host.querySelector('[aria-live="polite"]')!;
    const assertive = host.querySelector('[aria-live="assertive"]')!;
    expect(polite).toBeTruthy();
    await act(async () => useMuxStore.getState().setSnapshot(snapshot({ s1: st('waiting', { message: 'apply edit?' }) })));
    expect(assertive.textContent).toBe('api-refactor is waiting: apply edit?');
    await act(async () => useMuxStore.getState().setSnapshot(snapshot({ s1: st('idle') })));
    expect(polite.textContent).toBe('api-refactor: claude finished');
    const off = snapshot({ s1: st('running') });
    off.settings = { ...off.settings, announceStates: false };
    await act(async () => useMuxStore.getState().setSnapshot(off));
    const offWaiting = snapshot({ s1: st('waiting', { message: 'x' }) });
    offWaiting.settings = off.settings;
    await act(async () => useMuxStore.getState().setSnapshot(offWaiting));
    expect(assertive.textContent).not.toBe('api-refactor is waiting: x');
  });
});

describe('E12: dialogs keep the keyboard', () => {
  it('Tab and Shift+Tab stay inside, and closing gives focus back to what had it', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    await render(
      <Modal title="Test" onClose={onClose}>
        <input aria-label="first" data-autofocus />
        <button type="button">last</button>
      </Modal>,
    );
    const first = host.querySelector<HTMLInputElement>('input')!;
    const last = [...host.querySelectorAll('button')].find((b) => b.textContent === 'last')!;
    const closeBtn = host.querySelector<HTMLButtonElement>('[data-modal-close]')!;
    expect(document.activeElement).toBe(first);
    last.focus();
    await act(async () => last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(closeBtn);
    await act(async () => closeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(last);
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe('E12: the whole window from the keyboard', () => {
  it('workspaces are focusable buttons: arrows move between them, Enter switches', async () => {
    h.calls.getInitialState = vi.fn(async () => snapshot());
    await render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const cards = [...host.querySelectorAll<HTMLElement>('[data-workspace-card]')];
    expect(cards).toHaveLength(2);
    expect(cards[0].tabIndex).toBe(0);
    expect(cards[0].getAttribute('aria-current')).toBe('true');
    expect(cards[1].getAttribute('aria-label')).toMatch(/docs/);
    cards[0].focus();
    await act(async () => cards[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(document.activeElement).toBe(cards[1]);
    await act(async () => cards[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(h.calls.selectWorkspace).toHaveBeenCalledWith('w2');
  });

  it("a pane's tabs are a tab list: arrows pick the next tab", async () => {
    h.calls.getInitialState = vi.fn(async () => snapshot());
    await render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const lists = [...host.querySelectorAll<HTMLElement>('[role="tablist"][aria-label^="Tabs"]')];
    expect(lists.length).toBeGreaterThan(0);
    const tabs = [...lists[0].querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs[0].tabIndex).toBe(0);
    expect(tabs[1].tabIndex).toBe(-1);
    await act(async () => tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(h.calls.selectSurface).toHaveBeenCalledWith('s3');
  });

  it('every button has a name a screen reader can say', async () => {
    h.calls.getInitialState = vi.fn(async () => snapshot());
    await render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const unnamed = [...host.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"]')].filter(
      (b) => !(b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent?.trim()),
    );
    expect(unnamed.map((b) => b.outerHTML.slice(0, 120))).toEqual([]);
  });

  it('F6 / Shift+F6 move between the title bar, sidebar, panes and status bar', async () => {
    const map = buildShortcutMap({});
    expect(matchAppShortcut(map, { key: 'F6', code: 'F6', ctrl: false, alt: false, shift: false })?.action).toBe('focus-next-region');
    expect(matchAppShortcut(map, { key: 'F6', code: 'F6', ctrl: false, alt: false, shift: true })?.action).toBe('focus-prev-region');
    h.calls.getInitialState = vi.fn(async () => snapshot());
    await render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    for (const r of REGIONS) expect(host.querySelector(`[data-region="${r}"]`), r).toBeTruthy();
    host.querySelector<HTMLElement>('[data-region="sidebar"] [data-workspace-card]')!.focus();
    expect(cycleRegion(1)).toBe('panes');
    expect(cycleRegion(-1)).toBe('sidebar');
    // The sidebar's landing spot is the active workspace (not the Workspaces/Explorer tab).
    expect(document.activeElement?.getAttribute('data-workspace-card')).toBe('w1');
    expect(cycleRegion(1)).toBe('panes');
    expect(cycleRegion(1)).toBe('statusbar');
    expect(cycleRegion(1)).toBe('titlebar');
    expect(cycleRegion(-1)).toBe('statusbar');
  });
});

describe('E12: reduced motion', () => {
  it('follows Windows (prefers-reduced-motion) or the setting, and stops the cursor blinking', () => {
    expect(reducedMotion(false, false)).toBe(false);
    expect(reducedMotion(true, false)).toBe(true);
    expect(reducedMotion(false, true)).toBe(true);
    expect(effectiveCursorBlink({ ...DEFAULT_SETTINGS, cursorBlink: true }, true)).toBe(false);
    expect(effectiveCursorBlink({ ...DEFAULT_SETTINGS, cursorBlink: true }, false)).toBe(true);
  });

  it('stops every animation and transition when on', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'global.css'), 'utf8');
    expect(css).toMatch(/\[data-reduce-motion="on"\][^{]*\*[^{]*\{[^}]*animation:\s*none\s*!important[^}]*transition:\s*none\s*!important/);
  });

  it('the window marks itself when the setting is on', async () => {
    const s = snapshot();
    s.settings = { ...s.settings, reduceMotion: true };
    h.calls.getInitialState = vi.fn(async () => s);
    await render(<App />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.documentElement.dataset.reduceMotion).toBe('on');
  });
});
