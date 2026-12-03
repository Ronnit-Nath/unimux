import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-tree-')));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  entryGitStatus,
  fileIconKind,
  fileNameError,
  isInsideFolder,
  parseGitStatusZ,
  quotePathForShell,
  sortEntries,
  type FileEntry,
} from '../src/shared/fileTree';
import { FileTreeService } from '../electron/main/fileTree';
import { FolderWatcher } from '../electron/host/folderWatcher';
import { cmdEscapeArgument, editorInvocation, spawnPlan } from '../electron/main/editorLauncher';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { ELECTRON_LOCAL_CHANNELS, hostEventToRenderer } from '../electron/main/hostBridge';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import { getShortcutDef } from '../src/shared/shortcuts';
import { DEFAULT_SETTINGS } from '../src/shared/themes';

describe('E13: git status in the tree', () => {
  // `git status --porcelain=v1 -z --ignored=matching -unormal`: renames carry the old name next.
  const out = [
    ' M src/a.ts',
    'A  src/new.ts',
    'R  src/renamed.ts',
    'src/old.ts',
    '?? notes/',
    '?? top.txt',
    '!! node_modules/',
    '!! dist/out.js',
    'UU src/conflict.ts',
    ' D gone.ts',
    '',
  ].join('\0');
  const map = parseGitStatusZ(out);

  it('files get their own status; renames count as renamed', () => {
    expect(entryGitStatus(map, 'src/a.ts', false)).toEqual({ status: 'modified' });
    expect(entryGitStatus(map, 'src/new.ts', false)).toEqual({ status: 'added' });
    expect(entryGitStatus(map, 'src/renamed.ts', false)).toEqual({ status: 'renamed' });
    expect(entryGitStatus(map, 'top.txt', false)).toEqual({ status: 'untracked' });
    expect(entryGitStatus(map, 'src/conflict.ts', false)).toEqual({ status: 'conflict' });
    expect(entryGitStatus(map, 'src/clean.ts', false)).toEqual({});
  });

  it('a folder takes the strongest status inside it; untracked and ignored folders cover their contents', () => {
    expect(entryGitStatus(map, 'src', true)).toEqual({ status: 'conflict' });
    expect(entryGitStatus(map, 'notes', true)).toEqual({ status: 'untracked' });
    expect(entryGitStatus(map, 'notes/deep/x.md', false)).toEqual({ status: 'untracked' });
    expect(entryGitStatus(map, 'node_modules', true)).toEqual({ ignored: true });
    expect(entryGitStatus(map, 'node_modules/react/index.js', false)).toEqual({ ignored: true });
    expect(entryGitStatus(map, 'dist/out.js', false)).toEqual({ ignored: true });
    expect(entryGitStatus(map, 'dist', true)).toEqual({});
  });

  it('paths are relative to the explorer folder when it is inside the repo (prefix)', () => {
    const sub = parseGitStatusZ(' M pkg/lib/a.ts\0?? other/b.ts\0', 'pkg/');
    expect(entryGitStatus(sub, 'lib/a.ts', false)).toEqual({ status: 'modified' });
    expect(entryGitStatus(sub, 'lib', true)).toEqual({ status: 'modified' });
    expect(entryGitStatus(sub, 'other/b.ts', false)).toEqual({});
  });
});

