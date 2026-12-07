import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { quitPromptModel, trayStatus } from '../../src/shared/background';
import { isAllowedBrowserUrl } from '../../src/shared/urlPolicy';
import type { BrowserBridgeRequest, BrowserBridgeResponse, MuxStateSnapshot, RendererErrorReport } from '../../src/shared/types';
import { AgentHookInstaller, findNodeExecutable, type HookAction, type HookAgent } from './agentHooks';
import { readControlFile } from './controlFile';
import { appMenuTemplate } from './appMenu';
import { HostClient, splitForPipe } from './hostClient';
import { FIRE_AND_FORGET_CHANNELS, FORWARDED_CHANNELS, hostEventToRenderer } from './hostBridge';
import { connectOrStartHost, HostOutdatedError, hostSpawnSpec, type HostLaunchDeps } from './hostLauncher';
import { HostSupervisor, type LostChoice } from './hostSupervisor';
import {
  BROWSER_PARTITION,
  decidePermission,
  hardenWebviewAttach,
  isSafeExternalUrl,
  isTrustedIpcSender,
  mainWindowWebPreferences,
  resolveRendererTarget,
  validateIpcArgs,
  type IpcSenderInfo,
  type RendererTarget,
} from './security';
import { ShortcutRouter } from './shortcutRouter';
import { applyExplorerMenu, type ExplorerLaunch } from './explorerMenu';
import { openFolderArg } from '../../src/shared/folders';
import { explorerRoots, isInsideFolder } from '../../src/shared/fileTree';
import { openInEditor } from './editorLauncher';
import { normalizeSnapshot } from '../../src/shared/snapshotCompat';
import { createFileLog, RendererErrorLog } from './fileLog';
import { hostBuildMismatch } from './hostBuild';
import { friendlyHostError } from './hostErrors';
import { defaultSavePath } from './saveText';
import { appIconPath, appIdentity, cliScriptPath, isInstalledBuild } from './appPaths';
import { AppUpdater, updateDialogModel, type UpdaterBackend } from './updater';
import { refreshPathFromRegistry } from './registryPath';

/**
 * C1: the Electron app is a client of the background host (electron/host/), which owns every
 * PTY, the state and the control pipe. This process keeps the window, the tray, keyboard
 * shortcuts, browser panes, dialogs and desktop notifications, and forwards the renderer's
 * calls to the host. Closing the window keeps the app in the tray; quitting asks whether
 * running agents keep going in the background.
 */

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let rendererTarget: RendererTarget | null = null;
let snapshot: MuxStateSnapshot | null = null;
let shortcutsJson = '';
let trayText = '';
/** Set once the app is really quitting: the window may close instead of hiding. */
let quitting = false;

/**
 * G1: a dev run (unpackaged) keeps its own user data folder, so it has its own host, pipe,
 * control.json and single-instance lock, and runs beside the installed app. --user-data-dir
 * still wins (tests, live checks).
 */
const identity = appIdentity(app.isPackaged);
if (identity.dev && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), identity.userDataName));
}
if (process.platform === 'win32') app.setAppUserModelId(identity.appUserModelId);

/** G1: installed builds only (null in a dev run or a portable zip). */
let updater: AppUpdater | null = null;

const shortcutRouter = new ShortcutRouter();
/** Browser bridge requests from the host waiting for the renderer: requestId -> host replyId. */
const pendingBrowserReplies = new Map<string, string>();

const supervisor = new HostSupervisor({
  connect: () => connectOrStartHost(launchDeps()),
  onLost: askAfterHostLost,
});

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

function resolveProjectRoot(): string {
  // dist-electron/electron/main/index.js -> project root is 3 levels up
  return path.resolve(__dirname, '..', '..', '..');
}

function host(): HostClient {
  const client = supervisor.client;
  if (!client) throw new Error('Not connected to the Unimux background host');
  return client;
}

const ignore = () => {};

