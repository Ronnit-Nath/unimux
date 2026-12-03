// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SNIPPETS, resolveSnippet, sanitizeSnippets, snippetText } from '../src/shared/snippets';
import { sanitizeSettingsPatch } from '../electron/main/sessionStore';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot, Surface } from '../src/shared/types';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { sendSnippet, snippetTargets } from '../src/renderer/services/snippets';
import { startBroadcastChoice, toggleBroadcastSurface } from '../src/renderer/services/broadcast';
import { SnippetListEditor } from '../src/renderer/components/SnippetListEditor';

const api = { ptyWrite: vi.fn(), setBroadcastActive: vi.fn(), updateSettings: vi.fn(async () => ({})) };
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

const term = (id: string, cwd: string): Surface => ({ id, type: 'terminal', title: id, cwd, createdAt: 0 });
function snapshot(): MuxStateSnapshot {
  return {
    workspaces: [
      { id: 'w1', title: 'api', color: '#fff', cwd: 'D:\\code\\api', folder: 'D:\\code\\api', root: { kind: 'split', id: 'sp', direction: 'horizontal', ratio: 0.5, first: { kind: 'pane', id: 'p1', surfaceIds: ['a'], activeSurfaceId: 'a' }, second: { kind: 'pane', id: 'p2', surfaceIds: ['b'], activeSurfaceId: 'b' } }, focusedPaneId: 'p1', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 },
      { id: 'w2', title: 'notes', color: '#fff', cwd: 'D:\\notes', folder: 'D:\\notes', root: { kind: 'pane', id: 'p3', surfaceIds: ['c'], activeSurfaceId: 'c' }, focusedPaneId: 'p3', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 },
    ],
    surfaces: { a: term('a', 'D:\\code\\api\\src'), b: term('b', 'D:\\code\\api'), c: term('c', 'D:\\notes') },
    activeWorkspaceId: 'w1',
    notifications: [],
    metadata: { w1: { ports: [], git: { branch: 'feature/login', dirty: true, ahead: 0, behind: 0 } }, w2: { ports: [] } },
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: '',
    recentFolders: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.setState({ broadcast: null, notice: null });
  useMuxStore.getState().setSnapshot(snapshot());
});

describe('E8: snippets in settings', () => {
  it('ship with useful defaults', () => {
    expect(DEFAULT_SETTINGS.snippets).toEqual(DEFAULT_SNIPPETS);
    expect(DEFAULT_SNIPPETS.map((s) => s.name)).toEqual(expect.arrayContaining(['Run tests', 'Review this diff']));
  });

  it('a damaged list keeps the good entries and drops the rest', () => {
    expect(
      sanitizeSnippets([
        { id: 'a', name: 'Tests', text: 'npm test' },
        { id: 'a', name: 'dup', text: 'x' },
        { id: 'b', name: '', text: 'git status' },
        { id: 'c', name: 'empty' },
        'nonsense',
      ]),
    ).toEqual([
      { id: 'a', name: 'Tests', text: 'npm test' },
      { id: 'b', name: 'git status', text: 'git status' },
    ]);
    expect(sanitizeSettingsPatch({ snippets: [{ id: 'x', name: 'X', text: 'echo' }] }).snippets).toEqual([{ id: 'x', name: 'X', text: 'echo' }]);
    expect(sanitizeSettingsPatch({ snippets: 'no' }).snippets).toBeUndefined();
  });
});

describe('E8: variables', () => {
  it('fills {branch}, {cwd}, {folder} and {workspace} for the pane it goes to', () => {
    const r = resolveSnippet('review {branch} in {cwd} ({workspace}, {folder}) {unknown}', { branch: 'main', cwd: 'D:\\x\\src', folder: 'D:\\x', workspace: 'x' });
    expect(r).toEqual({ text: 'review main in D:\\x\\src (x, D:\\x) {unknown}', missing: [] });
  });

  it('says which variables a pane has no value for', () => {
    expect(resolveSnippet('git log {branch}', { cwd: 'D:\\notes', folder: 'D:\\notes', workspace: 'notes' }).missing).toEqual(['branch']);
  });

  it('turns lines into what a terminal gets: one line is typed with Enter, several are pasted as one block', () => {
    expect(snippetText('npm test')).toBe('npm test\r');
    expect(snippetText('line one\nline two\r\n')).toBe('\x1b[200~line one\rline two\x1b[201~\r');
  });
});

describe('E8: sending a snippet', () => {
  it('goes to the focused pane, with its own folder and branch', () => {
    sendSnippet({ id: 's', name: 'Review', text: 'review {branch} in {cwd}' });
    expect(api.ptyWrite.mock.calls).toEqual([['a', 'review feature/login in D:\\code\\api\\src\r']]);
  });

  it('goes to every pane chosen for broadcast instead, each with its own values', () => {
    startBroadcastChoice('a');
    toggleBroadcastSurface('b');
    expect(snippetTargets()).toEqual(['a', 'b']);
    sendSnippet({ id: 's', name: 'cwd', text: 'echo {cwd}' });
    expect(api.ptyWrite.mock.calls).toEqual([
      ['a', 'echo D:\\code\\api\\src\r'],
      ['b', 'echo D:\\code\\api\r'],
    ]);
  });

  it('a pane without a value for a variable gets nothing, and a notice says why', () => {
    startBroadcastChoice('a');
    toggleBroadcastSurface('c');
    sendSnippet({ id: 's', name: 'Log', text: 'git log {branch}' });
    expect(api.ptyWrite.mock.calls).toEqual([['a', 'git log feature/login\r']]);
    expect(useMuxStore.getState().notice?.text).toMatch(/Log.*\{branch\}.*c/);
    expect(useMuxStore.getState().notice?.text).toMatch(/wasn't sent to every pane/);
    sendSnippet({ id: 's', name: 'Log', text: 'git log {branch}' }, ['c']);
    expect(useMuxStore.getState().notice?.text).toMatch(/^"Log" wasn't sent: no \{branch\} in c\.$/);
  });
});

let root: Root | null = null;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('E8: Settings -> Snippets', () => {
  it('adds, edits and removes snippets', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const list = [{ id: 'tests', name: 'Run tests', text: 'npm test' }];
    await act(async () => root!.render(<SnippetListEditor snippets={list} />));
    expect(host.textContent).toContain('Run tests');
    expect(host.textContent).toContain('npm test');
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove Run tests"]')!;
    await act(async () => remove.click());
    expect(api.updateSettings).toHaveBeenLastCalledWith({ snippets: [] });
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Add snippet'))!.click());
    const set = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => set(host.querySelector<HTMLInputElement>('input[name="snippet-name"]')!, 'Status'));
    await act(async () => set(host.querySelector<HTMLTextAreaElement>('textarea[name="snippet-text"]')!, 'git status'));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save')!.click());
    expect(api.updateSettings).toHaveBeenLastCalledWith({ snippets: [{ id: 'tests', name: 'Run tests', text: 'npm test' }, { id: 'status', name: 'Status', text: 'git status' }] });
  });
});