describe('E13: helpers', () => {
  it('folders first, then names without case', () => {
    const e = (name: string, kind: 'dir' | 'file'): FileEntry => ({ name, rel: name, kind });
    expect(sortEntries([e('b.ts', 'file'), e('Zeta', 'dir'), e('a.ts', 'file'), e('alpha', 'dir'), e('B2.ts', 'file')]).map((x) => x.name)).toEqual([
      'alpha', 'Zeta', 'a.ts', 'b.ts', 'B2.ts',
    ]);
  });

  it('icons by type', () => {
    expect(fileIconKind('index.tsx')).toBe('code');
    expect(fileIconKind('package.json')).toBe('json');
    expect(fileIconKind('README.md')).toBe('text');
    expect(fileIconKind('logo.PNG')).toBe('image');
    expect(fileIconKind('.gitignore')).toBe('config');
    expect(fileIconKind('archive.bin')).toBe('file');
  });

  it("quotes a path for the pane's shell", () => {
    expect(quotePathForShell("C:\\it's here\\a.ts", 'powershell')).toBe("'C:\\it''s here\\a.ts'");
    expect(quotePathForShell("C:\\it's here\\a.ts", 'pwsh')).toBe("'C:\\it''s here\\a.ts'");
    expect(quotePathForShell("C:\\it's here\\a.ts", 'bash')).toBe("'C:\\it'\\''s here\\a.ts'");
    expect(quotePathForShell('C:\\a b\\c.ts', 'cmd')).toBe('"C:\\a b\\c.ts"');
    expect(quotePathForShell('C:\\a b\\c.ts', undefined)).toBe('"C:\\a b\\c.ts"');
  });

  it('new and renamed names must be one valid Windows file name', () => {
    expect(fileNameError('ok.ts')).toBeNull();
    expect(fileNameError('')).toMatch(/name/i);
    expect(fileNameError('a/b')).toMatch(/\\|\//);
    expect(fileNameError('..')).not.toBeNull();
    expect(fileNameError('con.txt')).toMatch(/reserved/i);
    expect(fileNameError('trailing.')).not.toBeNull();
    expect(fileNameError('what?')).not.toBeNull();
  });

  it('inside a folder: same folder or below it, ignoring case and slashes; never through ..', () => {
    expect(isInsideFolder('D:\\code\\app', 'd:/Code/App/src/a.ts')).toBe(true);
    expect(isInsideFolder('D:\\code\\app', 'D:\\code\\app')).toBe(true);
    expect(isInsideFolder('D:\\code\\app', 'D:\\code\\app2\\x')).toBe(false);
    expect(isInsideFolder('D:\\code\\app', 'D:\\code\\app\\..\\secret')).toBe(false);
  });
});

describe('E13: the host lists folders lazily, only inside open workspace folders', () => {
  function repo() {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'repo-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'a');
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'b');
    git('add', '-A');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'changed');
    fs.writeFileSync(path.join(root, 'new.txt'), 'n');
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), '');
    return root;
  }

  it('lists one folder with git colours and ignored entries, folders first', async () => {
    const root = repo();
    const svc = new FileTreeService({ roots: () => [root] });
    const top = await svc.list(root, '');
    expect(top.entries.map((e) => [e.name, e.kind, e.git ?? null, Boolean(e.ignored)])).toEqual([
      ['node_modules', 'dir', null, true],
      ['src', 'dir', 'modified', false],
      ['.gitignore', 'file', null, false],
      ['new.txt', 'file', 'untracked', false],
    ]);
    // node_modules' contents only load when it's expanded.
    expect((await svc.list(root, 'node_modules')).entries.map((e) => e.name)).toEqual(['pkg']);
    expect((await svc.list(root, 'src')).entries.map((e) => [e.name, e.git ?? null])).toEqual([
      ['a.ts', 'modified'],
      ['b.ts', null],
    ]);
  });

  it('works outside a repo (no colours)', async () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'plain-'));
    fs.writeFileSync(path.join(root, 'x.txt'), '');
    const svc = new FileTreeService({ roots: () => [root] });
    expect((await svc.list(root, '')).entries).toEqual([{ name: 'x.txt', rel: 'x.txt', kind: 'file' }]);
  });

  it('refuses folders that are not open, and paths that leave the folder', async () => {
    const root = repo();
    const svc = new FileTreeService({ roots: () => [root] });
    await expect(svc.list(tmpRoot, '')).rejects.toThrow(/not an open workspace folder/i);
    await expect(svc.list(root, '../')).rejects.toThrow(/outside/i);
    await expect(svc.list(root, 'src/../../')).rejects.toThrow(/outside/i);
  });

  it('creates files and folders, and renames, with checked names', async () => {
    const root = repo();
    const svc = new FileTreeService({ roots: () => [root] });
    await svc.create(root, 'src', 'c.ts', 'file');
    await svc.create(root, '', 'docs', 'dir');
    expect(fs.existsSync(path.join(root, 'src', 'c.ts'))).toBe(true);
    expect(fs.statSync(path.join(root, 'docs')).isDirectory()).toBe(true);
    await expect(svc.create(root, 'src', 'c.ts', 'file')).rejects.toThrow(/exists/i);
    await expect(svc.create(root, 'src', '../escape.ts', 'file')).rejects.toThrow();
    const renamed = await svc.rename(root, 'src/c.ts', 'd.ts');
    expect(renamed).toBe('src/d.ts');
    expect(fs.existsSync(path.join(root, 'src', 'd.ts'))).toBe(true);
    await expect(svc.rename(root, 'src/d.ts', 'b.ts')).rejects.toThrow(/exists/i);
  });
});