// main.log next to host.log; created on first use, once --user-data-dir has set the folder.
let mainLogWriter: ((message: string) => void) | null = null;
function mainLog(message: string): void {
  mainLogWriter ??= createFileLog(app.getPath('userData'), 'main.log');
  mainLogWriter(message);
}
const rendererErrors = new RendererErrorLog(mainLog);

/** Why the attached host doesn't run this build's code, or null when it does (checked on attach). */
let hostOutdated: string | null = null;

function launchDeps(): HostLaunchDeps {
  const userDataDir = app.getPath('userData');
  const controlFile = path.join(userDataDir, 'control.json');
  return {
    readControlFile: () => readControlFile(controlFile),
    isAlive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    connect: (socketPath, token) => HostClient.connect(socketPath, token),
    spawnHost: () => {
      const spec = hostSpawnSpec({
        execPath: process.execPath,
        hostScript: path.join(__dirname, '..', 'host', 'hostMain.js'),
        userDataDir,
        env: process.env,
      });
      const child = spawn(spec.command, spec.args, spec.options);
      if (!spec.printsPid) {
        child.on('error', ignore);
        child.unref();
        return child.pid ?? 0;
      }
      // Windows: a short-lived launcher prints the host's pid (see hostSpawnSpec).
      return new Promise<number>((resolve) => {
        let out = '';
        child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
        child.on('error', () => resolve(0));
        child.on('close', () => resolve(Number.parseInt(out.trim(), 10) || 0));
      });
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  };
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** Tells the host whether the window has the focus (B3 interrupts only when it doesn't). */
function reportFocus(): void {
  const focused = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused());
  supervisor.client?.call('client:focus', focused).catch(ignore);
}

/** A Windows toast. Clicking it focuses `surfaceId` (B3), or the latest unread alert. */
function showDesktopNotification(title: string, body: string, opts: { surfaceId?: string; silent?: boolean } = {}): void {
  try {
    if (!Notification.isSupported()) return;
    const notif = new Notification({ title, body, silent: opts.silent ?? false });
    notif.on('click', () => {
      showWindow();
      const client = supervisor.client;
      if (!client) return;
      const surface = opts.surfaceId ? snapshot?.surfaces[opts.surfaceId] : undefined;
      // E2: a waiting agent's toast opens its quick reply, without switching panes.
      if (surface?.type === 'terminal' && surface.agent?.state === 'waiting') sendToRenderer('mux:quick-reply', surface.id);
      else if (surface) client.call('mux:select-surface', surface.id).catch(ignore);
      else client.call('mux:jump-unread').catch(ignore);
    });
    notif.show();
  } catch {
    // Ignore OS notification failures
  }
}

function handleShortcutInput(event: Electron.Event, input: Electron.Input): void {
  // Same map the xterm key handler skips with (src/shared/shortcuts.ts).
  const action = shortcutRouter.route({
    type: input.type,
    key: input.key,
    code: input.code,
    ctrl: input.control,
    meta: input.meta,
    shift: input.shift,
    alt: input.alt,
  });
  if (action) {
    event.preventDefault();
    sendToRenderer('mux:shortcut', action);
  }
}

function openExternalIfSafe(url: string): void {
  if (isSafeExternalUrl(url)) void shell.openExternal(url);
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  rendererTarget = resolveRendererTarget({
    isPackaged: app.isPackaged,
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    indexHtml: path.join(resolveProjectRoot(), 'dist', 'index.html'),
  });
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 880,
    minHeight: 560,
    backgroundColor: '#0d0f14',
    icon: iconPath('ico'),
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    show: false,
    webPreferences: mainWindowWebPreferences(path.join(__dirname, '..', 'preload', 'index.js')),
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // C1: closing the window keeps the app (and every agent) running in the tray.
  // A renderer that dies leaves a blank window: say why in main.log.
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    mainLog(`renderer process gone: ${details.reason} (exit code ${details.exitCode})`);
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    mainLog(`preload error in ${preloadPath}: ${error?.stack ?? String(error)}`);
  });
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow?.hide();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // B3: the taskbar flash stops once the user is back.
  mainWindow.on('focus', () => {
    mainWindow?.flashFrame(false);
    reportFocus();
  });
  mainWindow.on('blur', reportFocus);
  mainWindow.on('show', reportFocus);
  mainWindow.on('hide', reportFocus);
  mainWindow.on('maximize', () => sendToRenderer('win:maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('win:maximized', false));

  mainWindow.webContents.on('before-input-event', handleShortcutInput);
  // A renderer reload must never leave shortcuts switched off by an unfinished key recording.
  mainWindow.webContents.on('did-finish-load', () => {
    shortcutRouter.setRecording(false);
    // E7: a reloaded renderer has no broadcast on.
    shortcutRouter.setBroadcast(false);
  });

  // The app page never navigates (dropped files, injected links, ...).
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  // Every <webview> is checked and locked down before it attaches (see hardenWebviewAttach).
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!hardenWebviewAttach(webPreferences as Record<string, unknown>, params)) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalIfSafe(url);
    return { action: 'deny' };
  });

  if (rendererTarget.kind === 'url') {
    void mainWindow.loadURL(rendererTarget.url);
  } else {
    void mainWindow.loadFile(rendererTarget.path);
  }
}

