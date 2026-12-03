// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, PaneState, TerminalSurface, Workspace } from '../src/shared/types';
import { FleetView } from '../src/renderer/components/FleetView';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const selectSurface = vi.fn(async () => {});
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = { selectSurface };
});

const NOW = 1_000_000;

function term(id: string, state?: PaneState, since = NOW): TerminalSurface {
  return {
    id,
    type: 'terminal',
    title: `${id}-title`,
    cwd: 'C:\\',
    createdAt: 0,
    ...(state ? { agent: { state, source: 'report', since, agentName: 'codex', message: `${id} message` } } : {}),
  };
}

function ws(id: string, ids: string[], extra: Partial<Workspace> = {}): Workspace {
  return {
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: ids, activeSurfaceId: ids[0] },
    focusedPaneId: `p_${id}`,
    zoomedPaneId: null,
    cwd: 'C:\\',
    statuses: {},
    progress: null,
    logs: [],
    unreadCount: 0,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

function snapshot(surfaces: TerminalSurface[] = [term('r', 'running', NOW - 125_000), term('w', 'waiting', NOW - 30_000), term('i', 'idle'), term('sh')]): MuxStateSnapshot {
  return {
    workspaces: [
      ws('api', surfaces.slice(0, 2).map((s) => s.id), {
        worktree: { repoRoot: 'D:\\api', path: 'D:\\api-worktrees\\feat', branch: 'feat', baseBranch: 'main', agent: 'codex' },
      }),
      ws('web', surfaces.slice(2).map((s) => s.id)),
    ].filter((w) => (w.root as { surfaceIds: string[] }).surfaceIds.length > 0),
    surfaces: Object.fromEntries(surfaces.map((s) => [s.id, s])),
    activeWorkspaceId: 'api',
    notifications: [],
    metadata: { api: { ports: [], git: { branch: 'feat', dirty: true, ahead: 0, behind: 0, aheadOfBase: 2 } } },
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
  };
}

let root: Root | null = null;
function render() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<FleetView />));
}

const cards = () => Array.from(document.querySelectorAll<HTMLElement>('[data-fleet-card]'));
const key = (k: string) =>
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot());
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('D2: fleet view', () => {
  it('opens with Ctrl+Shift+A (store) and shows every agent across workspaces, waiting first', () => {
    render();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => useMuxStore.getState().setFleetOpen(true));
    expect(cards().map((c) => c.dataset.fleetCard)).toEqual(['w', 'r', 'i']);
  });

  it('each card: state, name, workspace, last message, branch, dirty/ahead and time in state', () => {
    render();
    act(() => useMuxStore.getState().setFleetOpen(true));
    const r = cards().find((c) => c.dataset.fleetCard === 'r')!;
    expect(r.dataset.state).toBe('running');
    const text = r.textContent!;
    for (const part of ['r-title', 'api', 'r message', 'codex', 'feat', 'dirty', '+2 vs main', '2m']) expect(text).toContain(part);
    const i = cards().find((c) => c.dataset.fleetCard === 'i')!;
    expect(i.textContent).toContain('web');
    expect(i.textContent).not.toContain('dirty');
  });

  it('filters by state with counts', () => {
    render();
    act(() => useMuxStore.getState().setFleetOpen(true));
    const chip = (name: string) => document.querySelector<HTMLButtonElement>(`[data-fleet-filter="${name}"]`)!;
    expect(chip('all').textContent).toContain('3');
    expect(chip('waiting').textContent).toContain('1');
    expect(chip('error').textContent).toContain('0');
    act(() => chip('running').click());
    expect(chip('running').getAttribute('aria-pressed')).toBe('true');
    expect(cards().map((c) => c.dataset.fleetCard)).toEqual(['r']);
    act(() => chip('error').click());
    expect(cards()).toHaveLength(0);
    expect(document.querySelector('[data-fleet-empty]')!.textContent).toMatch(/no error agents/i);
  });

  it('clicking a card jumps to that pane and closes', () => {
    render();
    act(() => useMuxStore.getState().setFleetOpen(true));
    act(() => cards()[1].click());
    expect(selectSurface).toHaveBeenCalledWith('r');
    expect(useMuxStore.getState().fleetOpen).toBe(false);
  });

  it('arrow keys move between cards, Enter jumps, Esc closes', () => {
    render();
    act(() => useMuxStore.getState().setFleetOpen(true));
    expect((document.activeElement as HTMLElement).dataset.fleetCard).toBe('w');
    key('ArrowRight');
    expect((document.activeElement as HTMLElement).dataset.fleetCard).toBe('r');
    key('ArrowLeft');
    key('ArrowLeft');
    expect((document.activeElement as HTMLElement).dataset.fleetCard).toBe('w');
    key('ArrowRight');
    key('Enter');
    expect(selectSurface).toHaveBeenCalledWith('r');
    act(() => useMuxStore.getState().setFleetOpen(true));
    key('Escape');
    expect(useMuxStore.getState().fleetOpen).toBe(false);
  });

  it('says how agents appear when there are none', () => {
    useMuxStore.getState().setSnapshot(snapshot([term('sh')]));
    render();
    act(() => useMuxStore.getState().setFleetOpen(true));
    expect(cards()).toHaveLength(0);
    expect(document.querySelector('[data-fleet-empty]')!.textContent).toMatch(/unimux status/);
  });
});
