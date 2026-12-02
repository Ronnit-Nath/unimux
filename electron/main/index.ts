import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  session,
  shell,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { isAllowedBrowserUrl } from '../../src/shared/urlPolicy';
import { collectSurfaceIds } from '../../src/shared/splitTree';
import type {
  AppSettings,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  FocusDirection,
  PaneState,
  SplitOrientation,
} from '../../src/shared/types';
import { AttentionMonitor, wireAgentStates } from './attention';
import { AgentHookInstaller, findNodeExecutable, type HookAction, type HookAgent } from './agentHooks';
import { ControlAuth } from './controlAuth';
import { removeControlFile, writeControlFile } from './controlFile';
import { ControlServer, createControlSocketPath } from './controlServer';
import { MuxStateManager, sanitizeRendererSurfacePatch } from './muxState';
import type { OscEvent } from './oscParser';
import { PaneStateTracker } from './paneStates';
import { PtyManager } from './ptyManager';
import { restartSurface } from './restartSurface';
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
import { SessionStore } from './sessionStore';
import { ShortcutRouter } from './shortcutRouter';
import { appMenuTemplate } from './appMenu';
import { detectShellProfiles } from './shellProfiles';
import { SHELL_INTEGRATION_DIR_NAME, type ShellChange } from './shellIntegration';
import { wireSurfacesToPtys } from './surfaceLifecycle';
import {
  ProcessSnapshotter,
  collectWorkspaceMetadata,
  shouldPollProcessTree,
  type ProcessEntry,
} from './workspaceTracker';

let mainWindow: BrowserWindow | null = null;
let muxState: MuxStateManager | null = null;
let controlServer: ControlServer | null = null;
let metadataTimer: NodeJS.Timeout | null = null;
let controlFilePath: string | null = null;
let rendererTarget: RendererTarget | null = null;

const ptyManager = new PtyManager();
// B1: per-pane agent states. Read-only: keeps a state label and a one-line message per pane.
const paneStates = new PaneStateTracker({
  readScreen: (sid) => ptyManager.readScreen(sid, 40),
  agentNames: () => muxState?.getSettings().agentProcessNames ?? [],
});
let paneStateTimer: NodeJS.Timeout | null = null;
let escalationTimer: NodeJS.Timeout | null = null;
const processSnapshotter = new ProcessSnapshotter();
const shortcutRouter = new ShortcutRouter();
const pendingBrowserRequests = new Map<
  string,
  { resolve: (resp: BrowserBridgeResponse) => void; timer: NodeJS.Timeout }
>();

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

/** A Windows toast. Clicking it focuses `surfaceId` (B3), or the latest unread alert. */
function showDesktopNotification(title: string, body: string, opts: { surfaceId?: string; silent?: boolean } = {}): void {
  const settings = muxState?.getSettings();
  if (settings?.doNotDisturb) return;
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({ title, body, silent: opts.silent ?? !settings?.alertSound });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
          if (opts.surfaceId && muxState?.getSurface(opts.surfaceId)) muxState.selectSurface(opts.surfaceId);
          else muxState?.jumpToLatestUnread();
        }
      });
      notif.show();
    }
  } catch {
    // Ignore OS notification failures
  }
}

function resolveProjectRoot(): string {
  // dist-electron/electron/main/index.js -> project root is 3 levels up
  return path.resolve(__dirname, '..', '..', '..');
}