/** build/icon.* (G1: next to app.asar in a packaged build). */
function iconPath(ext: 'ico' | 'png'): string {
  return appIconPath({ isPackaged: app.isPackaged, projectRoot: resolveProjectRoot(), resourcesPath: process.resourcesPath }, ext);
}

function trayImage(): Electron.NativeImage {
  // Windows picks the small-icon size from the .ico; elsewhere the PNG is scaled down.
  const image = nativeImage.createFromPath(iconPath(process.platform === 'win32' ? 'ico' : 'png'));
  return process.platform === 'win32' ? image : image.resize({ width: 16, height: 16 });
}

/** C1 tray: "N running, M waiting", Open and Quit. */
function updateTray(): void {
  if (!tray) return;
  const text = snapshot ? trayStatus(snapshot) : 'Starting…';
  const update = updater?.readyVersion ?? null;
  if (`${text}|${update}` === trayText) return;
  trayText = `${text}|${update}`;
  tray.setToolTip(`Unimux: ${text}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: text, enabled: false },
      { type: 'separator' },
      { label: 'Open Unimux', click: showWindow },
      ...(update ? [{ label: `Restart to Update (${update})`, click: () => void updater?.install() }] : []),
      { label: 'Quit Unimux', click: () => void requestQuit() },
    ]),
  );
}

function createTray(): void {
  tray = new Tray(trayImage());
  tray.on('click', showWindow);
  updateTray();
}

/**
 * C1: quitting asks whether running agents (and commands) keep going in the background host,
 * or stop with the app. Nothing running: no question, the host stops too.
 */
async function requestQuit(): Promise<void> {
  if (quitting) return;
  const client = supervisor.client;
  const model = client && snapshot ? quitPromptModel(snapshot) : null;
  let stop = true;
  if (model) {
    showWindow();
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: 'Quit Unimux',
      message: `${model.count} still running in Unimux.`,
      detail:
        'Kept running, they carry on in the background, and Unimux picks them up again (with their output) when you open it. ' +
        'Stop all ends them now.',
      buttons: [model.keepLabel, model.stopLabel, 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    };
    const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
    if (response === 2) return;
    stop = response === 1;
  }
  quitting = true;
  if (stop) await supervisor.stopHost();
  else supervisor.detach();
  app.quit();
}

async function askAfterHostLost(): Promise<LostChoice> {
  if (quitting) return 'quit';
  showWindow();
  const options: Electron.MessageBoxOptions = {
    type: 'error',
    title: 'Unimux background host stopped',
    message: 'The Unimux background host stopped unexpectedly.',
    detail:
      'The terminals and agents it was running have ended. Restart it to get your workspaces back with new shells. ' +
      "If this keeps happening, host.log in Unimux's data folder may say why.",
    buttons: ['Restart host', 'Quit Unimux'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
  return response === 0 ? 'restart' : 'quit';
}

/** E14: what Explorer's "Open in Unimux" starts: this app (and, in a dev run, its folder). */
function explorerLaunch(): ExplorerLaunch {
  const appArgs = app.isPackaged ? [] : [app.getAppPath()];
  if (app.commandLine.hasSwitch('user-data-dir')) appArgs.push(`--user-data-dir=${app.getPath('userData')}`);
  return { exe: process.execPath, appArgs, key: identity.explorerKey, label: identity.explorerLabel };
}

/** The Explorer entry as last applied (undefined until the first snapshot). */
let explorerMenuApplied: boolean | undefined;

function syncExplorerMenu(enabled: boolean): void {
  if (enabled === explorerMenuApplied) return;
  const first = explorerMenuApplied === undefined;
  explorerMenuApplied = enabled;
  // At launch only a turned-on entry is rewritten (the app may have moved); off needs no work.
  if (first && !enabled) return;
  applyExplorerMenu(enabled, explorerLaunch()).catch((err) => console.error('Explorer menu:', err));
}

/** E14: a folder from Explorer (`--open-folder <path>`), opened once the host answers. */
let pendingOpenFolder: string | undefined = openFolderArg(process.argv);

function openPendingFolder(): void {
  const folder = pendingOpenFolder;
  const client = supervisor.client;
  if (!folder || !client) return;
  pendingOpenFolder = undefined;
  client.call('folders:open', folder).catch((err: unknown) => {
    dialog.showErrorBox('Unimux', `Couldn't open ${folder}: ${err instanceof Error ? err.message : String(err)}`);
  });
}

