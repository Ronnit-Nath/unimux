// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';
import { QuickReply } from '../src/renderer/components/QuickReply';
import { NotificationDrawer } from '../src/renderer/components/NotificationDrawer';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const api = {
  panePrompt: vi.fn(async () => ({
    lines: ['Do you want to make this edit to users.ts?', '❯ 1. Yes', '2. No'],
    choices: [{ label: '1. Yes', keys: '1' }, { label: '2. No', keys: '2' }],
  })),
  ptyWrite: vi.fn(),
  selectSurface: vi.fn(async () => {}),
  selectWorkspace: vi.fn(async () => {}),
  markNotificationRead: vi.fn(async () => {}),
  updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
  triggerTestNotification: vi.fn(async () => {}),
  markAllNotificationsRead: vi.fn(async () => {}),
  clearAllNotifications: vi.fn(async () => {}),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function snapshot(state: 'waiting' | 'running' = 'waiting'): MuxStateSnapshot {
  const ws: Workspace = {
    id: 'w', title: 'api', color: '#fff', cwd: 'D:\\api',
    root: { kind: 'pane', id: 'p', surfaceIds: ['s', 't'], activeSurfaceId: 't' }, focusedPaneId: 'p', zoomedPaneId: null,
    statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  return {
    workspaces: [ws],
    surfaces: {
      s: { id: 's', type: 'terminal', title: 'agent pane', cwd: 'D:\\api', createdAt: 0, agent: { state, source: 'prompt', since: 0, agentName: 'claude', message: 'Asking to apply an edit' } },
      t: { id: 't', type: 'terminal', title: 'other', cwd: 'D:\\api', createdAt: 0 },
    },
    activeWorkspaceId: 'w',
    notifications: [
      { id: 'n1', workspaceId: 'w', surfaceId: 's', title: 'claude is waiting', body: 'Asking to apply an edit', level: 'warn', read: false, createdAt: 0 },
      { id: 'n2', workspaceId: 'w', surfaceId: 't', title: 'Build done', body: '', level: 'info', read: false, createdAt: 0 },
    ],
    metadata: {},
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [],
  };
}

let root: Root | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await flush();
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null;
const click = async (el: Element | null) => {
  if (!el) throw new Error('missing element');
  await act(async () => (el as HTMLElement).click());
  await flush();
};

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

describe('E2: quick reply', () => {
  it('a waiting pane\'s drawer entry has Reply; it opens the reply box without switching panes', async () => {
    act(() => useMuxStore.getState().setNotificationsOpen(true));
    await render(<><NotificationDrawer /><QuickReply /></>);
    expect($('[data-notification="n2"] [data-action="reply"]')).toBeNull();
    await click($('[data-notification="n1"] [data-action="reply"]'));
    expect(useMuxStore.getState().quickReplySurfaceId).toBe('s');
    expect(api.selectSurface).not.toHaveBeenCalled();
    expect(api.panePrompt).toHaveBeenCalledWith('s');
    expect($('[data-quick-reply-lines]')!.textContent).toContain('Do you want to make this edit to users.ts?');
    // Nothing is typed until the user picks something.
    expect(api.ptyWrite).not.toHaveBeenCalled();
  });

  it('a choice button types its keys into that pane and closes', async () => {
    act(() => useMuxStore.getState().setQuickReplySurfaceId('s'));
    await render(<QuickReply />);
    await click(button('1. Yes'));
    expect(api.ptyWrite).toHaveBeenCalledWith('s', '1');
    expect(useMuxStore.getState().quickReplySurfaceId).toBeNull();
  });

  it('or a typed answer, sent with Enter', async () => {
    act(() => useMuxStore.getState().setQuickReplySurfaceId('s'));
    await render(<QuickReply />);
    const input = $<HTMLInputElement>('input[name="quick-reply-text"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'use the existing helper');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Send'));
    expect(api.ptyWrite).toHaveBeenCalledWith('s', 'use the existing helper\r');
  });

  it('Go to pane jumps there instead', async () => {
    act(() => useMuxStore.getState().setQuickReplySurfaceId('s'));
    await render(<QuickReply />);
    await click(button('Go to pane'));
    expect(api.selectSurface).toHaveBeenCalledWith('s');
    expect(api.ptyWrite).not.toHaveBeenCalled();
  });

  it('says so when the agent stopped waiting meanwhile (the answer may land in the wrong place)', async () => {
    act(() => useMuxStore.getState().setQuickReplySurfaceId('s'));
    await render(<QuickReply />);
    act(() => useMuxStore.getState().setSnapshot(snapshot('running')));
    await flush();
    expect($('[data-quick-reply-stale]')).not.toBeNull();
  });
});
