import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** As given by the OS (may be an 8.3 path such as C:\Users\JANEDO~1) and in long form. */
const shortRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-folders-'));
const tmpRoot = fs.realpathSync.native(shortRoot);
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  addRecentFolder,
  closeFolderWork,
  findWorkspaceForFolder,
  MAX_RECENT_FOLDERS,
  openFolderArg,
  removeRecentFolder,
  setRecentFolderPinned,
  sortedRecentFolders,
  type RecentFolder,
} from '../src/shared/folders';
import { explorerMenuCommands } from '../electron/main/explorerMenu';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore, sanitizeSettingsPatch } from '../electron/main/sessionStore';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import { buildShortcutMap, getShortcutDef, matchAppShortcut } from '../src/shared/shortcuts';
import { collectPanes } from '../src/shared/splitTree';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { TerminalSurface } from '../src/shared/types';

const dir = (name: string) => {
  const p = path.join(tmpRoot, name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

describe('E14: recent folders', () => {
  it('newest first, the same folder only once (slashes and case ignored), pinned ones on top', () => {
    let list: RecentFolder[] = [];
    list = addRecentFolder(list, 'D:\\code\\a', 1);
    list = addRecentFolder(list, 'D:\\code\\b', 2);
    list = addRecentFolder(list, 'd:/Code/A/', 3);
    expect(list.map((f) => f.path)).toEqual(['d:/Code/A/', 'D:\\code\\b']);
    list = setRecentFolderPinned(list, 'D:\\code\\b', true);
    expect(sortedRecentFolders(list).map((f) => [f.path, Boolean(f.pinned)])).toEqual([
      ['D:\\code\\b', true],
      ['d:/Code/A/', false],
    ]);
    // Opening a pinned folder again keeps it pinned.
    list = addRecentFolder(list, 'D:\\code\\b', 4);
    expect(list.find((f) => f.path === 'D:\\code\\b')!.pinned).toBe(true);
    expect(removeRecentFolder(list, 'D:/CODE/B').map((f) => f.path)).toEqual(['d:/Code/A/']);
  });

  it(`keeps at most ${MAX_RECENT_FOLDERS} unpinned folders; pinned ones are never dropped`, () => {
    let list = setRecentFolderPinned(addRecentFolder([], 'C:\\pinned', 0), 'C:\\pinned', true);
    for (let i = 1; i <= MAX_RECENT_FOLDERS + 5; i++) list = addRecentFolder(list, `C:\\f${i}`, i);
    expect(list.filter((f) => !f.pinned)).toHaveLength(MAX_RECENT_FOLDERS);
    expect(list.some((f) => f.path === 'C:\\pinned')).toBe(true);
    expect(list.some((f) => f.path === 'C:\\f1')).toBe(false);
  });
});

describe('E14: opening a folder', () => {
  function mux() {
    return new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
  }

  it('creates a workspace with a shell in that folder, or switches to the one already open there', () => {
    const m = mux();
    const before = m.getWorkspaces().length;
    const app = dir('app');
    const first = m.openFolder(app);
    expect(first.created).toBe(true);
    const ws = m.getWorkspace(first.workspaceId)!;
    expect(ws.cwd).toBe(app);
    expect(m.getActiveWorkspace().id).toBe(ws.id);
    const sid = collectPanes(ws.root)[0].activeSurfaceId;
    expect((m.getSurface(sid) as TerminalSurface).cwd).toBe(app);

    m.createWorkspace({ cwd: dir('other') });
    const again = m.openFolder(app.toUpperCase() + '\\');
    expect(again).toEqual({ workspaceId: ws.id, created: false });
    // The recent list keeps the workspace's spelling, not the one typed.
    expect(m.getSnapshot().recentFolders[0].path).toBe(app);
    expect(m.getActiveWorkspace().id).toBe(ws.id);
    expect(m.getWorkspaces()).toHaveLength(before + 2);
    expect(findWorkspaceForFolder(m.getWorkspaces(), app)?.id).toBe(ws.id);
    // A short (8.3) spelling opens the same workspace, and lists the folder in long form.
    expect(m.openFolder(path.join(shortRoot, 'app')).workspaceId).toBe(ws.id);
    expect(m.getSnapshot().recentFolders[0].path).toBe(app);
  });

  it('finds the open workspace through a junction or another spelling of the same folder', () => {
    const m = mux();
    const real = dir('real-target');
    const link = path.join(tmpRoot, `link-${Date.now()}`);
    fs.symlinkSync(real, link, 'junction');
    const first = m.openFolder(real);
    expect(m.openFolder(link)).toEqual({ workspaceId: first.workspaceId, created: false });
    // A workspace whose folder is stored in another form (as a shell reported it) is found too.
    const other = mux();
    const viaLink = other.createWorkspace({ cwd: link }).workspace;
    expect(other.openFolder(real)).toEqual({ workspaceId: viaLink.id, created: false });
  });

  it('a drive root opens as a workspace titled by its drive', () => {
    const m = mux();
    const root = path.parse(tmpRoot).root;
    const res = m.openFolder(root);
    expect(m.getWorkspace(res.workspaceId)!.title).toBe(root.slice(0, 2)); // "C:"
  });

  it('refuses a folder that does not exist or is not absolute', () => {
    const m = mux();
    expect(() => m.openFolder(path.join(tmpRoot, 'missing'))).toThrow(/not found|exist/i);
    expect(() => m.openFolder('relative\\x')).toThrow();
    const file = path.join(tmpRoot, 'file.txt');
    fs.writeFileSync(file, 'x');
    expect(() => m.openFolder(file)).toThrow(/folder/i);
  });

  it('remembers opened folders across restarts (pin and remove too)', () => {
    const store = new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'r-')));
    const m = new MuxStateManager(store, [], 'sock');
    const a = dir('ra');
    const b = dir('rb');
    m.openFolder(a);
    m.openFolder(b);
    m.setRecentFolderPinned(a, true);
    // Pinned first, then newest.
    expect(m.getSnapshot().recentFolders.map((f) => f.path)).toEqual([a, b]);
    const back = new MuxStateManager(store, [], 'sock');
    expect(back.getSnapshot().recentFolders.map((f) => [f.path, Boolean(f.pinned)])).toEqual([
      [a, true],
      [b, false],
    ]);
    back.removeRecentFolder(b);
    expect(new MuxStateManager(store, [], 'sock').getSnapshot().recentFolders.map((f) => f.path)).toEqual([a]);
  });

  it('Add Folder to Workspace opens a shell in that folder next to the focused pane', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    const lib = dir('lib');
    const res = m.addFolderToWorkspace(lib);
    const panes = collectPanes(m.getWorkspace(ws.id)!.root);
    expect(panes).toHaveLength(2);
    expect((m.getSurface(res.surfaceId) as TerminalSurface).cwd).toBe(lib);
    expect(m.getSnapshot().recentFolders[0].path).toBe(lib);
  });

  it('new workspaces start in the default folder from Settings when one is set', () => {
    const m = mux();
    const def = dir('default-folder');
    m.updateSettings({ defaultFolder: def });
    expect(m.createWorkspace().workspace.cwd).toBe(def);
    // A default folder that no longer exists is ignored.
    m.updateSettings({ defaultFolder: path.join(tmpRoot, 'gone') });
    expect(m.createWorkspace().workspace.cwd).not.toBe(path.join(tmpRoot, 'gone'));
    expect(sanitizeSettingsPatch({ defaultFolder: 42 })).toEqual({});
    expect(DEFAULT_SETTINGS.defaultFolder).toBe('');
    expect(DEFAULT_SETTINGS.explorerContextMenu).toBe(false);
  });
});