function applySnapshot(next: MuxStateSnapshot): void {
  snapshot = next;
  syncExplorerMenu(next.settings?.explorerContextMenu === true);
  const json = JSON.stringify(next.settings?.shortcuts ?? {});
  if (json !== shortcutsJson) {
    shortcutsJson = json;
    shortcutRouter.setOverrides(next.settings?.shortcuts ?? {});
  }
  updateTray();
}

async function onHostConnected(client: HostClient, { restarted }: { restarted: boolean }): Promise<void> {
  let firstState = true;
  client.on('event', (event: string, data: unknown) => {
    if (event === 'state') {
      // A host started before an update may lack newer fields (normalizeSnapshot).
      applySnapshot(normalizeSnapshot(data as MuxStateSnapshot));
      sendToRenderer('mux:state', snapshot);
      // A new host after a crash: every terminal runs a new PTY, so the renderer starts over.
      if (firstState && restarted) {
        for (const s of Object.values(snapshot!.surfaces)) if (s.type === 'terminal') sendToRenderer('pty:reset', s.id);
      }
      if (firstState) openPendingFolder();
      firstState = false;
      return;
    }
    const forward = hostEventToRenderer(event, data);
    if (forward) {
      sendToRenderer(...forward);
      return;
    }
    handleHostRequest(client, event, data as Record<string, unknown>);
  });
  const info = await client.subscribe();
  // An update or rebuild since the host started: the window offers to restart it.
  hostOutdated = hostBuildMismatch(info, path.join(resolveProjectRoot(), 'dist-electron'));
  if (hostOutdated) mainLog(`attached to host ${info.pid}: ${hostOutdated}`);
  sendToRenderer('host:status', { outdated: hostOutdated });
  reportFocus();
}

