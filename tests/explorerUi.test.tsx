// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { FileEntry } from '../src/shared/fileTree';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';
import { ExplorerPanel, forgetExplorerState } from '../src/renderer/components/ExplorerPanel';
import { droppedPathsText } from '../src/renderer/services/fileDrop';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const ROOT = 'D:\\code\\app';
const LISTINGS: Record<string, FileEntry[]> = {
  '': [
    { name: 'node_modules', rel: 'node_modules', kind: 'dir', ignored: true },
    { name: 'src', rel: 'src', kind: 'dir', git: 'modified' },
    { name: 'README.md', rel: 'README.md', kind: 'file' },
  ],
  src: [
    { name: 'a.ts', rel: 'src/a.ts', kind: 'file', git: 'modified' },
    { name: 'b.ts', rel: 'src/b.ts', kind: 'file' },
  ],
};

let folderChanged: ((root: string, dirs: string[], git: boolean) => void) | null = null;
const api = {
  listFolder: vi.fn(async (_root: string, rel: string) => ({ entries: LISTINGS[rel] ?? [] })),
  createEntry: vi.fn(async (_r: string, dir: string, name: string) => (dir ? `${dir}/${name}` : name)),
  renameEntry: vi.fn(async () => 'src/c.ts'),
  watchFolders: vi.fn(async () => {}),
  onFolderChanged: vi.fn((cb: typeof folderChanged) => {
    folderChanged = cb;
    return () => (folderChanged = null);
  }),
  startAgentHere: vi.fn(async () => ({ surfaceId: 's2' })),
  trashItem: vi.fn(async () => {}),
  revealPath: vi.fn(),
  openInEditor: vi.fn(async () => {}),
  createSurfaceInPane: vi.fn(async () => {}),
  checkAgentsInstalled: vi.fn(async () => ({ claude: true, codex: false })),
};
const clipboard = { writeText: vi.fn(async () => {}) };

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
});

function ws(id: string, folder: string): Workspace {
  return {
    id, title: id, color: '#fff', cwd: `${folder}\\src`, folder,
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: [`s_${id}`], activeSurfaceId: `s_${id}` },
    focusedPaneId: `p_${id}`, zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
}
function snapshot(active = 'app'): MuxStateSnapshot {
  return {
    workspaces: [ws('app', ROOT), ws('lib', 'D:\\code\\lib')],
    surfaces: {},
    activeWorkspaceId: active,
    notifications: [],
    metadata: {},
    settings: { ...DEFAULT_SETTINGS },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [],
  };
}

