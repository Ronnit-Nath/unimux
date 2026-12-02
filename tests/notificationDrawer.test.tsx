// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, NotificationItem } from '../src/shared/types';

const api = {
  selectSurface: vi.fn(async () => {}),
  selectWorkspace: vi.fn(async () => {}),
  markNotificationRead: vi.fn(async () => {}),
  markAllNotificationsRead: vi.fn(async () => {}),
  clearAllNotifications: vi.fn(async () => {}),
  triggerTestNotification: vi.fn(async () => {}),
  updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
};
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

const note = (id: string, surfaceId: string, body: string): NotificationItem => ({
  id,
  workspaceId: 'ws',
  surfaceId,
  title: 'Agent',
  body,
  level: 'info',
  read: false,
  createdAt: Date.now() - 30_000,
});

function snapshot(): MuxStateSnapshot {
  return {
    workspaces: [{
      id: 'ws', title: 'repo', color: '#fff',
      root: { kind: 'pane', id: 'p', surfaceIds: ['s1', 's2'], activeSurfaceId: 's1' },
      focusedPaneId: 'p', zoomedPaneId: null, cwd: '', statuses: {}, progress: null, logs: [],
      unreadCount: 2, createdAt: 0, updatedAt: 0,
    }],
    surfaces: {
      s1: { id: 's1', type: 'terminal', title: 'api-refactor', cwd: '', createdAt: 0 },
      s2: { id: 's2', type: 'terminal', title: 'docs-agent', cwd: '', createdAt: 0 },
    },
    activeWorkspaceId: 'ws',
    notifications: [note('n1', 's1', 'Apply edit?'), note('n2', 's2', 'Tests failed')],
    metadata: {},
    settings: DEFAULT_SETTINGS,
    shellProfiles: [],
    socketPath: '',
  };
}

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function mount() {
  const { useMuxStore } = await import('../src/renderer/store/useMuxStore');
  const { NotificationDrawer } = await import('../src/renderer/components/NotificationDrawer');
  useMuxStore.getState().setSnapshot(snapshot());
  useMuxStore.getState().setNotificationsOpen(true);
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<NotificationDrawer />));
  return container;
}

const key = (el: Element, k: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });

describe('B3: notification drawer', () => {
  it('shows pane, message and time for each alert', async () => {
    const el = await mount();
    const entries = el.querySelectorAll('[data-notification]');
    expect(entries).toHaveLength(2);
    expect(entries[0].textContent).toContain('api-refactor');
    expect(entries[0].textContent).toContain('Apply edit?');
    expect(entries[0].textContent).toContain('30s ago');
  });

  it('arrow keys move the selection and Enter jumps to that pane', async () => {
    const el = await mount();
    const list = el.querySelector('[role="listbox"]')!;
    await key(list, 'ArrowDown');
    expect(el.querySelectorAll('[data-notification]')[1].getAttribute('aria-selected')).toBe('true');
    await key(list, 'Enter');
    expect(api.selectSurface).toHaveBeenCalledWith('s2');
  });

  it('a cursor that happens to rest where the drawer opens does not move the keyboard selection', async () => {
    const container = await mount();
    const second = container.querySelector('[data-notification="n2"]')!;
    // The drawer appears under a resting cursor: the browser sends mouseover, but no move.
    act(() => {
      second.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    key(container.querySelector('[role="listbox"]')!, 'Enter');
    expect(api.selectSurface).toHaveBeenCalledWith('s1');
  });

  it('moving the mouse over an entry selects it', async () => {
    const container = await mount();
    act(() => {
      container.querySelector('[data-notification="n2"]')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(container.querySelector('[data-notification="n2"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the keyboard selection scrolled into view', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const container = await mount();
      key(container.querySelector('[role="listbox"]')!, 'ArrowDown');
      expect(scrolled.at(-1)).toBe(container.querySelector('[data-notification="n2"]'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('marks one read, marks all read, clears all', async () => {
    const el = await mount();
    act(() => (el.querySelector('[data-notification="n1"] [data-action="mark-read"]') as HTMLElement).click());
    expect(api.markNotificationRead).toHaveBeenCalledWith('n1');
    act(() => (el.querySelector('[data-action="mark-all-read"]') as HTMLElement).click());
    expect(api.markAllNotificationsRead).toHaveBeenCalled();
    act(() => (el.querySelector('[data-action="clear-all"]') as HTMLElement).click());
    expect(api.clearAllNotifications).toHaveBeenCalled();
  });
});