describe('E14: Close Folder', () => {
  it('counts what closing the workspace would stop: live agents and running commands', () => {
    const base = { type: 'terminal' as const, title: 't', cwd: '', createdAt: 0 };
    const snap = {
      workspaces: [
        { id: 'w', root: { kind: 'pane' as const, id: 'p', surfaceIds: ['a', 'b', 'c'], activeSurfaceId: 'a' } },
      ] as never,
      surfaces: {
        a: { ...base, id: 'a', agent: { state: 'running' as const, source: 'process' as const, since: 0, agentName: 'claude' } },
        b: { ...base, id: 'b', shell: { phase: 'running' as const, changedAt: 0 } },
        c: { ...base, id: 'c', agent: { state: 'idle' as const, source: 'process' as const, since: 0, exit: { at: 0 } } },
      },
    };
    expect(closeFolderWork(snap, 'w')).toEqual({ agents: 1, commands: 1 });
    expect(closeFolderWork(snap, 'nope')).toEqual({ agents: 0, commands: 0 });
  });
});

describe('E14: wiring', () => {
  it('Ctrl+O opens a folder (rebindable like the others)', () => {
    expect(getShortcutDef('open-folder')).toMatchObject({ defaults: ['Ctrl+O'], scope: 'app' });
    const map = buildShortcutMap({});
    expect(matchAppShortcut(map, { key: 'o', code: 'KeyO', ctrl: true, shift: false, alt: false })?.action).toBe('open-folder');
  });

  it('the folder calls are host methods with checked arguments', () => {
    for (const m of ['folders:open', 'folders:add-to-workspace', 'folders:pin-recent', 'folders:remove-recent']) {
      expect(HOST_METHOD_NAMES).toContain(m);
      expect(IPC_SCHEMAS[m]).toBeDefined();
    }
    expect(validateIpcArgs('folders:open', ['D:\\code'])).toBe(true);
    expect(validateIpcArgs('folders:open', [42])).toBe(false);
    expect(validateIpcArgs('folders:pin-recent', ['D:\\code', true])).toBe(true);
    expect(validateIpcArgs('sys:pick-folder', ['D:\\code', 'Open Folder'])).toBe(true);
  });

  it('a launch from Explorer passes --open-folder <path>', () => {
    expect(openFolderArg(['electron.exe', '.', '--open-folder', 'D:\\code\\app'])).toBe('D:\\code\\app');
    expect(openFolderArg(['unimux.exe', '--open-folder=D:\\x y'])).toBe('D:\\x y');
    expect(openFolderArg(['unimux.exe'])).toBeUndefined();
    expect(openFolderArg(['unimux.exe', '--open-folder'])).toBeUndefined();
    // "%V" of a drive root is "C:\", whose \" Windows reads as an escaped quote.
    expect(openFolderArg(['unimux.exe', '--open-folder=C:"'])).toBe('C:\\');
    expect(openFolderArg(['unimux.exe', '--open-folder=D:\\code"'])).toBe('D:\\code');
  });

  it("Explorer's right-click entry is per-user (HKCU), for folders and folder backgrounds, and removable", () => {
    const cmds = explorerMenuCommands('add', {
      exe: 'C:\\Apps\\Unimux\\Unimux.exe',
      appArgs: [],
    });
    const keys = cmds.map((c) => c[1]);
    expect(keys).toEqual([
      'HKCU\\Software\\Classes\\Directory\\shell\\Unimux',
      'HKCU\\Software\\Classes\\Directory\\shell\\Unimux',
      'HKCU\\Software\\Classes\\Directory\\shell\\Unimux\\command',
      'HKCU\\Software\\Classes\\Directory\\Background\\shell\\Unimux',
      'HKCU\\Software\\Classes\\Directory\\Background\\shell\\Unimux',
      'HKCU\\Software\\Classes\\Directory\\Background\\shell\\Unimux\\command',
    ]);
    expect(cmds.every((c) => c[0] === 'add' && c.includes('/f'))).toBe(true);
    const command = cmds[2][cmds[2].indexOf('/d') + 1];
    expect(command).toBe('"C:\\Apps\\Unimux\\Unimux.exe" --open-folder="%V"');
    expect(cmds[0]).toContain('Open in Unimux');

    // Dev runs pass the app folder (and a non-default user data folder) too.
    const dev = explorerMenuCommands('add', { exe: 'C:\\e\\electron.exe', appArgs: ['D:\\src\\unimux', '--user-data-dir=D:\\ud'] });
    expect(dev[2][dev[2].indexOf('/d') + 1]).toBe('"C:\\e\\electron.exe" "D:\\src\\unimux" "--user-data-dir=D:\\ud" --open-folder="%V"');

    const remove = explorerMenuCommands('remove', { exe: 'x', appArgs: [] }, 'HKCU\\Software\\UnimuxTest');
    expect(remove).toEqual([
      ['delete', 'HKCU\\Software\\UnimuxTest\\Directory\\shell\\Unimux', '/f'],
      ['delete', 'HKCU\\Software\\UnimuxTest\\Directory\\Background\\shell\\Unimux', '/f'],
    ]);
  });
});
