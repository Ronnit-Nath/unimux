import fs from 'node:fs';
import path from 'node:path';
import type { ShellProfile } from '../../src/shared/types';

/**
 * Like fs.existsSync, but also true for Windows App Execution Aliases (how Microsoft Store
 * apps such as PowerShell 7 appear in %LOCALAPPDATA%\Microsoft\WindowsApps): Node can't
 * stat those reparse points, yet CreateProcess (and so node-pty) runs them fine.
 */
export function executableExists(file: string): boolean {
  if (fs.existsSync(file)) return true;
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function commandExistsInPath(exeName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exeName);
    if (executableExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function detectShellProfiles(): ShellProfile[] {
  const profiles: ShellProfile[] = [];

  if (process.platform === 'win32') {
    const pwsh =
      commandExistsInPath('pwsh.exe') ??
      [
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
        // Microsoft Store install (an App Execution Alias, often not on PATH for services)
        ...(process.env.LOCALAPPDATA
          ? [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe')]
          : []),
      ].find((p) => executableExists(p));

    if (pwsh) {
      profiles.push({
        id: 'pwsh',
        name: 'PowerShell 7',
        executable: pwsh,
        args: ['-NoLogo'],
        icon: 'terminal',
      });
    }

    const winPs =
      commandExistsInPath('powershell.exe') ??
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    if (fs.existsSync(winPs)) {
      profiles.push({
        id: 'powershell',
        name: 'Windows PowerShell',
        executable: winPs,
        args: ['-NoLogo'],
        icon: 'terminal',
      });
    }

    const gitBash = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ].find((p) => fs.existsSync(p));
    if (gitBash) {
      profiles.push({
        id: 'git-bash',
        name: 'Git Bash',
        executable: gitBash,
        args: ['--login', '-i'],
        icon: 'git-branch',
      });
    }

    const cmd = process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe';
    if (fs.existsSync(cmd)) {
      profiles.push({
        id: 'cmd',
        name: 'Command Prompt',
        executable: cmd,
        args: [],
        icon: 'square-terminal',
      });
    }

    const wsl = commandExistsInPath('wsl.exe');
    if (wsl) {
      profiles.push({
        id: 'wsl',
        name: 'WSL',
        executable: wsl,
        args: [],
        icon: 'server',
      });
    }
  } else {
    const defaultShell = process.env.SHELL || '/bin/bash';
    profiles.push({
      id: 'default',
      name: path.basename(defaultShell),
      executable: defaultShell,
      args: ['-l'],
      icon: 'terminal',
    });
    for (const candidate of ['/bin/zsh', '/bin/bash', '/usr/bin/fish']) {
      if (candidate !== defaultShell && fs.existsSync(candidate)) {
        profiles.push({
          id: path.basename(candidate),
          name: path.basename(candidate),
          executable: candidate,
          args: ['-l'],
          icon: 'terminal',
        });
      }
    }
  }

  return profiles;
}

export function resolveShellProfile(
  profiles: ShellProfile[],
  requestedId?: string,
  defaultShellId?: string,
): ShellProfile {
  const id = requestedId && requestedId !== 'auto' ? requestedId : defaultShellId;
  if (id && id !== 'auto') {
    const match = profiles.find((p) => p.id === id);
    if (match) return match;
  }
  return (
    profiles[0] ?? {
      id: 'fallback',
      name: process.platform === 'win32' ? 'PowerShell' : 'Shell',
      executable: process.platform === 'win32' ? 'powershell.exe' : '/bin/sh',
      args: [],
    }
  );
}