describe('E13: live updates', () => {
  it('reports changed folders once per burst (debounced), and git changes', async () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'watch-'));
    fs.mkdirSync(path.join(root, 'src'));
    const events: Array<{ root: string; dirs: string[]; git: boolean }> = [];
    const watcher = new FolderWatcher((r, dirs, git) => events.push({ root: r, dirs, git }), 150);
    watcher.watch([root]);
    await new Promise((r) => setTimeout(r, 100));
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), '1');
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), '2');
    fs.writeFileSync(path.join(root, 'top.txt'), '3');
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toHaveLength(1);
    expect(events[0].root).toBe(root);
    expect(new Set(events[0].dirs)).toEqual(new Set(['src', '']));
    watcher.watch([]);
    fs.writeFileSync(path.join(root, 'later.txt'), '4');
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toHaveLength(1);
    watcher.dispose();
  });
});

describe('E13: opening files in the configured editor', () => {
  it('VS Code family: -g file:line:col; others get the file; a {file} template is filled in', () => {
    expect(editorInvocation('code', { path: 'D:\\a.ts', line: 4, col: 2 })).toEqual({ program: 'code', args: ['-g', 'D:\\a.ts:4:2'] });
    expect(editorInvocation('code', { path: 'D:\\a.ts' })).toEqual({ program: 'code', args: ['D:\\a.ts'] });
    expect(editorInvocation('"C:\\Program Files\\Cursor\\cursor.exe" --reuse-window', { path: 'D:\\a.ts', line: 3 })).toEqual({
      program: 'C:\\Program Files\\Cursor\\cursor.exe',
      args: ['--reuse-window', '-g', 'D:\\a.ts:3'],
    });
    expect(editorInvocation('notepad++', { path: 'D:\\a.ts', line: 9 })).toEqual({ program: 'notepad++', args: ['D:\\a.ts'] });
    expect(editorInvocation('subl {file}:{line}:{col}', { path: 'D:\\a b.ts', line: 9, col: 1 })).toEqual({ program: 'subl', args: ['D:\\a b.ts:9:1'] });
    expect(editorInvocation('subl {file}:{line}:{col}', { path: 'D:\\a.ts' })).toEqual({ program: 'subl', args: ['D:\\a.ts'] });
  });

  it('a .cmd editor runs through cmd.exe with every argument escaped (no shell injection from file names)', () => {
    const arg = 'D:\\x\\a&b %PATH% (1).ts';
    expect(cmdEscapeArgument(arg, false)).toBe('^"D:\\x\\a^&b^ ^%PATH^%^ ^(1^).ts^"');
    const plan = spawnPlan('C:\\VS Code\\bin\\code.cmd', ['-g', arg], 'win32');
    expect(plan.file.toLowerCase()).toMatch(/cmd(\.exe)?$/);
    expect(plan.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.args[3]).toContain('^^^&b');
    const exe = spawnPlan('C:\\Apps\\editor.exe', [arg], 'win32');
    expect(exe).toEqual({ file: 'C:\\Apps\\editor.exe', args: [arg], windowsVerbatimArguments: false });
  });

  it('the setting defaults to code', () => {
    expect(DEFAULT_SETTINGS.editorCommand).toBe('code');
  });
});

describe('E13: wiring', () => {
  it('Ctrl+Shift+E toggles the explorer', () => {
    expect(getShortcutDef('toggle-explorer')).toMatchObject({ defaults: ['Ctrl+Shift+E'], scope: 'app' });
  });

  it('folder listing and edits go to the host; trash, reveal and the editor stay in Electron', () => {
    for (const m of ['fs:list', 'fs:create', 'fs:rename', 'fs:watch', 'agents:start-here']) {
      expect(HOST_METHOD_NAMES).toContain(m);
      expect(IPC_SCHEMAS[m]).toBeDefined();
    }
    for (const m of ['sys:trash-item', 'sys:reveal-path', 'sys:open-in-editor']) {
      expect(ELECTRON_LOCAL_CHANNELS).toContain(m as never);
      expect(IPC_SCHEMAS[m]).toBeDefined();
    }
    expect(validateIpcArgs('fs:create', ['D:\\r', 'src', 'a.ts', 'file'])).toBe(true);
    expect(validateIpcArgs('fs:create', ['D:\\r', 'src', 'a.ts', 'link'])).toBe(false);
    expect(validateIpcArgs('sys:open-in-editor', ['D:\\a.ts', 3, 1])).toBe(true);
    expect(validateIpcArgs('mux:create-surface', [{ surfaceType: 'terminal', cwd: 'D:\\r\\src' }])).toBe(true);
    expect(hostEventToRenderer('fs.changed', { root: 'D:\\r', dirs: ['src'], git: false })).toEqual(['fs:changed', 'D:\\r', ['src'], false]);
  });
});
