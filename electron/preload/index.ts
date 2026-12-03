import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { FileEntry } from '../../src/shared/fileTree';
import type { RecipeReadResult } from '../../src/shared/recipe';
import type { ActivityEntry } from '../../src/shared/activity';
import type { FileDiff } from '../../src/shared/diff';
import type { LineMatch, SearchOptions } from '../../src/shared/searchAll';
import type {
  AppSettings,
  RendererErrorReport,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  FocusDirection,
  MuxStateSnapshot,
  PaneState,
  SplitOrientation,
  Surface,
  WorktreeAgent,
} from '../../src/shared/types';

export type HookAgentId = 'claude' | 'codex' | 'gemini' | 'copilot';

export interface UnimuxApi {
  getInitialState: () => Promise<MuxStateSnapshot>;
  onStateChange: (cb: (state: MuxStateSnapshot) => void) => () => void;

  // Terminal PTY
  /** The terminal's current screen to replay; main owns the PTY (it starts with the surface). */
  ptyAttach: (surfaceId: string) => Promise<{ replay: string; seq: number; exited: boolean; exitCode?: number; cols?: number; rows?: number }>;
  ptyWrite: (surfaceId: string, data: string) => void;
  ptyResize: (surfaceId: string, cols: number, rows: number) => void;
  /** `seq` numbers chunks per surface; a replay covers every chunk up to its own `seq`. */
  onPtyData: (cb: (surfaceId: string, data: string, seq: number) => void) => () => void;
  onPtyExit: (cb: (surfaceId: string, exitCode: number) => void) => () => void;
  /** B4: the surface's PTY was replaced (Restart / Resume); its chunk numbering starts again. */
  onPtyReset: (cb: (surfaceId: string) => void) => () => void;
  /**
   * B4: Restart (a new shell, or the agent again) or Resume (the agent's resume command).
   * C2: for an agent that ran here before a restart, also Dismiss (drop the offer).
   */
  restartSurface: (surfaceId: string, mode: 'restart' | 'resume' | 'dismiss') => Promise<void>;

  // Workspaces & Layout
  createWorkspace: (opts?: { title?: string; cwd?: string; shellProfileId?: string; initialUrl?: string }) => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  selectWorkspaceByIndex: (index: number) => Promise<void>;
  cycleWorkspace: (step: 1 | -1) => Promise<void>;
  reorderWorkspaces: (fromIndex: number, toIndex: number) => Promise<void>;
  renameWorkspace: (workspaceId: string, title: string) => Promise<void>;
  setWorkspaceColor: (workspaceId: string, color: string) => Promise<void>;
  closeWorkspace: (workspaceId: string) => Promise<void>;

  splitPane: (opts: {
    workspaceId?: string;
    paneId?: string;
    orientation: SplitOrientation;
    surfaceType?: 'terminal' | 'browser';
    url?: string;
    shellProfileId?: string;
  }) => Promise<void>;
  createSurfaceInPane: (opts: {
    workspaceId?: string;
    paneId?: string;
    surfaceType?: 'terminal' | 'browser';
    url?: string;
    shellProfileId?: string;
    /** E13: Open Terminal Here. */
    cwd?: string;
  }) => Promise<void>;
  focusPane: (workspaceId: string, paneId: string) => Promise<void>;
  focusDirection: (direction: FocusDirection) => Promise<void>;
  cycleFocus: (step: 1 | -1) => Promise<void>;
  selectSurface: (surfaceId: string) => Promise<void>;
  cycleSurface: (step: 1 | -1) => Promise<void>;
  closeSurface: (surfaceId: string) => Promise<void>;
  closePane: (workspaceId: string, paneId: string) => Promise<void>;
  setSplitRatio: (workspaceId: string, splitId: string, ratio: number) => Promise<void>;
  equalizeSplits: (workspaceId?: string) => Promise<void>;
  toggleZoomPane: (workspaceId?: string, paneId?: string) => Promise<void>;
  swapPanes: (workspaceId: string, paneAId: string, paneBId: string) => Promise<void>;
  updateSurface: (surfaceId: string, patch: Partial<Surface>) => Promise<void>;
  renameSurface: (surfaceId: string, title: string) => Promise<void>;
  /** Allow a terminal pane's token to control other panes (A2 permission). */
  setControlGrant: (surfaceId: string, granted: boolean) => Promise<void>;

