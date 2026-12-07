import path from 'node:path';
import { SHELL_INTEGRATION_DIR_NAME } from './shellIntegration';

/**
 * G1: where things live in a dev checkout and in an installed (packaged) build, and how the two
 * stay apart. Plain Node: the host uses it and must never import Electron.
 *
 * Packaged layout (electron-builder, asar):
 *   <install>/Unimux.exe
 *   <install>/resources/app.asar                 dist/, dist-electron/, package.json, node_modules
 *   <install>/resources/app.asar.unpacked/bin    the CLI (on every pane's PATH)
 *   <install>/resources/app.asar.unpacked/shell-integration
 *   <install>/resources/icon.ico, icon.png       (extraResources)
 * A dev checkout has bin/, shell-integration/ and build/icon.* in the project root.
 */

/** electron-builder `appId`; also the installed app's AppUserModelID (taskbar, notifications). */
export const APP_ID = 'com.unimux.app';
/** The executable electron-builder names after `productName`. */
export const APP_EXE = 'Unimux.exe';

export interface AppIdentity {
  dev: boolean;
  /** Windows AppUserModelID: dev windows don't group with the installed app on the taskbar. */
  appUserModelId: string;
  /**
   * The user data folder's name under %APPDATA%: settings, session, control.json, the host lock.
   * A dev run gets its own, so it has its own host and pipe and runs beside the installed app.
   */
  userDataName: string;
  /** The Explorer context-menu key (HKCU\Software\Classes\Directory\[Background\]shell\<key>). */
  explorerKey: string;
  explorerLabel: string;
}

export function appIdentity(isPackaged: boolean): AppIdentity {
  return isPackaged
    ? { dev: false, appUserModelId: APP_ID, userDataName: 'Unimux', explorerKey: 'Unimux', explorerLabel: 'Open in Unimux' }
    : {
        dev: true,
        appUserModelId: `${APP_ID}.dev`,
        userDataName: 'Unimux-dev',
        explorerKey: 'UnimuxDev',
        explorerLabel: 'Open in Unimux (dev)',
      };
}

/**
 * The real folder of a path inside app.asar: programs a shell runs (the CLI) and files handed to
 * one (bash's --init-file) must exist on disk, so electron-builder unpacks them next to the
 * archive. Paths outside an archive come back unchanged.
 */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar(?=$|[\\/])/i, '$1app.asar.unpacked');
}

/** bin/ and shell-integration/ for a project root (app.asar in a packaged build). */
export function resourceDirs(projectRoot: string): { binDir: string; shellIntegrationDir: string } {
  const root = unpackedPath(projectRoot);
  return { binDir: path.join(root, 'bin'), shellIntegrationDir: path.join(root, SHELL_INTEGRATION_DIR_NAME) };
}

/** The app icon: copied next to app.asar in a packaged build, build/ in a dev checkout. */
export function appIconPath(opts: { isPackaged: boolean; projectRoot: string; resourcesPath: string }, ext: 'ico' | 'png' = 'ico'): string {
  return opts.isPackaged ? path.join(opts.resourcesPath, `icon.${ext}`) : path.join(opts.projectRoot, 'build', `icon.${ext}`);
}

/** The CLI script hooks and wrappers run (unpacked in a packaged build). */
export function cliScriptPath(projectRoot: string): string {
  return path.join(resourceDirs(projectRoot).binDir, 'unimux.js');
}

/**
 * An NSIS install has the uninstaller next to the exe; a portable zip doesn't. Only an installed
 * build updates itself (the updater would otherwise install a second copy elsewhere).
 */
export function isInstalledBuild(opts: { isPackaged: boolean; execPath: string; exists: (p: string) => boolean }): boolean {
  if (!opts.isPackaged) return false;
  return opts.exists(path.join(path.dirname(opts.execPath), 'Uninstall Unimux.exe'));
}
