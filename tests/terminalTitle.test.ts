import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-title-'));

vi.mock('electron', () => ({
  app: { getPath: () => tmpRoot },
}));

import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { findPane } from '../src/shared/splitTree';
import {
  autoTerminalTitle,
  folderLabel,
  isShellDefaultTitle,
  shellLabel,
} from '../src/shared/terminalTitle';
import type { ShellProfile, TerminalSurface } from '../src/shared/types';

describe('tab titles: helpers', () => {
  it('names the shell by its executable, without path or .exe', () => {
    expect(shellLabel('C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe('powershell');
    expect(shellLabel('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh');
    expect(shellLabel('C:\\Program Files\\Git\\bin\\bash.exe')).toBe('bash');
    expect(shellLabel('C:\\Windows\\System32\\CMD.EXE')).toBe('cmd');
    expect(shellLabel('/bin/zsh')).toBe('zsh');
  });

  it('uses the last folder of the cwd', () => {
    expect(folderLabel('C:\\Users\\Jane Doe')).toBe('Jane Doe');
    expect(folderLabel('D:\\Builds\\my web app\\')).toBe('my web app');
    expect(folderLabel('/home/me/project')).toBe('project');
    expect(folderLabel('C:\\')).toBe('C:\\');
    expect(folderLabel('/')).toBe('/');
    expect(folderLabel('')).toBe('Terminal');
  });

  it('combines folder and shell', () => {
    expect(autoTerminalTitle('C:\\Users\\Jane Doe', 'powershell')).toBe('Jane Doe · powershell');
    expect(autoTerminalTitle('C:\\work', undefined)).toBe('work');
  });

  it('recognises titles a shell sets for itself (exe paths, MSYS cwd titles)', () => {
    for (const t of [
      'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe\\pwsh.exe',
      'Administrator: C:\\WINDOWS\\system32\\cmd.exe',
      'C:\\WINDOWS\\system32\\cmd.exe - ping  localhost',
      'pwsh.exe',
      'MINGW64:/c/Users/me',
      'UCRT64:/d/work',
      '',
      '   ',
    ]) {
      expect(isShellDefaultTitle(t), t).toBe(true);
    }
  });

  it('keeps titles that programs set on purpose', () => {
    for (const t of ['✳ Claude Code', 'vim README.md', 'npm run dev', 'htop', 'user@host: ~/src']) {
      expect(isShellDefaultTitle(t), t).toBe(false);
    }
  });
});

describe('tab titles: terminal surfaces', () => {
  const profiles: ShellProfile[] = [
    { id: 'powershell', name: 'Windows PowerShell', executable: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: [] },
    { id: 'git-bash', name: 'Git Bash', executable: 'C:\\Program Files\\Git\\bin\\bash.exe', args: [] },
  ];

  function setup(dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'))) {
    const mux = new MuxStateManager(new SessionStore(dir), profiles, 'test');
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    const surface = () => mux.getSurface(sid) as TerminalSurface;
    return { mux, ws, sid, surface, dir };
  }

  it('a new terminal is titled "<folder> · <shell>"', () => {
    const { mux, ws, surface } = setup();
    expect(surface().title).toBe(`${path.basename(os.homedir())} · powershell`);
    const split = mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right', shellProfileId: 'git-bash' })!;
    expect(split.surface.title).toBe(`${path.basename(ws.cwd)} · bash`);
  });

  it('follows the folder when the shell reports a new cwd', () => {
    const { mux, sid, surface } = setup();
    mux.updateSurface(sid, { cwd: 'D:\\Builds\\app' });
    expect(surface().title).toBe('app · powershell');
  });

  it('ignores the exe-path title ConPTY reports, but shows a title a program sets', () => {
    const { mux, sid, surface } = setup();
    mux.updateSurface(sid, { cwd: 'D:\\Builds\\app' });
    mux.setTerminalProgramTitle(sid, 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(surface().title).toBe('app · powershell');

    mux.setTerminalProgramTitle(sid, '✳ Claude Code');
    expect(surface().title).toBe('✳ Claude Code');
    // A cwd change while the program runs doesn't hide its title.
    mux.updateSurface(sid, { cwd: 'D:\\Builds\\other' });
    expect(surface().title).toBe('✳ Claude Code');
    // The program ended (shell integration): back to folder · shell.
    mux.setTerminalProgramTitle(sid, undefined);
    expect(surface().title).toBe('other · powershell');
  });

  it('a renamed tab keeps its custom name', () => {
    const { mux, sid, surface } = setup();
    mux.renameSurface(sid, 'build');
    mux.updateSurface(sid, { cwd: 'D:\\x' });
    mux.setTerminalProgramTitle(sid, 'vim');
    expect(surface().customTitle).toBe('build');
  });

  it('does not broadcast when nothing changed', () => {
    const { mux, sid } = setup();
    mux.setTerminalProgramTitle(sid, 'vim');
    const changed = vi.fn();
    mux.on('changed', changed);
    mux.setTerminalProgramTitle(sid, 'vim');
    mux.setTerminalProgramTitle(sid, 'C:\\WINDOWS\\system32\\cmd.exe');
    mux.setTerminalProgramTitle(sid, 'C:\\WINDOWS\\system32\\cmd.exe');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('restored sessions get fresh titles, not the previous run\'s', () => {
    const first = setup();
    first.mux.updateSurface(first.sid, { cwd: 'D:\\Builds\\app' });
    first.mux.setTerminalProgramTitle(first.sid, 'vim');
    first.mux.flushSave();
    const again = new MuxStateManager(new SessionStore(first.dir), profiles, 'test');
    const s = again.getSurface(first.sid) as TerminalSurface;
    expect(s.title).toBe('app · powershell');
    expect(s.programTitle).toBeUndefined();
  });
});
