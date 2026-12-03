import { execFile } from 'node:child_process';

/**
 * E14: "Open in Unimux" in Windows File Explorer's right-click menu (folders and a folder's
 * background), per user (HKCU, no admin) and removed again when the setting is turned off.
 * Electron main applies it when `settings.explorerContextMenu` changes. UNIMUX_EXPLORER_REG_ROOT
 * moves the keys elsewhere (tests and live checks never touch the real Explorer menu).
 */

export const EXPLORER_REG_ROOT = 'HKCU\\Software\\Classes';

export interface ExplorerLaunch {
  /** The executable Explorer starts (Unimux.exe, or electron.exe in a dev run). */
  exe: string;
  /** Arguments before --open-folder: the app folder in a dev run, a non-default user data folder. */
  appArgs: string[];
}

const quote = (s: string) => `"${s.replace(/"/g, '')}"`;

/** reg.exe argument lists that add or remove the entries. */
export function explorerMenuCommands(action: 'add' | 'remove', launch: ExplorerLaunch, root = EXPLORER_REG_ROOT): string[][] {
  const keys = [`${root}\\Directory\\shell\\Unimux`, `${root}\\Directory\\Background\\shell\\Unimux`];
  if (action === 'remove') return keys.map((k) => ['delete', k, '/f']);
  // One token, so Chromium keeps it together in a second instance's argv (which it may reorder).
  const command = [quote(launch.exe), ...launch.appArgs.map(quote), '--open-folder="%V"'].join(' ');
  return keys.flatMap((k) => [
    ['add', k, '/ve', '/d', 'Open in Unimux', '/f'],
    ['add', k, '/v', 'Icon', '/d', launch.exe, '/f'],
    ['add', `${k}\\command`, '/ve', '/d', command, '/f'],
  ]);
}

function reg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('reg.exe', args, { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}

/** Adds or removes the entries; removing ones that aren't there is fine. */
export async function applyExplorerMenu(enabled: boolean, launch: ExplorerLaunch, root = process.env.UNIMUX_EXPLORER_REG_ROOT || EXPLORER_REG_ROOT): Promise<void> {
  if (process.platform !== 'win32') return;
  for (const args of explorerMenuCommands(enabled ? 'add' : 'remove', launch, root)) {
    try {
      await reg(args);
    } catch (err) {
      if (enabled) throw err;
    }
  }
}
