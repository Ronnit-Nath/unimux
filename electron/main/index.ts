import path from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  Notification,
  shell,
  webContents,
} from 'electron';
import { collectSurfaceIds } from '../../src/shared/splitTree';
import type {
  AppSettings,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  FocusDirection,
  PtySpawnOptions,
  SplitOrientation,
  Surface,
} from '../../src/shared/types';
import { ControlServer, getControlSocketPaths } from './controlServer';
import { MuxStateManager } from './muxState';
import type { OscEvent } from './oscParser';
import { PtyManager } from './ptyManager';
import { SessionStore } from './sessionStore';
import { detectShellProfiles } from './shellProfiles';
import { collectWorkspaceMetadata } from './workspaceTracker';

let mainWindow: BrowserWindow | null = null;
let muxState: MuxStateManager | null = null;
let controlServer: ControlServer | null = null;
let metadataTimer: NodeJS.Timeout | null = null;

const ptyManager = new PtyManager();
const pendingBrowserRequests = new Map<
  string,
  { resolve: (resp: BrowserBridgeResponse) => void; timer: NodeJS.Timeout }
>();

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

function showDesktopNotification(title: string, body: string): void {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({ title, body, silent: false });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
          muxState?.jumpToLatestUnread();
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
  if (input.type !== 'keyDown') return;

  const ctrl = input.control || input.meta;
  const shift = input.shift;
  const alt = input.alt;
  const key = input.key.toLowerCase();

  const emitAction = (action: string) => {
    event.preventDefault();
    sendToRenderer('mux:shortcut', action);
  };

  if (ctrl && !alt && !shift && key === 'b') return emitAction('toggle-sidebar');
  if (ctrl && !alt && shift && key === 'p') return emitAction('command-palette');
  if (ctrl && !alt && !shift && key === 'k') return emitAction('command-palette');
  if (ctrl && !alt && shift && key === 'u') return emitAction('jump-unread');
  if (ctrl && !alt && shift && key === 'i') return emitAction('toggle-notifications');
  if (ctrl && !alt && shift && key === 'z') return emitAction('toggle-zoom');
  if (ctrl && !alt && shift && key === 'f') return emitAction('find-in-terminal');
  if (ctrl && !alt && !shift && key === 'd') return emitAction('split-right');
  if (ctrl && !alt && shift && key === 'd') return emitAction('split-down');
  if (ctrl && !alt && !shift && key === 'n') return emitAction('new-workspace');
  if (ctrl && !alt && !shift && key === 't') return emitAction('new-surface');
  if (ctrl && !alt && shift && key === 'b') return emitAction('new-browser');
  if (ctrl && !alt && !shift && key === 'w') return emitAction('close-surface');
  if (ctrl && !alt && !shift && key === ',') return emitAction('open-settings');
  if (ctrl && !alt && !shift && key === '/') return emitAction('open-shortcuts');

  if (ctrl && !alt && !shift && key === 'tab') return emitAction('next-surface');
  if (ctrl && !alt && shift && key === 'tab') return emitAction('prev-surface');
  if (ctrl && !alt && shift && key === ']') return emitAction('next-workspace');
  if (ctrl && !alt && shift && key === '[') return emitAction('prev-workspace');
  if (ctrl && !alt && !shift && key === '=') return emitAction('zoom-in');
  if (ctrl && !alt && !shift && key === '-') return emitAction('zoom-out');
  if (ctrl && !alt && !shift && key === '0') return emitAction('zoom-reset');

  if (ctrl && !alt && !shift && /^[1-9]$/.test(key)) {
    return emitAction(`workspace-${key}`);
  }

  if (alt && !ctrl && !shift) {
    if (key === 'arrowleft') return emitAction('focus-left');
    if (key === 'arrowright') return emitAction('focus-right');
    if (key === 'arrowup') return emitAction('focus-up');
    if (key === 'arrowdown') return emitAction('focus-down');
  }
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 880,
    minHeight: 560,
    backgroundColor: '#0d0f14',
    frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => sendToRenderer('win:maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('win:maximized', false));

  mainWindow.webContents.on('before-input-event', handleShortcutInput);

  // Open external target=_blank links safely
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(resolveProjectRoot(), 'dist', 'index.html'));
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('mux:get-state', () => muxState!.getSnapshot());

  ipcMain.handle('pty:spawn', (_e, opts: PtySpawnOptions) => {
    const info = ptyManager.spawn(opts);
    const history = ptyManager.getRawHistory(opts.surfaceId);
    return { ...info, history };
  });

  ipcMain.on('pty:write', (_e, surfaceId: string, data: string) => {
    ptyManager.write(surfaceId, data);
  });

  ipcMain.on('pty:resize', (_e, surfaceId: string, cols: number, rows: number) => {
    ptyManager.resize(surfaceId, cols, rows);
  });

  ipcMain.on('pty:kill', (_e, surfaceId: string) => {
    ptyManager.kill(surfaceId);
  });

  ipcMain.handle('mux:create-workspace', (_e, opts) => {
    muxState!.createWorkspace(opts);
  });

  ipcMain.handle('mux:select-workspace', (_e, workspaceId: string) => {
    muxState!.selectWorkspace(workspaceId);
  });

  ipcMain.handle('mux:select-workspace-index', (_e, index: number) => {
    muxState!.selectWorkspaceByIndex(index);
  });

  ipcMain.handle('mux:cycle-workspace', (_e, step: 1 | -1) => {
    muxState!.cycleWorkspace(step);
  });

  ipcMain.handle('mux:reorder-workspaces', (_e, fromIndex: number, toIndex: number) => {
    muxState!.reorderWorkspaces(fromIndex, toIndex);
  });

  ipcMain.handle('mux:rename-workspace', (_e, workspaceId: string, title: string) => {
    muxState!.renameWorkspace(workspaceId, title);
  });

  ipcMain.handle('mux:set-workspace-color', (_e, workspaceId: string, color: string) => {
    muxState!.setWorkspaceColor(workspaceId, color);
  });

  ipcMain.handle('mux:close-workspace', (_e, workspaceId: string) => {
    const removed = muxState!.closeWorkspace(workspaceId);
    for (const sid of removed) ptyManager.kill(sid);
  });

  ipcMain.handle(
    'mux:split-pane',
    (
      _e,
      opts: {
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

  ipcMain.handle(
    'mux:create-surface',
    (
      _e,
      opts: {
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

  ipcMain.handle('mux:focus-pane', (_e, workspaceId: string, paneId: string) => {
    muxState!.focusPane(workspaceId, paneId);
  });

  ipcMain.handle('mux:focus-direction', (_e, direction: FocusDirection) => {
    muxState!.focusDirection(direction);
  });

  ipcMain.handle('mux:cycle-focus', (_e, step: 1 | -1) => {
    muxState!.cycleFocus(step);
  });

  ipcMain.handle('mux:select-surface', (_e, surfaceId: string) => {
    muxState!.selectSurface(surfaceId);
  });

  ipcMain.handle('mux:cycle-surface', (_e, step: 1 | -1) => {
    muxState!.cycleSurfaceInFocusedPane(step);
  });

  ipcMain.handle('mux:close-surface', (_e, surfaceId: string) => {
    muxState!.closeSurface(surfaceId);
    ptyManager.kill(surfaceId);
  });

  ipcMain.handle('mux:close-pane', (_e, workspaceId: string, paneId: string) => {
    const removed = muxState!.closePane(workspaceId, paneId);
    for (const sid of removed) ptyManager.kill(sid);
  });

  ipcMain.handle('mux:set-split-ratio', (_e, workspaceId: string, splitId: string, ratio: number) => {
    muxState!.setSplitRatio(workspaceId, splitId, ratio);
  });

  ipcMain.handle('mux:equalize-splits', (_e, workspaceId?: string) => {
    muxState!.equalizeWorkspaceSplits(workspaceId);
  });

  ipcMain.handle('mux:toggle-zoom', (_e, workspaceId?: string, paneId?: string) => {
    muxState!.toggleZoomPane(workspaceId, paneId);
  });

  ipcMain.handle('mux:swap-panes', (_e, workspaceId: string, paneAId: string, paneBId: string) => {
    muxState!.swapPanes(workspaceId, paneAId, paneBId);
  });

  ipcMain.handle('mux:update-surface', (_e, surfaceId: string, patch: Partial<Surface>) => {
    muxState!.updateSurface(surfaceId, patch);
  });

  ipcMain.handle('mux:rename-surface', (_e, surfaceId: string, title: string) => {
    muxState!.renameSurface(surfaceId, title);
  });

  ipcMain.handle('mux:mark-read', (_e, workspaceId: string) => {
    muxState!.markWorkspaceRead(workspaceId);
  });

  ipcMain.handle('mux:clear-notifications', (_e, workspaceId?: string) => {
    muxState!.clearAllNotifications(workspaceId);
  });

  ipcMain.handle('mux:jump-unread', () => {
    muxState!.jumpToLatestUnread();
  });

  ipcMain.handle('mux:test-notify', () => {
    const item = muxState!.addNotification({
      title: 'Unimux Notification Test',
      body: 'Workspace alerts, unread rings, and desktop notifications are working.',
      level: 'success',
    });
    if (muxState!.getSettings().desktopNotifications) {
      showDesktopNotification(item.title, item.body);
    }
  });

  ipcMain.handle('mux:update-settings', (_e, patch: Partial<AppSettings>) => {
    const updated = muxState!.updateSettings(patch);
    ptyManager.setDefaultShellId(updated.defaultShellId);
    return updated;
  });

  ipcMain.on('browser:bridge-response', (_e, resp: BrowserBridgeResponse) => {
    const pending = pendingBrowserRequests.get(resp.requestId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingBrowserRequests.delete(resp.requestId);
      pending.resolve(resp);
    }
  });

  ipcMain.on('win:minimize', () => mainWindow?.minimize());
  ipcMain.on('win:maximize-toggle', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('win:close', () => mainWindow?.close());
  ipcMain.handle('win:is-maximized', () => mainWindow?.isMaximized() ?? false);
  ipcMain.on('sys:open-external', (_e, url: string) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
  });
  ipcMain.on('sys:webview-devtools', (_e, wcId: number) => {
    const wc = webContents.fromId(wcId);
    if (wc) {
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: 'bottom' });
    }
  });
}

function wirePtyEvents(): void {
  ptyManager.on('data', (surfaceId: string, data: string) => {
    sendToRenderer('pty:data', surfaceId, data);
  });

  ptyManager.on('exit', (surfaceId: string, exitCode: number) => {
    muxState?.updateSurface(surfaceId, { lastExitCode: exitCode });
    sendToRenderer('pty:exit', surfaceId, exitCode);
  });

  ptyManager.on('osc', (surfaceId: string, workspaceId: string, ev: OscEvent) => {
    if (!muxState) return;
    const surface = muxState.getSurface(surfaceId);

    if (ev.type === 'title' && ev.title && surface && !surface.customTitle) {
      muxState.updateSurface(surfaceId, { title: ev.title });
    } else if (ev.type === 'cwd' && ev.cwd) {
      muxState.updateSurface(surfaceId, { cwd: ev.cwd });
    } else if (ev.type === 'progress') {
      if (ev.progress === null || ev.progress === undefined) {
        muxState.clearProgress(workspaceId);
      } else {
        muxState.setProgress(workspaceId, ev.progress);
      }
    } else if (ev.type === 'notify') {
      const item = muxState.addNotification({
        workspaceId,
        surfaceId,
        title: ev.title ?? 'Terminal Alert',
        body: ev.body ?? '',
        level: ev.level ?? 'info',
      });
      if (muxState.getSettings().desktopNotifications && (!mainWindow?.isFocused() || !item.read)) {
        showDesktopNotification(item.title, item.body);
      }
    } else if (ev.type === 'bell' && muxState.getSettings().bellTriggersNotification) {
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
  const refresh = async () => {
    if (!muxState) return;
    try {
      const workspaces = muxState.getWorkspaces().map((ws) => ({
        id: ws.id,
        cwd: ws.cwd,
        rootPids: ptyManager.getWorkspacePids(collectSurfaceIds(ws.root)),
      }));
      const meta = await collectWorkspaceMetadata(workspaces);
      muxState.setMetadata(meta);
    } catch {
      // Ignore polling error
    }
  };

  void refresh();
  metadataTimer = setInterval(() => void refresh(), 4500);
}

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() === 'webview') {
    contents.on('before-input-event', handleShortcutInput);
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http://') || url.startsWith('https://')) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });
  }
});

app.whenReady().then(async () => {
  const store = new SessionStore();
  const shellProfiles = detectShellProfiles();
  const projectRoot = resolveProjectRoot();
  const binDir = path.join(projectRoot, 'bin');

  const { socketPath } = getControlSocketPaths();
  muxState = new MuxStateManager(store, shellProfiles, socketPath);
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
  });

  ptyManager.configure({
    socketPath: controlServer.socketPath,
    binDir,
    shellProfiles,
    defaultShellId: muxState.getSettings().defaultShellId,
  });

  muxState.on('changed', (snapshot) => {
    sendToRenderer('mux:state', snapshot);
  });

  await controlServer.start();
  registerIpcHandlers();
  wirePtyEvents();
  createWindow();
  startMetadataPolling();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (metadataTimer) clearInterval(metadataTimer);
  muxState?.flushSave();
  controlServer?.stop();
  ptyManager.killAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