  // Notifications & Status
  markWorkspaceRead: (workspaceId: string) => Promise<void>;
  clearAllNotifications: (workspaceId?: string) => Promise<void>;
  jumpToLatestUnread: () => Promise<void>;
  /** B3: focus the next pane in this state, oldest first. */
  focusNextInState: (state: PaneState) => Promise<void>;
  markNotificationRead: (notificationId: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  triggerTestNotification: () => Promise<void>;

  // D1: New Agent + Worktree
  /** `git worktree add`, a new workspace in it, and the agent started there. Rejects with git's reason. */
  createWorktreeAgent: (opts: {
    repoPath: string;
    branch: string;
    agent: WorktreeAgent;
  }) => Promise<{ workspaceId: string; surfaceId: string; path: string }>;
  /** The worktree's uncommitted / unpushed work, or null when the workspace has no worktree. */
  worktreeStatus: (
    workspaceId: string,
  ) => Promise<{ exists: boolean; dirty: number; unpushed: number; path: string; branch: string } | null>;
  /** Close a worktree workspace, keeping or removing its worktree (the branch is always kept). */
  closeWorktreeWorkspace: (
    workspaceId: string,
    opts: { remove: boolean; force: boolean },
  ) => Promise<{ closed: boolean; removed: boolean; error?: string }>;
  /** A folder picker; null when cancelled. `title` names the dialog. */
  pickFolder: (defaultPath?: string, title?: string) => Promise<string | null>;

  // E14: folders
  /** A workspace in that folder (the one already open there, or a new one with a shell). */
  openFolder: (folder: string) => Promise<{ workspaceId: string; created: boolean }>;
  /** E3: the recipe in `folder` (unimux.json): what it would run, or its errors. Opens nothing. */
  readRecipe: (folder: string) => Promise<RecipeReadResult>;
  /** E3: sets up the recipe's workspace (after the user confirmed the preview). */
  openRecipe: (folder: string) => Promise<{ workspaceId: string }>;
  /** E3: writes the workspace as unimux.json in its folder; resolves to the file. */
  saveRecipe: (workspaceId: string, overwrite: boolean) => Promise<string>;
  /** E4: the dev server offer: a browser split at localhost:port, or never mind. */
  openPortOffer: (workspaceId: string, port: number) => Promise<void>;
  dismissPortOffer: (workspaceId: string, port: number) => Promise<void>;
  /** E4: a dev server on this port restarted (browser panes on it reload). */
  onBrowserReload: (cb: (port: number) => void) => () => void;
  /** E9: a pane's activity (state changes, notifications, exits), oldest first. */
  activityGet: (surfaceId: string) => Promise<ActivityEntry[]>;
  /** E9/E11: asks where to save `text` (a Save dialog, `defaultName` in Downloads); the path, or null when cancelled. */
  saveText: (defaultName: string, text: string) => Promise<string | null>;
  /** E11: pane basics. */
  renamePane: (workspaceId: string, paneId: string, title: string) => Promise<void>;
  setPanePinned: (workspaceId: string, paneId: string, pinned: boolean) => Promise<void>;
  duplicatePane: (workspaceId: string, paneId: string) => Promise<{ paneId: string; surfaceId: string } | null>;
  movePane: (workspaceId: string, paneId: string, targetWorkspaceId: string) => Promise<void>;
  resizePane: (direction: FocusDirection) => Promise<void>;
  focusPaneIndex: (index: number) => Promise<void>;
  /** The host's copy of a terminal (up to 5000 lines) as plain text. */
  paneScrollback: (surfaceId: string) => Promise<string>;
  /** E10: runs an automation's command once with sample event data. */
  testAutomation: (def: { event: string; command: string }) => Promise<{ code: number | null; output: string; timedOut: boolean; error?: string }>;
  /** A shell in that folder, split right of the focused pane. */
  addFolderToWorkspace: (folder: string) => Promise<{ workspaceId: string; surfaceId: string }>;
  pinRecentFolder: (folder: string, pinned: boolean) => Promise<void>;
  removeRecentFolder: (folder: string) => Promise<void>;

  // E5: search everywhere
  /** Every terminal pane's matches (newest first), grouped by pane in layout order. */
  searchAll: (
    query: string,
    opts?: SearchOptions,
  ) => Promise<Array<{ workspaceId: string; paneId: string; surfaceId: string; matches: LineMatch[]; total: number }>>;

  // E2: quick reply
  /** A waiting pane's last screen lines and the answers detected in them. */
  panePrompt: (surfaceId: string) => Promise<{ lines: string[]; choices: Array<{ label: string; keys: string }> }>;
  /** A toast for a waiting pane was clicked: open its quick reply. */
  onQuickReply: (cb: (surfaceId: string) => void) => () => void;

  // E1: review an agent's work
  /** The workspace's changes since its branch left the base branch (or against HEAD). */
  reviewDiff: (workspaceId: string) => Promise<{
    base: string;
    baseLabel: string;
    branch: string;
    files: FileDiff[];
    uncommitted: number;
    truncated?: boolean;
    ghAvailable: boolean;
  }>;
  reviewCommit: (workspaceId: string, message: string) => Promise<void>;
  reviewPush: (workspaceId: string) => Promise<void>;
  /** `gh pr create --fill`; resolves to the pull request's URL. */
  reviewOpenPr: (workspaceId: string) => Promise<{ url: string }>;
  /** Drops uncommitted changes and new files; commits stay. */
  reviewDiscard: (workspaceId: string) => Promise<void>;

  // E13: file explorer
  /** One folder's entries (folders first, with git status); `rel` '' is the workspace folder. */
  listFolder: (root: string, rel: string) => Promise<{ entries: FileEntry[]; truncated?: boolean }>;
  /** A new empty file or folder in `relDir`; resolves to its relative path. */
  createEntry: (root: string, relDir: string, name: string, kind: 'file' | 'dir') => Promise<string>;
  /** Renames in place; resolves to the new relative path. */
  renameEntry: (root: string, rel: string, newName: string) => Promise<string>;
  /** Live updates for these folders ([] stops). */
  watchFolders: (roots: string[]) => Promise<void>;
  onFolderChanged: (cb: (root: string, dirs: string[], git: boolean) => void) => () => void;
  /** A new terminal tab in the focused pane, in `cwd`, with the agent typed at its prompt. */
  startAgentHere: (cwd: string, agentId: string) => Promise<{ surfaceId: string }>;
  /** Moves a file or folder inside an open workspace folder to the Recycle Bin. */
  trashItem: (absPath: string) => Promise<void>;
  /** Shows the item selected in Windows File Explorer. */
  revealPath: (absPath: string) => void;
  /** E6: opens a folder in Windows File Explorer (folders only). */
  openPath: (absPath: string) => Promise<void>;
  /** Opens a file (at a line) or folder in the editor from Settings; rejects with why it couldn't. */
  openInEditor: (absPath: string, line?: number, col?: number) => Promise<void>;
  /** The path of a file dropped from Windows File Explorer ('' when it has none). */
  pathForFile: (file: File) => string;

  // Settings
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  /** Pause app shortcuts while Settings records a new key binding. */
  setShortcutRecording: (recording: boolean) => void;
  /** E7: Esc becomes "stop broadcast" in main's key intercept while broadcast input is on. */
  setBroadcastActive: (on: boolean) => void;

  // E0: the agent list's commands that are on PATH (agent id -> installed).
  checkAgentsInstalled: () => Promise<Record<string, boolean>>;

  // B2/E0: Claude Code / Codex / Gemini CLI / Copilot CLI hooks
  agentHookStatus: () => Promise<Record<HookAgentId, { connected: boolean; path: string; blocked?: string }>>;
  agentHookPreview: (
    agent: HookAgentId,
    action: 'install' | 'uninstall',
  ) => Promise<{ path: string; diff: string; error?: string }>;
  agentHookApply: (
    agent: HookAgentId,
    action: 'install' | 'uninstall',
  ) => Promise<{ ok: boolean; path: string; backupPath?: string; error?: string }>;

  // Browser Bridge (Main -> Renderer webview)
  onBrowserBridgeRequest: (cb: (req: BrowserBridgeRequest) => void) => () => void;
  sendBrowserBridgeResponse: (resp: BrowserBridgeResponse) => void;

  // Window & System
  windowMinimize: () => void;
  windowMaximizeToggle: () => void;
  windowClose: () => void;
  windowIsMaximized: () => Promise<boolean>;
  onMaximizedChange: (cb: (maximized: boolean) => void) => () => void;
  openExternalUrl: (url: string) => void;
  openWebviewDevTools: (webContentsId: number) => void;
  onShortcutAction: (cb: (action: string) => void) => () => void;
  /** Whether the background host runs an older build than this window (null when it doesn't). */
  hostStatus: () => Promise<{ outdated: string | null }>;
  onHostStatus: (cb: (status: { outdated: string | null }) => void) => () => void;
  /** Stops the background host (it saves layout and scrollback) and starts a new one. */
  restartHost: () => Promise<void>;
  /** Writes a renderer error (error boundary, uncaught error) to main.log. */
  logRendererError: (report: RendererErrorReport) => void;
}

const api: UnimuxApi = {
  getInitialState: () => ipcRenderer.invoke('mux:get-state'),
  onStateChange: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, state: MuxStateSnapshot) => cb(state);
    ipcRenderer.on('mux:state', handler);
    return () => ipcRenderer.removeListener('mux:state', handler);
  },

  ptyAttach: (surfaceId) => ipcRenderer.invoke('pty:attach', surfaceId),
  ptyWrite: (surfaceId, data) => ipcRenderer.send('pty:write', surfaceId, data),
  ptyResize: (surfaceId, cols, rows) => ipcRenderer.send('pty:resize', surfaceId, cols, rows),
  onPtyData: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, surfaceId: string, data: string, seq: number) =>
      cb(surfaceId, data, seq);
    ipcRenderer.on('pty:data', handler);
    return () => ipcRenderer.removeListener('pty:data', handler);
  },
  onPtyExit: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, surfaceId: string, exitCode: number) => cb(surfaceId, exitCode);
    ipcRenderer.on('pty:exit', handler);
    return () => ipcRenderer.removeListener('pty:exit', handler);
  },

  onPtyReset: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, surfaceId: string) => cb(surfaceId);
    ipcRenderer.on('pty:reset', handler);
    return () => ipcRenderer.removeListener('pty:reset', handler);
  },
  restartSurface: (surfaceId, mode) => ipcRenderer.invoke('pty:restart', surfaceId, mode),

  createWorkspace: (opts) => ipcRenderer.invoke('mux:create-workspace', opts),
  selectWorkspace: (workspaceId) => ipcRenderer.invoke('mux:select-workspace', workspaceId),
  selectWorkspaceByIndex: (index) => ipcRenderer.invoke('mux:select-workspace-index', index),
  cycleWorkspace: (step) => ipcRenderer.invoke('mux:cycle-workspace', step),
  reorderWorkspaces: (fromIndex, toIndex) => ipcRenderer.invoke('mux:reorder-workspaces', fromIndex, toIndex),
  renameWorkspace: (workspaceId, title) => ipcRenderer.invoke('mux:rename-workspace', workspaceId, title),
  setWorkspaceColor: (workspaceId, color) => ipcRenderer.invoke('mux:set-workspace-color', workspaceId, color),
  closeWorkspace: (workspaceId) => ipcRenderer.invoke('mux:close-workspace', workspaceId),

  splitPane: (opts) => ipcRenderer.invoke('mux:split-pane', opts),
  createSurfaceInPane: (opts) => ipcRenderer.invoke('mux:create-surface', opts),
  focusPane: (workspaceId, paneId) => ipcRenderer.invoke('mux:focus-pane', workspaceId, paneId),
  focusDirection: (direction) => ipcRenderer.invoke('mux:focus-direction', direction),
  cycleFocus: (step) => ipcRenderer.invoke('mux:cycle-focus', step),
  selectSurface: (surfaceId) => ipcRenderer.invoke('mux:select-surface', surfaceId),
  cycleSurface: (step) => ipcRenderer.invoke('mux:cycle-surface', step),
  closeSurface: (surfaceId) => ipcRenderer.invoke('mux:close-surface', surfaceId),
  closePane: (workspaceId, paneId) => ipcRenderer.invoke('mux:close-pane', workspaceId, paneId),
  setSplitRatio: (workspaceId, splitId, ratio) => ipcRenderer.invoke('mux:set-split-ratio', workspaceId, splitId, ratio),
  equalizeSplits: (workspaceId) => ipcRenderer.invoke('mux:equalize-splits', workspaceId),
  toggleZoomPane: (workspaceId, paneId) => ipcRenderer.invoke('mux:toggle-zoom', workspaceId, paneId),
  swapPanes: (workspaceId, paneAId, paneBId) => ipcRenderer.invoke('mux:swap-panes', workspaceId, paneAId, paneBId),
  updateSurface: (surfaceId, patch) => ipcRenderer.invoke('mux:update-surface', surfaceId, patch),
  renameSurface: (surfaceId, title) => ipcRenderer.invoke('mux:rename-surface', surfaceId, title),
  setControlGrant: (surfaceId, granted) => ipcRenderer.invoke('mux:set-control-grant', surfaceId, granted),

  markWorkspaceRead: (workspaceId) => ipcRenderer.invoke('mux:mark-read', workspaceId),
  clearAllNotifications: (workspaceId) => ipcRenderer.invoke('mux:clear-notifications', workspaceId),
  jumpToLatestUnread: () => ipcRenderer.invoke('mux:jump-unread'),
  focusNextInState: (state) => ipcRenderer.invoke('mux:focus-next-state', state),
  markNotificationRead: (notificationId) => ipcRenderer.invoke('mux:mark-notification-read', notificationId),
  markAllNotificationsRead: () => ipcRenderer.invoke('mux:mark-all-read'),
  triggerTestNotification: () => ipcRenderer.invoke('mux:test-notify'),

  createWorktreeAgent: (opts) => ipcRenderer.invoke('worktree:create', opts),
  worktreeStatus: (workspaceId) => ipcRenderer.invoke('worktree:status', workspaceId),
  closeWorktreeWorkspace: (workspaceId, opts) => ipcRenderer.invoke('worktree:close-workspace', workspaceId, opts),
  pickFolder: (defaultPath, title) => ipcRenderer.invoke('sys:pick-folder', defaultPath, title),
  openFolder: (folder) => ipcRenderer.invoke('folders:open', folder),
  readRecipe: (folder) => ipcRenderer.invoke('recipe:read', folder),
  openRecipe: (folder) => ipcRenderer.invoke('recipe:open', folder),
  saveRecipe: (workspaceId, overwrite) => ipcRenderer.invoke('recipe:save', workspaceId, overwrite),
  openPortOffer: (workspaceId, port) => ipcRenderer.invoke('ports:open-offer', workspaceId, port),
  dismissPortOffer: (workspaceId, port) => ipcRenderer.invoke('ports:dismiss-offer', workspaceId, port),
  activityGet: (surfaceId) => ipcRenderer.invoke('activity:get', surfaceId),
  saveText: (defaultName, text) => ipcRenderer.invoke('sys:save-text', defaultName, text),
  renamePane: (workspaceId, paneId, title) => ipcRenderer.invoke('mux:rename-pane', workspaceId, paneId, title),
  setPanePinned: (workspaceId, paneId, pinned) => ipcRenderer.invoke('mux:set-pane-pinned', workspaceId, paneId, pinned),
  duplicatePane: (workspaceId, paneId) => ipcRenderer.invoke('mux:duplicate-pane', workspaceId, paneId),
  movePane: (workspaceId, paneId, target) => ipcRenderer.invoke('mux:move-pane', workspaceId, paneId, target),
  resizePane: (direction) => ipcRenderer.invoke('mux:resize-pane', direction),
  focusPaneIndex: (index) => ipcRenderer.invoke('mux:focus-pane-index', index),
  paneScrollback: (surfaceId) => ipcRenderer.invoke('pane:scrollback', surfaceId),
  testAutomation: (def) => ipcRenderer.invoke('automation:test', def),
  onBrowserReload: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, port: number) => cb(port);
    ipcRenderer.on('browser:reload', handler);
    return () => ipcRenderer.removeListener('browser:reload', handler);
  },
  panePrompt: (surfaceId) => ipcRenderer.invoke('pane:prompt', surfaceId),
  searchAll: (query, opts) => ipcRenderer.invoke('search:all', query, opts),
  onQuickReply: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, surfaceId: string) => cb(surfaceId);
    ipcRenderer.on('mux:quick-reply', handler);
    return () => ipcRenderer.removeListener('mux:quick-reply', handler);
  },
  reviewDiff: (workspaceId) => ipcRenderer.invoke('review:diff', workspaceId),
  reviewCommit: (workspaceId, message) => ipcRenderer.invoke('review:commit', workspaceId, message),
  reviewPush: (workspaceId) => ipcRenderer.invoke('review:push', workspaceId),
  reviewOpenPr: (workspaceId) => ipcRenderer.invoke('review:open-pr', workspaceId),
  reviewDiscard: (workspaceId) => ipcRenderer.invoke('review:discard', workspaceId),
  listFolder: (root, rel) => ipcRenderer.invoke('fs:list', root, rel),
  createEntry: (root, relDir, name, kind) => ipcRenderer.invoke('fs:create', root, relDir, name, kind),
  renameEntry: (root, rel, newName) => ipcRenderer.invoke('fs:rename', root, rel, newName),
  watchFolders: (roots) => ipcRenderer.invoke('fs:watch', roots),
  onFolderChanged: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, root: string, dirs: string[], git: boolean) => cb(root, dirs, git);
    ipcRenderer.on('fs:changed', handler);
    return () => ipcRenderer.removeListener('fs:changed', handler);
  },
  startAgentHere: (cwd, agentId) => ipcRenderer.invoke('agents:start-here', cwd, agentId),
  trashItem: (absPath) => ipcRenderer.invoke('sys:trash-item', absPath),
  revealPath: (absPath) => ipcRenderer.send('sys:reveal-path', absPath),
  openInEditor: (absPath, line, col) => ipcRenderer.invoke('sys:open-in-editor', absPath, line, col),
  openPath: (absPath) => ipcRenderer.invoke('sys:open-path', absPath),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  addFolderToWorkspace: (folder) => ipcRenderer.invoke('folders:add-to-workspace', folder),
  pinRecentFolder: (folder, pinned) => ipcRenderer.invoke('folders:pin-recent', folder, pinned),
  removeRecentFolder: (folder) => ipcRenderer.invoke('folders:remove-recent', folder),

  updateSettings: (patch) => ipcRenderer.invoke('mux:update-settings', patch),
  setShortcutRecording: (recording) => ipcRenderer.send('shortcuts:set-recording', recording),
  setBroadcastActive: (on) => ipcRenderer.send('shortcuts:set-broadcast', on),

  checkAgentsInstalled: () => ipcRenderer.invoke('agents:check-installed'),
  agentHookStatus: () => ipcRenderer.invoke('agents:hook-status'),
  agentHookPreview: (agent, action) => ipcRenderer.invoke('agents:hook-preview', agent, action),
  agentHookApply: (agent, action) => ipcRenderer.invoke('agents:hook-apply', agent, action),

  onBrowserBridgeRequest: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, req: BrowserBridgeRequest) => cb(req);
    ipcRenderer.on('browser:bridge-request', handler);
    return () => ipcRenderer.removeListener('browser:bridge-request', handler);
  },
  sendBrowserBridgeResponse: (resp) => ipcRenderer.send('browser:bridge-response', resp),

  windowMinimize: () => ipcRenderer.send('win:minimize'),
  windowMaximizeToggle: () => ipcRenderer.send('win:maximize-toggle'),
  windowClose: () => ipcRenderer.send('win:close'),
  windowIsMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  onMaximizedChange: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on('win:maximized', handler);
    return () => ipcRenderer.removeListener('win:maximized', handler);
  },
  openExternalUrl: (url) => ipcRenderer.send('sys:open-external', url),
  openWebviewDevTools: (wcId) => ipcRenderer.send('sys:webview-devtools', wcId),
  logRendererError: (report) => ipcRenderer.send('sys:log-error', report),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  onHostStatus: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, status: { outdated: string | null }) => cb(status);
    ipcRenderer.on('host:status', handler);
    return () => ipcRenderer.removeListener('host:status', handler);
  },
  restartHost: () => ipcRenderer.invoke('host:restart'),
  onShortcutAction: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('mux:shortcut', handler);
    return () => ipcRenderer.removeListener('mux:shortcut', handler);
  },
};

contextBridge.exposeInMainWorld('unimux', api);
