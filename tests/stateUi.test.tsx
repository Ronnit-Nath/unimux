// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { AgentStatus, MuxStateSnapshot, PaneState, TerminalSurface, Workspace } from '../src/shared/types';

const focusNextInState = vi.fn(async () => {});
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = {
    windowIsMaximized: vi.fn(async () => false),
    onMaximizedChange: vi.fn(() => () => {}),
    updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
    selectSurface: vi.fn(async () => {}),
    focusNextInState,
  };
});

function term(id: string, state?: PaneState): TerminalSurface {
  const agent: AgentStatus | undefined = state
    ? { state, source: 'report', since: 1000, agentName: 'claude', message: `${state} message` }
    : undefined;
  return { id, type: 'terminal', title: id, cwd: 'C:\\repo', createdAt: 0, ...(agent ? { agent } : {}) };
}

/** Two workspaces: 2 waiting, 1 running, 1 error, 1 idle agent, and one plain shell. */
function snapshot(overrides: Partial<MuxStateSnapshot['settings']> = {}): MuxStateSnapshot {
  const surfaces = {
    a: term('a', 'waiting'),
    b: term('b', 'running'),
    c: term('c', 'error'),
    d: term('d', 'waiting'),
    e: term('e', 'idle'),
    f: term('f'),
  };
  const ws = (id: string, ids: string[]): Workspace => ({
    id,
    title: id,
    color: '#fff',
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: ids, activeSurfaceId: ids[0] },
    focusedPaneId: `p_${id}`,
    zoomedPaneId: null,
    cwd: 'C:\\repo',
    statuses: {},
    progress: null,
    logs: [],
    unreadCount: 0,
    createdAt: 0,
    updatedAt: 0,
  });
  return {
    workspaces: [ws('one', ['a', 'b', 'c']), ws('two', ['d', 'e', 'f'])],
    surfaces,
    activeWorkspaceId: 'one',
    notifications: [],
    metadata: {},
    settings: { ...DEFAULT_SETTINGS, ...overrides },
    shellProfiles: [],
    socketPath: 'pipe',
  };
}

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

async function render(node: React.ReactElement, snap: MuxStateSnapshot): Promise<HTMLElement> {
  const { useMuxStore } = await import('../src/renderer/store/useMuxStore');
  useMuxStore.getState().setSnapshot(snap);
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(node);
  });
  return container;
}

describe('B1: header and status bar counts match the pane states', () => {
  it('header: "unimux / <workspace>", "N agents" and a "N need you" pill', async () => {
    const { TitleBar } = await import('../src/renderer/components/TitleBar');
    const el = await render(<TitleBar />, snapshot());
    expect(el.querySelector('[data-testid="brand"]')!.textContent).toBe('unimux');
    expect(el.textContent).toContain('one');
    expect(el.querySelector('[data-testid="agent-count"]')!.textContent).toBe('5 agents');
    expect(el.querySelector('[data-testid="need-you"]')!.textContent).toBe('2 need you');
  });

  it('header: no pill when nothing is waiting', async () => {
    const { TitleBar } = await import('../src/renderer/components/TitleBar');
    const snap = snapshot();
    snap.surfaces.a = term('a', 'running');
    snap.surfaces.d = term('d', 'idle');
    const el = await render(<TitleBar />, snap);
    expect(el.querySelector('[data-testid="need-you"]')).toBeNull();
  });

  it('status bar: workspace, "pane n of m" and a count per state', async () => {
    const { StatusBar } = await import('../src/renderer/components/StatusBar');
    const el = await render(<StatusBar />, snapshot());
    expect(el.textContent).toContain('pane 1 of 1');
    const count = (s: string) => el.querySelector(`[data-state-count="${s}"]`)!.textContent;
    expect(count('waiting')).toBe('2');
    expect(count('running')).toBe('1');
    expect(count('error')).toBe('1');
    expect(count('idle')).toBe('1');
  });
});

describe('B1: sidebar', () => {
  it('shows one card per agent of the active workspace, with its message and state', async () => {
    const { AgentsSection } = await import('../src/renderer/components/AgentsSection');
    const snap = snapshot();
    const el = await render(<AgentsSection workspace={snap.workspaces[0]} />, snap);
    const cards = el.querySelectorAll('[data-agent-card]');
    expect(Array.from(cards).map((c) => c.getAttribute('data-state'))).toEqual(['waiting', 'running', 'error']);
    expect(cards[0].textContent).toContain('waiting message');
    expect(cards[0].textContent).toContain('Claude Code');
  });

  it('the KEYS section follows rebinding', async () => {
    const { KeysSection } = await import('../src/renderer/components/AgentsSection');
    const el = await render(<KeysSection />, snapshot());
    expect(el.querySelectorAll('[data-key-row]')).toHaveLength(4);
    expect(el.textContent).toContain('Ctrl+Shift+P');
    act(() => root?.unmount());
    const rebound = await render(<KeysSection />, snapshot({ shortcuts: { 'command-palette': ['Alt+P'] } }));
    expect(rebound.textContent).toContain('Alt+P');
    expect(rebound.textContent).not.toContain('Ctrl+Shift+P');
  });
});
