import path from 'node:path';

/**
 * G1: what Unimux.exe was started for. package.json's `main` is entry.js, which picks one:
 *   app        the normal app (index.js)
 *   hook       `Unimux.exe <install>\...\bin\unimux.js hook <agent> <event>`: an agent hook (B2)
 *              in a packaged build on a machine without Node.js. Hooks are exec-form commands
 *              with no way to set ELECTRON_RUN_AS_NODE, so the app runs the CLI itself and
 *              exits; the CLI always exits on its own for `hook`. (Electron's GUI mode writes
 *              one empty line to a piped stdout first; agents ignore whitespace-only output.)
 *   uninstall  `Unimux.exe --unimux-uninstall`: run by the NSIS uninstaller (not for updates) to
 *              remove what Unimux added outside its folder (agent hooks, the Explorer menu entry).
 * Only our own bin/unimux.js counts as a hook script: another path is never loaded.
 */
export type EntryMode = 'app' | 'hook' | 'uninstall';

export const UNINSTALL_SWITCH = '--unimux-uninstall';

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export function entryMode(argv: readonly string[], cliScript: string): EntryMode {
  if (argv.length >= 3 && samePath(argv[1], cliScript) && argv[2] === 'hook') return 'hook';
  if (argv.slice(1).includes(UNINSTALL_SWITCH)) return 'uninstall';
  return 'app';
}
