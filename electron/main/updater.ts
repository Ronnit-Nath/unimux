import type { QuitPromptModel } from '../../src/shared/background';

/**
 * G1: updates from GitHub Releases (electron-updater), for installed builds only (a portable zip
 * doesn't update itself; see isInstalledBuild). An update downloads in the background and is
 * never installed on its own: installing replaces Unimux.exe, which the background host runs on,
 * so it stops the host and every agent in it. The user picks the moment ("Restart and Update"
 * in the dialog or the tray); the host is shut down properly first (layout, scrollback and resume
 * offers are saved, C2), then the installer runs silently and starts Unimux again.
 */

export const UPDATE_CHECK_DELAY_MS = 15_000;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UpdateDialogModel {
  message: string;
  detail: string;
  buttons: [string, string];
}

/** The "ready to install" question; `running` is what quitting would stop (null when nothing). */
export function updateDialogModel(version: string, running: QuitPromptModel | null): UpdateDialogModel {
  const detail = running
    ? `Installing restarts Unimux and stops the background host: ${running.count} still running will stop. ` +
      'Your layout and scrollback come back, and agents can be resumed.'
    : 'Installing restarts Unimux. Your layout and scrollback come back.';
  return { message: `Unimux ${version} is ready to install.`, detail, buttons: ['Restart and Update', 'Later'] };
}

/**
 * One short line for main.log. electron-updater's HTTP errors carry the whole response,
 * headers and cookies included: "404 "method: GET url: https://github.com/.../releases.atom ...".
 */
export function updateErrorLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const status = /^(\d{3})\b/.exec(text)?.[1];
  const url = /url: (\S+?)(?:\\n|\s|"|$)/.exec(text)?.[1];
  if (status && url) return `HTTP ${status} from ${url}`;
  return text.split(/\r?\n/)[0].slice(0, 200);
}

/** The part of electron-updater's autoUpdater this uses. */
export interface UpdaterBackend {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface AppUpdaterDeps {
  backend: UpdaterBackend;
  log(message: string): void;
  /** Asks whether to install now; true = install. */
  ask(version: string): Promise<boolean>;
  /** Stops the host properly and marks the app as quitting. */
  beforeInstall(): Promise<void>;
  /** The tray shows "Restart to Update" from now on. */
  onReady(version: string): void;
  setTimeout(fn: () => void, ms: number): unknown;
  setInterval(fn: () => void, ms: number): unknown;
}

export class AppUpdater {
  private ready: string | null = null;
  private asked = new Set<string>();
  private installing = false;

  constructor(private readonly deps: AppUpdaterDeps) {
    deps.backend.autoDownload = true;
    deps.backend.autoInstallOnAppQuit = false;
    // electron-updater both emits 'error' and rejects checkForUpdates: logged here only.
    deps.backend.on('error', (err) => deps.log(`update check failed: ${updateErrorLine(err)}`));
    deps.backend.on('update-downloaded', (info) => this.downloaded(info.version));
  }

  get readyVersion(): string | null {
    return this.ready;
  }

  start(): void {
    const check = () => {
      if (this.ready) return;
      this.deps.backend.checkForUpdates().catch(() => undefined);
    };
    this.deps.setTimeout(check, UPDATE_CHECK_DELAY_MS);
    this.deps.setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  }

  private downloaded(version: string): void {
    this.ready = version;
    this.deps.log(`update ${version} downloaded`);
    this.deps.onReady(version);
    if (this.asked.has(version)) return;
    this.asked.add(version);
    void this.deps.ask(version).then((yes) => (yes ? this.install() : undefined));
  }

  /** Installs the downloaded update now (the tray's "Restart to Update"). */
  async install(): Promise<void> {
    if (!this.ready || this.installing) return;
    this.installing = true;
    this.deps.log(`installing update ${this.ready}`);
    try {
      await this.deps.beforeInstall();
    } catch (err) {
      this.deps.log(`stopping the host before the update failed: ${(err as Error)?.message ?? String(err)}`);
    }
    this.deps.backend.quitAndInstall(true, true);
  }
}