let root: Root | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function render() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ExplorerPanel />));
  await flush();
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const row = (rel: string) => $(`[data-tree-row="${rel}"]`);
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-tree-row]')).map((r) => r.dataset.treeRow);
const click = async (el: Element | null) => {
  if (!el) throw new Error('missing element');
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const contextMenu = async (el: Element | null) => {
  await act(async () => el!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })));
  await flush();
};
const menuItem = (text: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent?.trim().startsWith(text)) ?? null;
function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = async (el: Element, k: string) => {
  await act(async () => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
  forgetExplorerState();
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot());
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('E13: explorer tree', () => {
  it("shows the active workspace's folder (not the shell's cwd) and watches it", async () => {
    await render();
    expect(api.listFolder).toHaveBeenCalledWith(ROOT, '');
    expect(api.watchFolders).toHaveBeenCalledWith([ROOT]);
    expect(rows()).toEqual(['node_modules', 'src', 'README.md']);
    expect(row('node_modules')!.dataset.ignored).toBe('true');
    expect(row('src')!.dataset.git).toBe('modified');
  });

  it('expands folders lazily, and a click on a file opens it in the editor', async () => {
    await render();
    await click(row('src'));
    expect(api.listFolder).toHaveBeenCalledWith(ROOT, 'src');
    expect(rows()).toEqual(['node_modules', 'src', 'src/a.ts', 'src/b.ts', 'README.md']);
    await click(row('src/a.ts'));
    expect(api.openInEditor).toHaveBeenCalledWith('D:\\code\\app\\src\\a.ts');
    // Collapse all.
    await click($('button[aria-label="Collapse All"]'));
    expect(rows()).toEqual(['node_modules', 'src', 'README.md']);
  });

  it('follows the workspace: switching workspace switches the tree', async () => {
    await render();
    await act(async () => useMuxStore.getState().setSnapshot(snapshot('lib')));
    await flush();
    expect(api.listFolder).toHaveBeenLastCalledWith('D:\\code\\lib', '');
    expect(api.watchFolders).toHaveBeenLastCalledWith(['D:\\code\\lib']);
  });

  it('reloads the shown folders when the watcher reports a change', async () => {
    await render();
    await click(row('src'));
    api.listFolder.mockClear();
    await act(async () => folderChanged!(ROOT, ['src'], false));
    await flush();
    expect(api.listFolder.mock.calls.map((c) => c[1]).sort()).toEqual(['', 'src']);
  });

  it('New File goes in the selected folder; the name is checked first', async () => {
    await render();
    await click(row('src'));
    await click($('button[aria-label="New File"]'));
    const input = $<HTMLInputElement>('input[name="tree-new-name"]')!;
    typeInto(input, 'bad?name');
    expect($('[data-tree-error]')!.textContent).toMatch(/can't contain/);
    typeInto(input, 'c.ts');
    await key(input, 'Enter');
    expect(api.createEntry).toHaveBeenCalledWith(ROOT, 'src', 'c.ts', 'file');
  });

  it('keyboard: arrows move, Right expands, F2 renames, Delete asks before the Recycle Bin', async () => {
    await render();
    const tree = $('[role="tree"]')!;
    await click(row('src'));
    await key(tree, 'ArrowDown');
    expect(row('src/a.ts')!.getAttribute('aria-selected')).toBe('true');
    await key(tree, 'F2');
    const input = $<HTMLInputElement>('input[name="tree-rename"]')!;
    expect(input.value).toBe('a.ts');
    typeInto(input, 'c.ts');
    await key(input, 'Enter');
    expect(api.renameEntry).toHaveBeenCalledWith(ROOT, 'src/a.ts', 'c.ts');
    await click(row('src/b.ts'));
    await key(tree, 'Delete');
    expect($('[role="dialog"]')!.textContent).toContain('Recycle Bin');
    expect(api.trashItem).not.toHaveBeenCalled();
    await click(Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent === 'Move to Recycle Bin')!);
    expect(api.trashItem).toHaveBeenCalledWith('D:\\code\\app\\src\\b.ts');
  });
});

describe('E13: right-click menu', () => {
  it('copies paths, reveals, opens a terminal or an agent there', async () => {
    await render();
    await click(row('src'));
    await contextMenu(row('src/a.ts'));
    await click(menuItem('Copy Relative Path'));
    expect(clipboard.writeText).toHaveBeenLastCalledWith('src/a.ts');
    await contextMenu(row('src/a.ts'));
    await click(menuItem('Copy Path'));
    expect(clipboard.writeText).toHaveBeenLastCalledWith('D:\\code\\app\\src\\a.ts');
    await contextMenu(row('src/a.ts'));
    await click(menuItem('Reveal in File Explorer'));
    expect(api.revealPath).toHaveBeenCalledWith('D:\\code\\app\\src\\a.ts');
    // A file's terminal opens in its folder.
    await contextMenu(row('src/a.ts'));
    await click(menuItem('Open Terminal Here'));
    expect(api.createSurfaceInPane).toHaveBeenCalledWith({ surfaceType: 'terminal', cwd: 'D:\\code\\app\\src' });
    await contextMenu(row('src'));
    await click(menuItem('Start Claude Code Here'));
    expect(api.startAgentHere).toHaveBeenCalledWith('D:\\code\\app\\src', 'claude');
    // Agents that aren't installed aren't offered.
    await contextMenu(row('src'));
    expect(menuItem('Start Codex Here')).toBeNull();
  });
});

describe('E13: dropping files onto a pane pastes their quoted paths', () => {
  it('from the explorer, or from Windows File Explorer', () => {
    const fromTree = { types: ['application/x-unimux-path'], getData: (t: string) => (t === 'application/x-unimux-path' ? "D:\\it's\\a.ts" : ''), files: [] };
    expect(droppedPathsText(fromTree as never, 'powershell', () => '')).toBe("'D:\\it''s\\a.ts'");
    const f1 = {} as File;
    const f2 = {} as File;
    const fromOs = { types: ['Files'], getData: () => '', files: [f1, f2] };
    const paths = new Map([[f1, 'C:\\a b.txt'], [f2, 'C:\\c.txt']]);
    expect(droppedPathsText(fromOs as never, 'cmd', (f) => paths.get(f) ?? '')).toBe('"C:\\a b.txt" "C:\\c.txt"');
    expect(droppedPathsText({ types: ['text/plain'], getData: () => 'hi', files: [] } as never, 'cmd', () => '')).toBeNull();
  });
});