/** Things only the window can do, asked by the host. */
function handleHostRequest(client: HostClient, event: string, data: Record<string, unknown>): void {
  if (event === 'alert') {
    if (data.kind === 'toast') {
      showDesktopNotification(String(data.title ?? ''), String(data.body ?? ''), {
        surfaceId: typeof data.surfaceId === 'string' ? data.surfaceId : undefined,
        silent: data.silent === true,
      });
    } else if (data.kind === 'flash') {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
    } else if (data.kind === 'beep') {
      shell.beep();
    }
  } else if (event === 'focus-window') {
    showWindow();
  } else if (event === 'browser.request') {
    const req = data.request as BrowserBridgeRequest;
    pendingBrowserReplies.set(req.requestId, String(data.replyId));
    sendToRenderer('browser:bridge-request', req);
    setTimeout(() => pendingBrowserReplies.delete(req.requestId), 10_000);
  } else if (event === 'confirm.request' && data.kind === 'browser-eval') {
    void confirmBrowserEval(String(data.script ?? '')).then((answer) =>
      client.request('app.reply', { replyTo: data.replyId, value: answer }).catch(ignore),
    );
  }
}

const PERMISSION_LABELS: Record<string, string> = {
  media: 'your camera or microphone',
  geolocation: 'your location',
  notifications: 'desktop notifications',
  midi: 'MIDI devices',
  midiSysex: 'MIDI devices',
  'display-capture': 'screen capture',
  pointerLock: 'mouse lock',
  'idle-detection': 'idle detection',
  'window-management': 'window management',
  'clipboard-read': 'your clipboard',
};

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

async function askBrowserPermission(origin: string, permission: string): Promise<{ allow: boolean; remember: boolean }> {
  if (!mainWindow || mainWindow.isDestroyed()) return { allow: false, remember: false };
  const { response, checkboxChecked } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'Permission request',
    message: `${origin} wants to use ${PERMISSION_LABELS[permission] ?? permission}.`,
    detail: 'This request comes from a browser pane. Deny it unless you trust this site.',
    buttons: ['Deny', 'Allow'],
    defaultId: 0,
    cancelId: 0,
    checkboxLabel: 'Remember for this session',
    noLink: true,
  });
  return { allow: response === 1, remember: checkboxChecked };
}

/** Default-deny permissions for the app and for browser panes (see decidePermission). */
function installSessionPolicies(): void {
  const appSession = session.defaultSession;
  appSession.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(decidePermission(permission, 'app') === 'allow'),
  );
  appSession.setPermissionCheckHandler((_wc, permission) => decidePermission(permission, 'app') === 'allow');

  const browserSession = session.fromPartition(BROWSER_PARTITION);
  const remembered = new Map<string, boolean>();
  browserSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const decision = decidePermission(permission, 'browser');
    if (decision !== 'ask') {
      callback(decision === 'allow');
      return;
    }
    const origin = originOf(details.requestingUrl || wc.getURL());
    const key = `${origin}|${permission}`;
    const known = remembered.get(key);
    if (known !== undefined) {
      callback(known);
      return;
    }
    void askBrowserPermission(origin, permission).then(({ allow, remember }) => {
      if (remember) remembered.set(key, allow);
      callback(allow);
    });
  });
  browserSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (decidePermission(permission, 'browser') === 'allow') return true;
    return remembered.get(`${originOf(requestingOrigin)}|${permission}`) === true;
  });
  browserSession.setDevicePermissionHandler(() => false);
  // Browser panes can't read local files, whatever URL reaches them.
  try {
    browserSession.protocol.handle('file', () => new Response('Blocked by Unimux', { status: 403 }));
  } catch {
    // navigation guards still refuse file: URLs
  }
}

async function confirmBrowserEval(script: string): Promise<'deny' | 'once' | 'session'> {
  if (!mainWindow || mainWindow.isDestroyed()) return 'deny';
  showWindow();
  const shown = script.length > 4000 ? `${script.slice(0, 4000)}\n…` : script;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Run script in browser pane?',
    message: 'A program wants to run JavaScript in a browser pane (unimux browser eval).',
    detail: shown || '(empty script)',
    buttons: ['Deny', 'Run Once', 'Allow for This Session'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 2 ? 'session' : response === 1 ? 'once' : 'deny';
}

function ipcSenderInfo(event: IpcMainEvent | IpcMainInvokeEvent): IpcSenderInfo | null {
  const frame = event.senderFrame;
  if (!frame || !mainWindow || mainWindow.isDestroyed()) return null;
  return { isMainWindow: event.sender === mainWindow.webContents, isMainFrame: frame.parent === null, url: frame.url };
}

/** Every IPC call must come from the app page in the main window, with valid arguments. */
function acceptIpc(channel: string, event: IpcMainEvent | IpcMainInvokeEvent, args: unknown[]): boolean {
  return (
    rendererTarget !== null &&
    isTrustedIpcSender(ipcSenderInfo(event), rendererTarget) &&
    validateIpcArgs(channel, args)
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type IpcFn = (...args: any[]) => unknown;

function ipcHandle(channel: string, fn: IpcFn): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!acceptIpc(channel, event, args)) throw new Error(`Rejected IPC call: ${channel}`);
    return fn(...args);
  });
}