function forwardBrowserBridge(req: BrowserBridgeRequest): Promise<BrowserBridgeResponse> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingBrowserRequests.delete(req.requestId);
      resolve({
        requestId: req.requestId,
        ok: false,
        error: 'Timed out waiting for browser surface response',
      });
    }, 8000);

    pendingBrowserRequests.set(req.requestId, { resolve, timer });
    sendToRenderer('browser:bridge-request', req);
  });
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
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    show: false,
    webPreferences: mainWindowWebPreferences(path.join(__dirname, '..', 'preload', 'index.js')),
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // B3: the taskbar flash stops once the user is back.
  mainWindow.on('focus', () => mainWindow?.flashFrame(false));
  mainWindow.on('maximize', () => sendToRenderer('win:maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('win:maximized', false));

  mainWindow.webContents.on('before-input-event', handleShortcutInput);
  // A renderer reload must never leave shortcuts switched off by an unfinished key recording.
  mainWindow.webContents.on('did-finish-load', () => shortcutRouter.setRecording(false));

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
  ipcHandle('mux:get-state', () => muxState!.getSnapshot());

  // Main starts PTYs (wireSurfacesToPtys); a mounting terminal only attaches to its screen.
  ipcHandle('pty:attach', (surfaceId: string) => ptyManager.attach(surfaceId));

  ipcOn('pty:write', (surfaceId: string, data: string) => {
    ptyManager.write(surfaceId, data);
    paneStates.input(surfaceId, data);
  });

  // B4: the exit bar's Restart / Resume.
  ipcHandle('pty:restart', (surfaceId: string, mode: 'restart' | 'resume') =>
    restartSurface(
      {
        mux: muxState!,
        pty: {
          isRunning: (sid) => ptyManager.isRunning(sid),
          kill: (sid) => ptyManager.kill(sid),
          write: (sid, data) => ptyManager.write(sid, data),
          waitForPrompt: (sid) => waitForPrompt(sid, 8000),
        },
        forgetState: (sid) => paneStates.forget(sid),
        notifyReset: (sid) => sendToRenderer('pty:reset', sid),
      },
      surfaceId,
      mode,
    ),
  );

  ipcOn('pty:resize', (surfaceId: string, cols: number, rows: number) => {
    ptyManager.resize(surfaceId, cols, rows);
  });

  ipcHandle('mux:create-workspace', (opts) => {
    muxState!.createWorkspace(opts);
  });

  ipcHandle('mux:select-workspace', (workspaceId: string) => {
    muxState!.selectWorkspace(workspaceId);
  });

  ipcHandle('mux:select-workspace-index', (index: number) => {
    muxState!.selectWorkspaceByIndex(index);
  });

  ipcHandle('mux:cycle-workspace', (step: 1 | -1) => {
    muxState!.cycleWorkspace(step);
  });

  ipcHandle('mux:reorder-workspaces', (fromIndex: number, toIndex: number) => {
    muxState!.reorderWorkspaces(fromIndex, toIndex);
  });

  ipcHandle('mux:rename-workspace', (workspaceId: string, title: string) => {
    muxState!.renameWorkspace(workspaceId, title);
  });

  ipcHandle('mux:set-workspace-color', (workspaceId: string, color: string) => {
    muxState!.setWorkspaceColor(workspaceId, color);
  });

  ipcHandle('mux:close-workspace', (workspaceId: string) => {
    const removed = muxState!.closeWorkspace(workspaceId);
    for (const sid of removed) ptyManager.kill(sid);
  });

  ipcHandle('mux:split-pane', (opts: {
        workspaceId?: string;
        paneId?: string;
        orientation: SplitOrientation;
        surfaceType?: 'terminal' | 'browser';
        url?: string;
        shellProfileId?: string;
      },
    ) => {
      muxState!.splitWorkspacePane(opts);
    },
  );

  ipcHandle('mux:create-surface', (opts: {
        workspaceId?: string;
        paneId?: string;
        surfaceType?: 'terminal' | 'browser';
        url?: string;
        shellProfileId?: string;
      },
    ) => {
      muxState!.createSurfaceInPane(opts);
    },
  );

  ipcHandle('mux:focus-pane', (workspaceId: string, paneId: string) => {
    muxState!.focusPane(workspaceId, paneId);
  });

  ipcHandle('mux:focus-direction', (direction: FocusDirection) => {
    muxState!.focusDirection(direction);
  });

  ipcHandle('mux:cycle-focus', (step: 1 | -1) => {
    muxState!.cycleFocus(step);
  });

  ipcHandle('mux:select-surface', (surfaceId: string) => {
    muxState!.selectSurface(surfaceId);
  });

  ipcHandle('mux:cycle-surface', (step: 1 | -1) => {
    muxState!.cycleSurfaceInFocusedPane(step);
  });

  ipcHandle('mux:close-surface', (surfaceId: string) => {
    muxState!.closeSurface(surfaceId);
    ptyManager.kill(surfaceId);
  });

  ipcHandle('mux:close-pane', (workspaceId: string, paneId: string) => {
    const removed = muxState!.closePane(workspaceId, paneId);
    for (const sid of removed) ptyManager.kill(sid);
  });

  ipcHandle('mux:set-split-ratio', (workspaceId: string, splitId: string, ratio: number) => {
    muxState!.setSplitRatio(workspaceId, splitId, ratio);
  });

  ipcHandle('mux:equalize-splits', (workspaceId?: string) => {
    muxState!.equalizeWorkspaceSplits(workspaceId);
  });

  ipcHandle('mux:toggle-zoom', (workspaceId?: string, paneId?: string) => {
    muxState!.toggleZoomPane(workspaceId, paneId);
  });

  ipcHandle('mux:swap-panes', (workspaceId: string, paneAId: string, paneBId: string) => {
    muxState!.swapPanes(workspaceId, paneAId, paneBId);
  });

  ipcHandle('mux:update-surface', (surfaceId: string, patch: unknown) => {
    // Browser navigation state only; grants and other fields can't be set this way.
    muxState!.updateSurface(surfaceId, sanitizeRendererSurfacePatch(patch));
  });

  ipcHandle('mux:set-control-grant', (surfaceId: unknown, granted: unknown) => {
    if (typeof surfaceId !== 'string' || typeof granted !== 'boolean') return;
    muxState!.setSurfaceControlGrant(surfaceId, granted);
  });

  ipcHandle('mux:rename-surface', (surfaceId: string, title: string) => {
    muxState!.renameSurface(surfaceId, title);
  });

  ipcHandle('mux:mark-read', (workspaceId: string) => {
    muxState!.markWorkspaceRead(workspaceId);
  });

  ipcHandle('mux:clear-notifications', (workspaceId?: string) => {
    muxState!.clearAllNotifications(workspaceId);
  });

  ipcHandle('mux:jump-unread', () => {
    muxState!.jumpToLatestUnread();
  });

  ipcHandle('mux:focus-next-state', (state: PaneState) => {
    muxState!.focusNextInState(state);
  });

  ipcHandle('mux:mark-notification-read', (notificationId: string) => {
    muxState!.markNotificationRead(notificationId);
  });

  ipcHandle('mux:mark-all-read', () => {
    muxState!.markAllNotificationsRead();
  });

  ipcHandle('mux:test-notify', () => {
    const item = muxState!.addNotification({
      title: 'Unimux Notification Test',
      body: 'Workspace alerts, unread rings, and desktop notifications are working.',
      level: 'success',
    });
    if (muxState!.getSettings().desktopNotifications) {
      showDesktopNotification(item.title, item.body);
    }
  });

  ipcHandle('mux:update-settings', (patch: Partial<AppSettings>) => {
    const updated = muxState!.updateSettings(patch);
    ptyManager.setDefaultShellId(updated.defaultShellId);
    ptyManager.setShellIntegrationEnabled(updated.shellIntegration);
    shortcutRouter.setOverrides(updated.shortcuts);
    return updated;
  });

  // B2: hooks run `node <project>/bin/unimux.js hook ...` by absolute path.
  const hookInstaller = () => {
    const node = findNodeExecutable();
    return new AgentHookInstaller({
      home: os.homedir(),
      cli: node ? { node, script: path.join(resolveProjectRoot(), 'bin', 'unimux.js') } : null,
    });
  };
  ipcHandle('agents:hook-status', () => hookInstaller().status());
  ipcHandle('agents:hook-preview', (agent: HookAgent, action: HookAction) => hookInstaller().preview(agent, action));
  ipcHandle('agents:hook-apply', (agent: HookAgent, action: HookAction) => hookInstaller().apply(agent, action));

  ipcOn('shortcuts:set-recording', (recording: unknown) => {
    shortcutRouter.setRecording(recording === true);
  });

  ipcOn('browser:bridge-response', (resp: BrowserBridgeResponse) => {
    const pending = pendingBrowserRequests.get(resp.requestId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingBrowserRequests.delete(resp.requestId);
      pending.resolve(resp);
    }
  });

  ipcOn('win:minimize', () => mainWindow?.minimize());
  ipcOn('win:maximize-toggle', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcOn('win:close', () => mainWindow?.close());
  ipcHandle('win:is-maximized', () => mainWindow?.isMaximized() ?? false);
  ipcOn('sys:open-external', (url: string) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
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

/** Resolves when `surfaceId`'s shell reports its prompt (shell integration), or after `ms`. */
function waitForPrompt(surfaceId: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      ptyManager.off('shell', onShell);
      resolve();
    };
    const onShell = (sid: string, change: ShellChange) => {
      if (sid === surfaceId && change.phase === 'prompt') done();
    };
    const timer = setTimeout(done, ms);
    ptyManager.on('shell', onShell);
  });
}

function wirePtyEvents(): void {
  ptyManager.on('data', (surfaceId: string, data: string, seq: number) => {
    sendToRenderer('pty:data', surfaceId, data, seq);
    paneStates.output(surfaceId, data.length);
  });

  ptyManager.on('shell', (surfaceId: string, change: ShellChange) => {
    paneStates.shell(surfaceId, change);
    const surface = muxState?.getSurface(surfaceId);
    if (!surface || surface.type !== 'terminal') return;
    const lastExitCode = change.exitCode ?? surface.shell?.lastExitCode;
    muxState!.updateSurface(surfaceId, {
      shell: {
        phase: change.phase,
        ...(lastExitCode === undefined ? {} : { lastExitCode }),
        changedAt: Date.now(),
      },
      // The command that set a title has ended: back to "<folder> · <shell>".
      ...(change.finished && surface.programTitle !== undefined ? { programTitle: undefined } : {}),
    });
  });

  ptyManager.on('exit', (surfaceId: string, exitCode: number) => {
    muxState?.updateSurface(surfaceId, { lastExitCode: exitCode });
    paneStates.exit(surfaceId, exitCode);
    sendToRenderer('pty:exit', surfaceId, exitCode);
  });

  ptyManager.on('osc', (surfaceId: string, workspaceId: string, ev: OscEvent) => {
    if (!muxState) return;
    const surface = muxState.getSurface(surfaceId);

    if (ev.type === 'title' && surface?.type === 'terminal') {
      muxState.setTerminalProgramTitle(surfaceId, ev.title ?? '');
    } else if (ev.type === 'cwd' && ev.cwd) {
      muxState.updateSurface(surfaceId, { cwd: ev.cwd });
    } else if (ev.type === 'progress') {
      if (ev.progress === null || ev.progress === undefined) {
        muxState.clearProgress(workspaceId);
      } else {
        muxState.setProgress(workspaceId, ev.progress);
      }
    } else if (ev.type === 'notify') {
      paneStates.oscNotify(surfaceId, ev.body || ev.title, ev.level);
      const item = muxState.addNotification({
        workspaceId,
        surfaceId,
        title: ev.title ?? 'Terminal Alert',
        body: ev.body ?? '',
        level: ev.level ?? 'info',
      });
      if (muxState.getSettings().desktopNotifications && (!mainWindow?.isFocused() || !item.read)) {
        showDesktopNotification(item.title, item.body, { surfaceId });
      }
    } else if (ev.type === 'bell') {
      paneStates.bell(surfaceId);
      if (!muxState.getSettings().bellTriggersNotification) return;
      const activeWs = muxState.getActiveWorkspace();
      if (activeWs.id !== workspaceId) {
        muxState.addNotification({
          workspaceId,
          surfaceId,
          title: surface?.title || 'Terminal Bell',
          body: 'Background terminal emitted a bell alert.',
          level: 'info',
        });
      }
    }
  });
}

function startMetadataPolling(): void {
  let tick = 0;
  let processes: ProcessEntry[] = [];
  let running = false;
  const refresh = async () => {
    if (!muxState || running) return;
    running = true;
    try {
      const workspaces = muxState.getWorkspaces().map((ws) => ({
        id: ws.id,
        cwd: ws.cwd,
        surfaces: ptyManager.getSurfacePids(collectSurfaceIds(ws.root)),
      }));
      // Shells idle at their prompt have nothing in front: refresh the process table rarely.
      const phases = workspaces.flatMap((w) => w.surfaces.map((s) => ptyManager.getShellPhase(s.surfaceId)));
      if (shouldPollProcessTree(phases, tick++)) processes = await processSnapshotter.snapshot();
      const metadata = await collectWorkspaceMetadata(workspaces, processes, muxState.getSettings().agentProcessNames);
      muxState.setMetadata(metadata);
      for (const ws of workspaces) {
        for (const s of ws.surfaces) paneStates.foreground(s.surfaceId, metadata[ws.id]?.agents?.[s.surfaceId]);
      }
    } catch {
      // Ignore polling error
    } finally {
      running = false;
    }
  };

  void refresh();
  metadataTimer = setInterval(() => void refresh(), 4500);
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

app.whenReady().then(async () => {
  installSessionPolicies();
  const menuTemplate = appMenuTemplate(process.platform);
  Menu.setApplicationMenu(menuTemplate ? Menu.buildFromTemplate(menuTemplate) : null);

  const store = new SessionStore();
  const shellProfiles = detectShellProfiles();
  const projectRoot = resolveProjectRoot();
  const binDir = path.join(projectRoot, 'bin');

  const socketPath = createControlSocketPath();
  const controlAuth = new ControlAuth();
  muxState = new MuxStateManager(store, shellProfiles, socketPath);
  shortcutRouter.setOverrides(muxState.getSettings().shortcuts);
  controlServer = new ControlServer(muxState, ptyManager, {
    onKillSurfaces: (ids) => ids.forEach((id) => ptyManager.kill(id)),
    onNotifyDesktop: showDesktopNotification,
    onFocusWindow: () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    },
    onBrowserBridge: forwardBrowserBridge,
    onConfirmBrowserEval: confirmBrowserEval,
    onPaneReport: (surfaceId, state, message) => paneStates.report(surfaceId, state, message),
  }, { auth: controlAuth, socketPath });

  ptyManager.configure({
    socketPath: controlServer.socketPath,
    binDir,
    shellProfiles,
    defaultShellId: muxState.getSettings().defaultShellId,
    auth: controlAuth,
    shellIntegration: {
      enabled: muxState.getSettings().shellIntegration,
      scriptsDir: path.join(projectRoot, SHELL_INTEGRATION_DIR_NAME),
    },
  });
  wirePtyEvents();

  await controlServer.start();
  // Lets the CLI run outside Unimux find the pipe; holds the app credential (user-only file).
  controlFilePath = path.join(app.getPath('userData'), 'control.json');
  try {
    writeControlFile(controlFilePath, { socketPath, token: controlAuth.appToken, pid: process.pid });
  } catch {
    controlFilePath = null;
  }
  // Shells start once the pipe is up. Subscribed before the renderer forwarder, so every
  // terminal surface has its PTY by the time the renderer hears about it.
  wireSurfacesToPtys(muxState, ptyManager);
  // B1 states -> surfaces, and B3 alerts on transitions.
  const attention = new AttentionMonitor({
    mux: muxState,
    window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    toast: (title, body, surfaceId, silent) => showDesktopNotification(title, body, { surfaceId, silent }),
    beep: () => shell.beep(),
  });
  wireAgentStates(muxState, paneStates, attention);
  escalationTimer = setInterval(() => attention.checkEscalations(), 15_000);
  muxState.on('changed', (snapshot) => {
    paneStates.retain(new Set(Object.keys(snapshot.surfaces)));
    sendToRenderer('mux:state', snapshot);
  });
  paneStateTimer = setInterval(() => {
    if (paneStates.hasLiveAgents()) void paneStates.tick();
  }, 500);
  registerIpcHandlers();
  createWindow();
  startMetadataPolling();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (metadataTimer) clearInterval(metadataTimer);
  if (paneStateTimer) clearInterval(paneStateTimer);
  if (escalationTimer) clearInterval(escalationTimer);
  processSnapshotter.dispose();
  muxState?.flushSave();
  controlServer?.stop();
  if (controlFilePath) removeControlFile(controlFilePath, process.pid);
  ptyManager.killAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