function ipcOn(channel: string, fn: IpcFn): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (acceptIpc(channel, event, args)) fn(...args);
  });
}

function registerIpcHandlers(): void {
  // C1: state, PTYs and layout live in the host. Checked here, then forwarded as app.call.
  for (const channel of FORWARDED_CHANNELS) {
    if (channel === 'pty:write') {
      // The pipe takes at most 1 MiB per message: big pastes go in pieces, in order.
      ipcOn(channel, (surfaceId: string, data: string) => {
        const client = supervisor.client;
        if (!client) return;
        for (const piece of splitForPipe(data)) client.call('pty:write', surfaceId, piece).catch(ignore);
      });
    } else if (FIRE_AND_FORGET_CHANNELS.has(channel)) {
      ipcOn(channel, (...args: unknown[]) => supervisor.client?.call(channel, ...args).catch(ignore));
    } else if (channel === 'mux:get-state') {
      ipcHandle(channel, () => snapshot ?? host().call(channel));
    } else {
      // An older host doesn't know newer methods: say so instead of "Unknown app method".
      ipcHandle(channel, (...args: unknown[]) =>
        host()
          .call(channel, ...args)
          .catch((err: unknown) => {
            throw friendlyHostError(err);
          }),
      );
    }
  }

  // The version check on attach: the window asks whether to restart an outdated host.
  ipcHandle('host:status', () => ({ outdated: hostOutdated }));
  ipcHandle('host:restart', async () => {
    mainLog('restarting the background host (asked from the window)');
    await supervisor.restartHost();
  });

  // B2: hooks run `node <project>/bin/unimux.js hook ...` by absolute path. G1: without Node.js
  // on PATH a packaged build runs them with Unimux.exe itself (entryMode.ts). Node comes first:
  // Electron's GUI mode prints an empty line to a piped stdout on Windows before any JS runs,
  // and hooks should print nothing (agents ignore whitespace, but Node stays silent).
  const hookInstaller = () => {
    const script = cliScriptPath(resolveProjectRoot());
    const node = findNodeExecutable() ?? (app.isPackaged ? process.execPath : null);
    return new AgentHookInstaller({
      home: os.homedir(),
      cli: node ? { node, script, packaged: app.isPackaged } : null,
    });
  };
  ipcHandle('agents:hook-status', () => hookInstaller().status());
  ipcHandle('agents:hook-preview', (agent: HookAgent, action: HookAction) => hookInstaller().preview(agent, action));
  ipcHandle('agents:hook-apply', (agent: HookAgent, action: HookAction) => hookInstaller().apply(agent, action));

  ipcOn('shortcuts:set-broadcast', (on: boolean) => shortcutRouter.setBroadcast(on));
  ipcOn('shortcuts:set-recording', (recording: unknown) => {
    shortcutRouter.setRecording(recording === true);
  });

  ipcOn('browser:bridge-response', (resp: BrowserBridgeResponse) => {
    const replyId = pendingBrowserReplies.get(resp.requestId);
    if (!replyId) return;
    pendingBrowserReplies.delete(resp.requestId);
    supervisor.client?.request('app.reply', { replyTo: replyId, value: resp }).catch(ignore);
  });

  ipcOn('win:minimize', () => mainWindow?.minimize());
  ipcOn('win:maximize-toggle', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  // Hides to the tray (see the window's 'close' handler).
  ipcOn('win:close', () => mainWindow?.close());
  ipcHandle('win:is-maximized', () => mainWindow?.isMaximized() ?? false);
  ipcOn('sys:open-external', (url: string) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });
  // D1: the New Agent dialog's Browse button.
  ipcHandle('sys:pick-folder', async (defaultPath?: string, title?: string) => {
    const options: Electron.OpenDialogOptions = {
      title: title || 'Pick a git repo',
      properties: ['openDirectory'],
      ...(defaultPath ? { defaultPath } : {}),
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
  // E13: only files and folders inside an open workspace folder go to the Recycle Bin.
  ipcHandle('sys:trash-item', async (absPath: string) => {
    const roots = snapshot ? explorerRoots(snapshot.workspaces) : [];
    if (!path.isAbsolute(absPath) || !roots.some((r) => isInsideFolder(r, absPath))) {
      throw new Error(`Not inside an open workspace folder: ${absPath}`);
    }
    if (roots.some((r) => isInsideFolder(absPath, r))) throw new Error("A workspace's own folder can't be deleted here");
    await shell.trashItem(absPath);
  });
  // E6: the pane menu's Open Folder in File Explorer. Folders only: openPath runs files.
  ipcHandle('sys:open-path', async (absPath: string) => {
    if (!path.isAbsolute(absPath) || !fs.statSync(absPath, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Not a folder: ${absPath}`);
    }
    const err = await shell.openPath(absPath);
    if (err) throw new Error(err);
  });
  ipcOn('sys:reveal-path', (absPath: string) => {
    if (path.isAbsolute(absPath)) shell.showItemInFolder(absPath);
  });
  // E13/E6: the editor from Settings (default `code`), never through a shell that parses names.
  ipcHandle('sys:open-in-editor', (absPath: string, line?: number, col?: number) => {
    if (!path.isAbsolute(absPath)) throw new Error(`Not a full path: ${absPath}`);
    // E6: a path printed by a program may not exist (any more): say so instead of an empty editor tab.
    if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);
    openInEditor(snapshot?.settings.editorCommand ?? 'code', { path: absPath, line, col });
  });
  ipcOn('sys:log-error', (report: RendererErrorReport) => rendererErrors.report(report));
  // E9/E11: Export as text: the user picks the file (Downloads by default).
  ipcHandle('sys:save-text', async (defaultName: string, text: string) => {
    const options: Electron.SaveDialogOptions = {
      title: 'Save as text',
      defaultPath: defaultSavePath((name) => app.getPath(name), defaultName),
      filters: [{ name: 'Text', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }],
    };
    const res = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    if (res.canceled || !res.filePath) return null;
    await fs.promises.writeFile(res.filePath, text, 'utf8');
    return res.filePath;
  });
  ipcOn('sys:webview-devtools', (wcId: number) => {
    const wc = webContents.fromId(wcId);
    // Only browser panes, never the app window itself.
    if (wc && wc.getType() === 'webview') {
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: 'bottom' });
    }
  });
}

app.on('web-contents-created', (_e, contents) => {
  // No window ever opens inside the app; http(s) links go to the system browser.
  contents.setWindowOpenHandler(({ url }) => {
    openExternalIfSafe(url);
    return { action: 'deny' };
  });
  if (contents.getType() === 'webview') {
    contents.on('before-input-event', handleShortcutInput);
    // Browser panes only ever show web pages.
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedBrowserUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAllowedBrowserUrl(url)) event.preventDefault();
    });
    // Also catches loadURL() from the embedder, which skips will-navigate.
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !isAllowedBrowserUrl(details.url)) contents.stop();
    });
  }
});

/**
 * The running host speaks another protocol version, so it can't even be asked to stop: ask,
 * then end it (and its shells) by pid. Its last scrollback save (every 30 s) is restored.
 */
async function restartOutdatedHost(err: HostOutdatedError): Promise<boolean> {
  mainLog(`host ${err.pid} is outdated: ${err.message}`);
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Unimux',
    message: 'Unimux was updated, restart the background host?',
    detail:
      `The background host (process ${err.pid}) was started by another version of Unimux and can't be used by this one. ` +
      'Restarting stops its shells; the layout and the last saved scrollback come back, with Resume for agents that were running.',
    buttons: ['Restart', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return false;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(err.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // already gone
    }
  } else {
    try {
      process.kill(err.pid);
    } catch {
      // already gone
    }
  }
  for (let i = 0; i < 50 && launchDeps().isAlive(err.pid); i++) await new Promise((r) => setTimeout(r, 100));
  return true;
}

/** Attach to (or start) the host; on failure offer to try again. */
async function startHost(): Promise<boolean> {
  for (;;) {
    try {
      await supervisor.start();
      return true;
    } catch (err) {
      if (err instanceof HostOutdatedError) {
        if (!(await restartOutdatedHost(err))) return false;
        continue;
      }
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'Unimux',
        message: "Unimux couldn't start its background host.",
        detail: err instanceof Error ? err.message : String(err),
        buttons: ['Try Again', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) return false;
    }
  }
}

/** G1: background updates from GitHub Releases, installed builds only. */
function startUpdater(): void {
  if (!isInstalledBuild({ isPackaged: app.isPackaged, execPath: process.execPath, exists: fs.existsSync })) return;
  let backend: UpdaterBackend;
  try {
    backend = require('electron-updater').autoUpdater as UpdaterBackend;
  } catch (err) {
    mainLog(`updater unavailable: ${(err as Error)?.message ?? String(err)}`);
    return;
  }
  updater = new AppUpdater({
    backend,
    log: mainLog,
    ask: async (version) => {
      const model = updateDialogModel(version, snapshot ? quitPromptModel(snapshot) : null);
      const options: Electron.MessageBoxOptions = {
        type: 'info',
        title: 'Update Unimux',
        message: model.message,
        detail: model.detail,
        buttons: model.buttons,
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      };
      const visible = mainWindow && mainWindow.isVisible() ? mainWindow : null;
      const { response } = visible ? await dialog.showMessageBox(visible, options) : await dialog.showMessageBox(options);
      return response === 0;
    },
    beforeInstall: async () => {
      quitting = true;
      await supervisor.stopHost();
    },
    onReady: () => {
      trayText = '';
      updateTray();
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
  });
  updater.start();
}

// One app per user data folder: a second launch brings the first one's window back.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', (_e, argv) => {
    showWindow();
    // E14: "Open in Unimux" from Explorer while Unimux runs.
    const folder = openFolderArg(argv);
    if (folder) {
      pendingOpenFolder = folder;
      openPendingFolder();
    }
  });

  app.whenReady().then(async () => {
    // Before the host is started (it inherits this env) and before any PATH lookup here.
    refreshPathFromRegistry();
    installSessionPolicies();
    const menuTemplate = appMenuTemplate(process.platform);
    Menu.setApplicationMenu(menuTemplate ? Menu.buildFromTemplate(menuTemplate) : null);

    supervisor.on('connected', (client: HostClient, info: { restarted: boolean }) => {
      onHostConnected(client, info).catch(ignore);
    });
    supervisor.on('quit', () => {
      quitting = true;
      app.quit();
    });
    registerIpcHandlers();
    if (!(await startHost())) {
      quitting = true;
      app.quit();
      return;
    }
    createWindow();
    createTray();
    startUpdater();

    app.on('activate', () => {
      if (mainWindow) showWindow();
      else createWindow();
    });
  });
}

// Any other way of quitting (the OS signing out, a second instance's exit, ...) keeps the
// host and its agents running; only the tray's Quit can stop them.
app.on('before-quit', () => {
  quitting = true;
  supervisor.detach();
});

app.on('window-all-closed', () => {
  // The window only really closes while quitting; the tray keeps the app alive otherwise.
  if (quitting) app.quit();
});
