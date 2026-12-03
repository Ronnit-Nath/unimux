import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  addSurfaceToPane,
  collectPanes,
  collectSurfaceIds,
  createId,
  createPaneNode,
  cyclePaneFocus,
  equalizeSplits,
  findAdjacentPane,
  findPane,
  findPaneBySurfaceId,
  removePaneFromTree,
  removeSurfaceFromTree,
  setActiveSurfaceInPane,
  splitPane,
  swapPanesInTree,
  updateSplitRatio,
  insertPaneBeside,
  resizePaneInTree,
  updatePaneInTree,
} from '../../src/shared/splitTree';
import { nextSurfaceInState } from '../../src/shared/paneStates';
import { autoTerminalTitle, isShellDefaultTitle, shellLabel } from '../../src/shared/terminalTitle';
import { DEFAULT_SETTINGS, WORKSPACE_COLORS } from '../../src/shared/themes';
import type {
  AgentStatus,
  AppSettings,
  BrowserSurface,
  PaneState,
  FocusDirection,
  LayoutNode,
  LogEntry,
  MuxStateSnapshot,
  NotificationItem,
  PaneNode,
  ShellProfile,
  SplitDirection,
  SplitOrientation,
  Surface,
  TerminalSurface,
  Workspace,
  WorkspaceMetadata,
  WorktreeInfo,
} from '../../src/shared/types';
import { SessionStore, sanitizeSettingsPatch } from './sessionStore';
import { resolveShellProfile } from './shellProfiles';
import { windowsPtyFor } from '../../src/shared/windowsPty';
import { devServerUrl, isLocalUrlOnPort } from '../../src/shared/devServers';
import { sameRepo, workspaceRepoRoot } from '../../src/shared/worktrees';
import {
  addRecentFolder,
  findWorkspaceForFolder,
  removeRecentFolder,
  setRecentFolderPinned,
  sortedRecentFolders,
  type RecentFolder,
} from '../../src/shared/folders';

const WINDOWS_PTY = windowsPtyFor(process.platform, os.release());

/** E3: a recipe's layout as the host builds it (cwd absolute; env merged per terminal). */
export type RecipePlanTab =
  | { type: 'terminal'; cwd: string; title?: string; shellProfileId?: string; env?: Record<string, string> }
  | { type: 'browser'; url: string; title?: string };
export type RecipePlanNode =
  | { pane: RecipePlanTab[] }
  | { split: SplitDirection; ratio: number; first: RecipePlanNode; second: RecipePlanNode };

export class MuxStateManager extends EventEmitter {
  private workspaces: Workspace[] = [];
  private surfaces: Record<string, Surface> = {};
  private activeWorkspaceId = '';
  private notifications: NotificationItem[] = [];
  private metadata: Record<string, WorkspaceMetadata> = {};
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private shellProfiles: ShellProfile[] = [];
  private socketPath = '';
  private saveTimer: NodeJS.Timeout | null = null;
  /** E14: Open Recent (saved in recent-folders.json). */
  private recentFolders: RecentFolder[] = [];

  constructor(
    private readonly store: SessionStore,
    shellProfiles: ShellProfile[],
    socketPath: string,
  ) {
    super();
    this.shellProfiles = shellProfiles;
    this.socketPath = socketPath;
    this.settings = store.loadSettings();
    this.recentFolders = store.loadRecentFolders();

    const restored = this.settings.restoreSessionOnLaunch ? store.loadSession() : null;
    if (restored) {
      this.workspaces = restored.workspaces;
      this.surfaces = restored.surfaces;
      this.activeWorkspaceId = restored.activeWorkspaceId;
      // Restored terminals start new shells (with today's default profile): fresh titles.
      for (const [id, s] of Object.entries(this.surfaces)) {
        if (s.type !== 'terminal') continue;
        const shellName = this.shellNameFor(s.shellProfileId);
        this.surfaces[id] = { ...s, shellName, programTitle: undefined, title: autoTerminalTitle(s.cwd, shellName) };
      }
    } else {
      this.createInitialWorkspace();
    }
  }

  private createInitialWorkspace(): void {
    const home = this.defaultFolder() ?? os.homedir();
    const termId = createId('surf');
    const pane = createPaneNode([termId], termId);
    const wsId = createId('ws');
    const now = Date.now();

    this.surfaces[termId] = this.newTerminalSurface(termId, home, undefined, now);

    this.workspaces = [
      {
        id: wsId,
        title: path.basename(home) || 'Workspace 1',
        color: WORKSPACE_COLORS[0],
        root: pane,
        focusedPaneId: pane.id,
        zoomedPaneId: null,
        cwd: home,
        folder: home,
        statuses: {},
        progress: null,
        logs: [],
        unreadCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    ];
    this.activeWorkspaceId = wsId;
  }

  /** The shell a new PTY for this profile runs (same resolution as PtyManager.spawn). */
  private shellNameFor(shellProfileId: string | undefined): string {
    return shellLabel(resolveShellProfile(this.shellProfiles, shellProfileId, this.settings.defaultShellId).executable);
  }

  private newTerminalSurface(
    id: string,
    cwd: string,
    shellProfileId: string | undefined,
    now: number,
  ): TerminalSurface {
    const shellName = this.shellNameFor(shellProfileId);
    return {
      id,
      type: 'terminal',
      title: autoTerminalTitle(cwd, shellName),
      cwd,
      shellProfileId,
      shellName,
      createdAt: now,
    };
  }

  getSnapshot(): MuxStateSnapshot {
    return {
      workspaces: this.workspaces,
      surfaces: this.surfaces,
      activeWorkspaceId: this.activeWorkspaceId,
      notifications: this.notifications,
      metadata: this.metadata,
      settings: this.settings,
      shellProfiles: this.shellProfiles,
      socketPath: this.socketPath,
      recentFolders: sortedRecentFolders(this.recentFolders),
      windowsPty: WINDOWS_PTY,
    };
  }

  getSettings(): AppSettings {
    return this.settings;
  }

  getWorkspaces(): Workspace[] {
    return this.workspaces;
  }

  getWorkspace(idOrRef?: string): Workspace | undefined {
    if (!idOrRef) return this.workspaces.find((w) => w.id === this.activeWorkspaceId);
    return (
      this.workspaces.find((w) => w.id === idOrRef) ??
      this.workspaces.find((w) => (w.customTitle ?? w.title).toLowerCase() === idOrRef.toLowerCase())
    );
  }

  getSurface(surfaceId: string): Surface | undefined {
    return this.surfaces[surfaceId];
  }

  getActiveWorkspace(): Workspace {
    return this.workspaces.find((w) => w.id === this.activeWorkspaceId) ?? this.workspaces[0];
  }

  getWorkspaceForSurface(surfaceId: string): Workspace | undefined {
    return this.workspaces.find((w) => collectSurfaceIds(w.root).includes(surfaceId));
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.store.saveSession({
        version: 1,
        activeWorkspaceId: this.activeWorkspaceId,
        workspaces: this.workspaces,
        surfaces: this.surfaces,
      });
    }, 350);
  }

  flushSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.store.saveSession({
      version: 1,
      activeWorkspaceId: this.activeWorkspaceId,
      workspaces: this.workspaces,
      surfaces: this.surfaces,
    });
  }

  private emitChanged(): void {
    this.scheduleSave();
    this.emit('changed', this.getSnapshot());
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...sanitizeSettingsPatch(patch) };
    this.store.saveSettings(this.settings);
    this.emit('changed', this.getSnapshot());
    return this.settings;
  }

  setMetadata(nextMetadata: Record<string, WorkspaceMetadata>): void {
    // Polled every few seconds; don't broadcast a full snapshot when nothing changed.
    if (JSON.stringify(nextMetadata) === JSON.stringify(this.metadata)) return;
    this.metadata = nextMetadata;
    this.emit('changed', this.getSnapshot());
  }

  createWorkspace(opts?: {
    title?: string;
    cwd?: string;
    color?: string;
    shellProfileId?: string;
    initialUrl?: string;
    activate?: boolean;
    /** D1: the git worktree this workspace is for; it's placed after the repo's other workspaces. */
    worktree?: WorktreeInfo;
  }): { workspace: Workspace; surface: Surface; paneId: string } {
    const cwd = opts?.cwd || this.defaultFolder() || this.getActiveWorkspace()?.cwd || os.homedir();
    const now = Date.now();
    const surfaceId = createId('surf');
    const pane = createPaneNode([surfaceId], surfaceId);
    const wsId = createId('ws');
    const color = opts?.color || WORKSPACE_COLORS[this.workspaces.length % WORKSPACE_COLORS.length];

    const surface: Surface = opts?.initialUrl
      ? ({
          id: surfaceId,
          type: 'browser',
          title: 'Browser',
          url: opts.initialUrl,
          createdAt: now,
        } satisfies BrowserSurface)
      : this.newTerminalSurface(surfaceId, cwd, opts?.shellProfileId, now);

    const workspace: Workspace = {
      id: wsId,
      // A drive root ("C:\") has no base name: it's titled "C:".
      title: opts?.title || path.basename(cwd) || cwd.replace(/[\\/]+$/, '') || `Workspace ${this.workspaces.length + 1}`,
      customTitle: opts?.title,
      color,
      root: pane,
      focusedPaneId: pane.id,
      zoomedPaneId: null,
      cwd,
      folder: cwd,
      ...(opts?.worktree ? { worktree: opts.worktree } : {}),
      statuses: {},
      progress: null,
      logs: [],
      unreadCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.surfaces[surfaceId] = surface;
    // D1: next to the repo's other workspaces, so its sidebar group (and Ctrl+1..9) stays in order.
    const repo = opts?.worktree?.repoRoot;
    let lastOfRepo = -1;
    if (repo) {
      this.workspaces.forEach((w, i) => {
        const root = workspaceRepoRoot(w, this.metadata[w.id]);
        if (root && sameRepo(root, repo)) lastOfRepo = i;
      });
    }
    this.workspaces =
      lastOfRepo >= 0
        ? [...this.workspaces.slice(0, lastOfRepo + 1), workspace, ...this.workspaces.slice(lastOfRepo + 1)]
        : [...this.workspaces, workspace];
    if (opts?.activate !== false) {
      this.activeWorkspaceId = wsId;
    }
    this.emitChanged();
    return { workspace, surface, paneId: pane.id };
  }

  /**
   * E3: a new workspace laid out from a recipe. Returns the surface ids in the recipe's tab
   * order (depth first), so the caller can type each tab's command.
   */
  createWorkspaceFromPlan(opts: { title?: string; folder: string; plan: RecipePlanNode }): { workspace: Workspace; surfaceIds: string[] } {
    const now = Date.now();
    const surfaceIds: string[] = [];
    const build = (node: RecipePlanNode): LayoutNode => {
      if ('pane' in node) {
        const ids = node.pane.map((tab) => {
          const id = createId('surf');
          surfaceIds.push(id);
          if (tab.type === 'browser') {
            this.surfaces[id] = {
              id,
              type: 'browser',
              title: tab.title || safeUrlTitle(tab.url),
              ...(tab.title ? { customTitle: tab.title } : {}),
              url: tab.url,
              createdAt: now,
            } satisfies BrowserSurface;
          } else {
            const surface = this.newTerminalSurface(id, tab.cwd, tab.shellProfileId, now);
            if (tab.title) surface.customTitle = tab.title;
            if (tab.env) surface.env = { ...tab.env };
            this.surfaces[id] = surface;
          }
          return id;
        });
        return createPaneNode(ids, ids[0]);
      }
      return {
        kind: 'split',
        id: createId('split'),
        direction: node.split,
        ratio: Math.min(0.9, Math.max(0.1, node.ratio)),
        first: build(node.first),
        second: build(node.second),
      };
    };
    const root = build(opts.plan);
    const firstPane = collectPanes(root)[0];
    const workspace: Workspace = {
      id: createId('ws'),
      title: opts.title || path.basename(opts.folder) || opts.folder,
      ...(opts.title ? { customTitle: opts.title } : {}),
      color: WORKSPACE_COLORS[this.workspaces.length % WORKSPACE_COLORS.length],
      root,
      focusedPaneId: firstPane.id,
      zoomedPaneId: null,
      cwd: opts.folder,
      folder: opts.folder,
      statuses: {},
      progress: null,
      logs: [],
      unreadCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.workspaces = [...this.workspaces, workspace];
    this.activeWorkspaceId = workspace.id;
    this.emitChanged();
    return { workspace, surfaceIds };
  }

  /**
   * E4: offer a dev server port once per workspace (not when a browser pane there already
   * shows it). Returns whether an offer was added.
   */
  offerPort(workspaceId: string, port: number): boolean {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws || ws.offeredPorts?.includes(port)) return false;
    const shown = collectSurfaceIds(ws.root).some((id) => {
      const s = this.surfaces[id];
      return s?.type === 'browser' && isLocalUrlOnPort(s.url, port);
    });
    this.replaceWorkspace({
      ...ws,
      offeredPorts: [...(ws.offeredPorts ?? []), port].slice(-200),
      portOffers: shown ? (ws.portOffers ?? []) : [...(ws.portOffers ?? []), port],
    });
    return !shown;
  }

  dismissPortOffer(workspaceId: string, port: number): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws?.portOffers?.includes(port)) return;
    this.replaceWorkspace({ ...ws, portOffers: ws.portOffers.filter((p) => p !== port) });
  }

  /** E4: the offer's "Open": a browser split on the right of the focused pane, at localhost:port. */
  openPortOffer(workspaceId: string, port: number): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) throw new Error('Workspace not found');
    this.dismissPortOffer(workspaceId, port);
    this.splitWorkspacePane({ workspaceId, orientation: 'right', surfaceType: 'browser', url: devServerUrl(port) });
  }

  private replaceWorkspace(next: Workspace): void {
    this.workspaces = this.workspaces.map((w) => (w.id === next.id ? next : w));
    this.emitChanged();
  }

  // ---- E11: pane basics ----

  private paneOf(workspaceId: string, paneId: string): { ws: Workspace; pane: PaneNode } {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    const pane = ws ? findPane(ws.root, paneId) : null;
    if (!ws || !pane) throw new Error('Pane not found');
    return { ws, pane };
  }

  renamePane(workspaceId: string, paneId: string, title: string): void {
    const { ws } = this.paneOf(workspaceId, paneId);
    const name = title.trim().slice(0, 80);
    this.replaceWorkspace({ ...ws, root: updatePaneInTree(ws.root, paneId, { customTitle: name || undefined }) });
  }

  setPanePinned(workspaceId: string, paneId: string, pinned: boolean): void {
    const { ws } = this.paneOf(workspaceId, paneId);
    this.replaceWorkspace({ ...ws, root: updatePaneInTree(ws.root, paneId, { pinned: pinned || undefined }) });
  }

  /** A new pane to the right: a shell in the same folder and shell profile, or the same page. */
  duplicatePane(workspaceId: string, paneId: string): { paneId: string; surfaceId: string } | null {
    const { pane } = this.paneOf(workspaceId, paneId);
    const s = this.surfaces[pane.activeSurfaceId];
    if (!s) return null;
    const res =
      s.type === 'browser'
        ? this.splitWorkspacePane({ workspaceId, paneId, orientation: 'right', surfaceType: 'browser', url: s.url })
        : this.splitWorkspacePane({ workspaceId, paneId, orientation: 'right', cwd: s.cwd, shellProfileId: s.shellProfileId });
    return res ? { paneId: res.newPaneId, surfaceId: res.surface.id } : null;
  }

  /** Moves a pane with its tabs (programs keep running) next to the target workspace's focused pane. */
  movePane(workspaceId: string, paneId: string, targetWorkspaceId: string): void {
    const { ws, pane } = this.paneOf(workspaceId, paneId);
    if (workspaceId === targetWorkspaceId) throw new Error('The pane is already in that workspace');
    const target = this.workspaces.find((w) => w.id === targetWorkspaceId);
    if (!target) throw new Error('Workspace not found');
    const { root: rest, fallbackPaneId } = removePaneFromTree(ws.root, paneId);
    if (!rest) throw new Error("It's the workspace's only pane: there's nothing to move it out of");
    const placed = insertPaneBeside(target.root, target.focusedPaneId, 'right', pane);
    if (!placed) throw new Error('Could not place the pane');
    const now = Date.now();
    this.workspaces = this.workspaces.map((w) => {
      if (w.id === ws.id) return { ...w, root: rest, focusedPaneId: fallbackPaneId ?? collectPanes(rest)[0].id, zoomedPaneId: w.zoomedPaneId === paneId ? null : w.zoomedPaneId, updatedAt: now };
      if (w.id === target.id) return { ...w, root: placed, focusedPaneId: paneId, zoomedPaneId: null, updatedAt: now };
      return w;
    });
    this.activeWorkspaceId = target.id;
    this.recomputeUnreadCount(ws.id);
    this.recomputeUnreadCount(target.id);
    this.emitChanged();
  }

  /** Alt+1..9: pane N (from 0) of the active workspace, in layout order. */
  focusPaneByIndex(index: number): boolean {
    const ws = this.getActiveWorkspace();
    const pane = ws ? collectPanes(ws.root)[index] : undefined;
    return pane ? this.focusPane(ws.id, pane.id) : false;
  }

  /** Alt+Shift+Arrows: the divider beside the focused pane. */
  resizePane(direction: FocusDirection, workspaceId?: string, paneId?: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    const next = resizePaneInTree(ws.root, paneId ?? ws.focusedPaneId, direction);
    if (!next) return false;
    this.replaceWorkspace({ ...ws, root: next });
    return true;
  }

  getShellProfiles(): ShellProfile[] {
    return this.shellProfiles;
  }

  /** E14: Settings' default folder for new workspaces, when set and still there. */
  private defaultFolder(): string | undefined {
    const folder = this.settings.defaultFolder;
    return folder && isDirectory(folder) ? folder : undefined;
  }

  /**
   * E14: Open Folder. Switches to the workspace already in that folder, else creates one there
   * (with a shell in it). Throws for a path that isn't an existing folder.
   */
  openFolder(folder: string): { workspaceId: string; created: boolean } {
    const resolved = checkFolder(folder);
    // Compared by real path too: a shell reports its folder in long form (C:\Users\Jane Doe),
    // while a path may come in 8.3 form (C:\Users\JANEDO~1) or through a junction.
    const real = realFolder(resolved);
    const existing =
      findWorkspaceForFolder(this.workspaces, resolved) ??
      this.workspaces.find((w) => realFolder(w.cwd) === real || (w.worktree && realFolder(w.worktree.path) === real));
    // The open workspace's own spelling of the folder, whatever case or slashes were typed.
    this.rememberFolder(existing?.cwd ?? resolved);
    if (existing) {
      this.selectWorkspace(existing.id);
      return { workspaceId: existing.id, created: false };
    }
    const { workspace } = this.createWorkspace({ cwd: resolved });
    return { workspaceId: workspace.id, created: true };
  }

  /** E14: Add Folder to Workspace: a shell in that folder, split right of the focused pane. */
  addFolderToWorkspace(folder: string, workspaceId?: string): { workspaceId: string; surfaceId: string } {
    const resolved = checkFolder(folder);
    const res = this.splitWorkspacePane({ workspaceId, orientation: 'right', cwd: resolved });
    if (!res) throw new Error('No workspace to add the folder to');
    this.rememberFolder(resolved);
    return { workspaceId: res.workspace.id, surfaceId: res.surface.id };
  }

  setRecentFolderPinned(folder: string, pinned: boolean): void {
    this.recentFolders = setRecentFolderPinned(this.recentFolders, folder, pinned);
    this.store.saveRecentFolders(this.recentFolders);
    this.emit('changed', this.getSnapshot());
  }

  removeRecentFolder(folder: string): void {
    this.recentFolders = removeRecentFolder(this.recentFolders, folder);
    this.store.saveRecentFolders(this.recentFolders);
    this.emit('changed', this.getSnapshot());
  }

  private rememberFolder(folder: string): void {
    this.recentFolders = addRecentFolder(this.recentFolders, folder, Date.now());
    this.store.saveRecentFolders(this.recentFolders);
  }

  selectWorkspace(workspaceId: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.activeWorkspaceId = ws.id;
    this.markWorkspaceRead(ws.id);
    this.emitChanged();
    return true;
  }

  selectWorkspaceByIndex(index: number): boolean {
    const ws = this.workspaces[index];
    if (!ws) return false;
    return this.selectWorkspace(ws.id);
  }

  cycleWorkspace(step: 1 | -1): Workspace {
    const idx = this.workspaces.findIndex((w) => w.id === this.activeWorkspaceId);
    const nextIdx = (idx + step + this.workspaces.length) % this.workspaces.length;
    const next = this.workspaces[nextIdx];
    this.selectWorkspace(next.id);
    return next;
  }

  reorderWorkspaces(fromIndex: number, toIndex: number): void {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= this.workspaces.length ||
      toIndex >= this.workspaces.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const list = [...this.workspaces];
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    this.workspaces = list;
    this.emitChanged();
  }

  renameWorkspace(workspaceId: string, title: string): boolean {
    const trimmed = title.trim();
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            customTitle: trimmed || undefined,
            title: trimmed || (path.basename(w.cwd) || w.title),
            updatedAt: Date.now(),
          }
        : w,
    );
    this.emitChanged();
    return true;
  }

  setWorkspaceColor(workspaceId: string, color: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, color, updatedAt: Date.now() } : w,
    );
    this.emitChanged();
    return true;
  }

  closeWorkspace(workspaceId: string): string[] {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return [];
    const removedSurfaceIds = collectSurfaceIds(ws.root);

    if (this.workspaces.length <= 1) {
      // Replace the last workspace with a fresh one so the window stays usable.
      for (const id of removedSurfaceIds) {
        delete this.surfaces[id];
      }
      this.notifications = this.notifications.filter((n) => n.workspaceId !== ws.id);
      this.createInitialWorkspace();
      this.emitChanged();
      return removedSurfaceIds;
    }

    const idx = this.workspaces.findIndex((w) => w.id === ws.id);
    this.workspaces = this.workspaces.filter((w) => w.id !== ws.id);
    for (const id of removedSurfaceIds) {
      delete this.surfaces[id];
    }
    this.notifications = this.notifications.filter((n) => n.workspaceId !== ws.id);

    if (this.activeWorkspaceId === ws.id) {
      const next = this.workspaces[Math.min(idx, this.workspaces.length - 1)];
      this.activeWorkspaceId = next.id;
    }
    this.emitChanged();
    return removedSurfaceIds;
  }

  splitWorkspacePane(opts: {
    workspaceId?: string;
    paneId?: string;
    orientation: SplitOrientation;
    surfaceType?: 'terminal' | 'browser';
    url?: string;
    cwd?: string;
    shellProfileId?: string;
  }): { workspace: Workspace; newPaneId: string; surface: Surface } | null {
    const ws = this.getWorkspace(opts.workspaceId);
    if (!ws) return null;
    const targetPaneId = opts.paneId || ws.focusedPaneId;
    const now = Date.now();
    const surfaceId = createId('surf');
    const cwd = opts.cwd || ws.cwd;

    const surface: Surface =
      opts.surfaceType === 'browser'
        ? ({
            id: surfaceId,
            type: 'browser',
            title: opts.url ? safeUrlTitle(opts.url) : 'Browser',
            url: opts.url || 'https://example.com',
            createdAt: now,
          } satisfies BrowserSurface)
        : this.newTerminalSurface(surfaceId, cwd, opts.shellProfileId, now);

    const res = splitPane(ws.root, targetPaneId, opts.orientation, surfaceId);
    if (!res) return null;

    this.surfaces[surfaceId] = surface;
    const updatedWs: Workspace = {
      ...ws,
      root: res.root,
      focusedPaneId: res.newPane.id,
      zoomedPaneId: null,
      updatedAt: now,
    };
    this.workspaces = this.workspaces.map((w) => (w.id === ws.id ? updatedWs : w));
    this.emitChanged();
    return { workspace: updatedWs, newPaneId: res.newPane.id, surface };
  }

  createSurfaceInPane(opts: {
    workspaceId?: string;
    paneId?: string;
    surfaceType?: 'terminal' | 'browser';
    url?: string;
    cwd?: string;
    shellProfileId?: string;
    activate?: boolean;
  }): { workspace: Workspace; paneId: string; surface: Surface } | null {
    const ws = this.getWorkspace(opts.workspaceId);
    if (!ws) return null;
    const paneId = opts.paneId || ws.focusedPaneId;
    if (!findPane(ws.root, paneId)) return null;

    const now = Date.now();
    const surfaceId = createId('surf');
    const cwd = opts.cwd || ws.cwd;

    const surface: Surface =
      opts.surfaceType === 'browser'
        ? ({
            id: surfaceId,
            type: 'browser',
            title: opts.url ? safeUrlTitle(opts.url) : 'Browser',
            url: opts.url || 'https://example.com',
            createdAt: now,
          } satisfies BrowserSurface)
        : this.newTerminalSurface(surfaceId, cwd, opts.shellProfileId, now);

    this.surfaces[surfaceId] = surface;
    const nextRoot = addSurfaceToPane(ws.root, paneId, surfaceId, opts.activate !== false);
    const updatedWs: Workspace = {
      ...ws,
      root: nextRoot,
      focusedPaneId: opts.activate !== false ? paneId : ws.focusedPaneId,
      updatedAt: now,
    };
    this.workspaces = this.workspaces.map((w) => (w.id === ws.id ? updatedWs : w));
    this.emitChanged();
    return { workspace: updatedWs, paneId, surface };
  }

  focusPane(workspaceId: string | undefined, paneId: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws || !findPane(ws.root, paneId)) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, focusedPaneId: paneId } : w,
    );
    const pane = findPane(ws.root, paneId);
    if (pane) {
      this.clearSurfaceUnread(pane.activeSurfaceId);
    }
    this.emitChanged();
    return true;
  }

  focusDirection(direction: FocusDirection, workspaceId?: string): string | null {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return null;
    const targetId = findAdjacentPane(ws.root, ws.focusedPaneId, direction);
    if (!targetId) return null;
    this.focusPane(ws.id, targetId);
    return targetId;
  }

  cycleFocus(step: 1 | -1, workspaceId?: string): string | null {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return null;
    const targetId = cyclePaneFocus(ws.root, ws.focusedPaneId, step);
    if (!targetId) return null;
    this.focusPane(ws.id, targetId);
    return targetId;
  }

  selectSurface(surfaceId: string): boolean {
    const ws = this.getWorkspaceForSurface(surfaceId);
    if (!ws) return false;
    const pane = findPaneBySurfaceId(ws.root, surfaceId);
    if (!pane) return false;
    const nextRoot = setActiveSurfaceInPane(ws.root, pane.id, surfaceId);
    this.activeWorkspaceId = ws.id;
    // A pane hidden behind another zoomed pane can't be shown: the zoom ends (E5 jumps, the
    // fleet view, Jump to Waiting).
    const zoomedPaneId = ws.zoomedPaneId && ws.zoomedPaneId !== pane.id ? null : ws.zoomedPaneId;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, root: nextRoot, focusedPaneId: pane.id, zoomedPaneId } : w,
    );
    this.clearSurfaceUnread(surfaceId);
    this.emitChanged();
    return true;
  }

  cycleSurfaceInFocusedPane(step: 1 | -1): void {
    const ws = this.getActiveWorkspace();
    const pane = findPane(ws.root, ws.focusedPaneId);
    if (!pane || pane.surfaceIds.length <= 1) return;
    const idx = pane.surfaceIds.indexOf(pane.activeSurfaceId);
    const nextIdx = (idx + step + pane.surfaceIds.length) % pane.surfaceIds.length;
    this.selectSurface(pane.surfaceIds[nextIdx]);
  }

  closeSurface(surfaceId: string): { closed: boolean; closedWorkspace?: boolean; pinned?: boolean } {
    const ws = this.getWorkspaceForSurface(surfaceId);
    if (!ws) return { closed: false };
    // E11: a pinned pane keeps at least its last tab.
    const owner = findPaneBySurfaceId(ws.root, surfaceId);
    if (owner?.pinned && owner.surfaceIds.length === 1) return { closed: false, pinned: true };

    const { root: nextRoot, fallbackPaneId } = removeSurfaceFromTree(ws.root, surfaceId);
    delete this.surfaces[surfaceId];
    this.notifications = this.notifications.map((n) =>
      n.surfaceId === surfaceId ? { ...n, surfaceId: undefined } : n,
    );

    if (!nextRoot) {
      this.closeWorkspace(ws.id);
      return { closed: true, closedWorkspace: true };
    }

    const nextFocused =
      ws.focusedPaneId && findPane(nextRoot, ws.focusedPaneId)
        ? ws.focusedPaneId
        : (fallbackPaneId ?? collectPanes(nextRoot)[0].id);

    const nextZoomed = ws.zoomedPaneId && findPane(nextRoot, ws.zoomedPaneId) ? ws.zoomedPaneId : null;

    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            root: nextRoot,
            focusedPaneId: nextFocused,
            zoomedPaneId: nextZoomed,
            updatedAt: Date.now(),
          }
        : w,
    );
    this.recomputeUnreadCount(ws.id);
    this.emitChanged();
    return { closed: true };
  }

  closePane(workspaceId: string, paneId: string): string[] {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return [];
    const pane = findPane(ws.root, paneId);
    if (!pane) return [];
    if (pane.pinned) throw new Error(`${pane.customTitle ?? 'This pane'} is pinned: unpin it to close it`);
    const removedIds = [...pane.surfaceIds];

    const { root: nextRoot, fallbackPaneId } = removePaneFromTree(ws.root, paneId);
    for (const id of removedIds) {
      delete this.surfaces[id];
    }

    if (!nextRoot) {
      this.closeWorkspace(ws.id);
      return removedIds;
    }

    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            root: nextRoot,
            focusedPaneId: fallbackPaneId ?? collectPanes(nextRoot)[0].id,
            zoomedPaneId: ws.zoomedPaneId === paneId ? null : ws.zoomedPaneId,
            updatedAt: Date.now(),
          }
        : w,
    );
    this.recomputeUnreadCount(ws.id);
    this.emitChanged();
    return removedIds;
  }

  setSplitRatio(workspaceId: string, splitId: string, ratio: number): void {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return;
    const nextRoot = updateSplitRatio(ws.root, splitId, ratio);
    if (nextRoot === ws.root) return;
    this.workspaces = this.workspaces.map((w) => (w.id === ws.id ? { ...w, root: nextRoot } : w));
    this.emitChanged();
  }

  equalizeWorkspaceSplits(workspaceId?: string): void {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, root: equalizeSplits(w.root) } : w,
    );
    this.emitChanged();
  }

  toggleZoomPane(workspaceId?: string, paneId?: string): void {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return;
    const target = paneId || ws.focusedPaneId;
    const nextZoomed = ws.zoomedPaneId === target ? null : target;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, zoomedPaneId: nextZoomed } : w,
    );
    this.emitChanged();
  }

  swapPanes(workspaceId: string, paneAId: string, paneBId: string): void {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return;
    const nextRoot = swapPanesInTree(ws.root, paneAId, paneBId);
    this.workspaces = this.workspaces.map((w) => (w.id === ws.id ? { ...w, root: nextRoot } : w));
    this.emitChanged();
  }

  updateSurface(surfaceId: string, patch: Partial<Surface>): void {
    const existing = this.surfaces[surfaceId];
    if (!existing) return;
    let next = { ...existing, ...patch } as Surface;
    // A terminal's title follows its folder and program title (see terminalTitle.ts).
    if (next.type === 'terminal' && ('cwd' in patch || 'programTitle' in patch) && !('title' in patch)) {
      next = { ...next, title: next.programTitle ?? autoTerminalTitle(next.cwd, next.shellName) };
    }
    this.surfaces[surfaceId] = next;

    // Keep workspace cwd/title synced with its active terminal when not custom-renamed
    const ws = this.getWorkspaceForSurface(surfaceId);
    if (ws && existing.type === 'terminal' && typeof (patch as Partial<TerminalSurface>).cwd === 'string') {
      const nextCwd = (patch as Partial<TerminalSurface>).cwd!;
      const activePane = findPane(ws.root, ws.focusedPaneId);
      if (activePane?.activeSurfaceId === surfaceId) {
        this.workspaces = this.workspaces.map((w) =>
          w.id === ws.id
            ? {
                ...w,
                cwd: nextCwd,
                title: w.customTitle ? w.title : path.basename(nextCwd) || w.title,
              }
            : w,
        );
      }
    }
    this.emitChanged();
  }

  /**
   * A title reported by the terminal (OSC 0/2), or undefined when its command ended. Titles a
   * shell sets about itself are dropped, so the tab shows "<folder> · <shell>".
   */
  setTerminalProgramTitle(surfaceId: string, raw: string | undefined): void {
    const existing = this.surfaces[surfaceId];
    if (!existing || existing.type !== 'terminal') return;
    const programTitle = raw === undefined || isShellDefaultTitle(raw) ? undefined : raw.trim().slice(0, 500);
    if (programTitle === existing.programTitle) return;
    this.updateSurface(surfaceId, { programTitle });
  }

  /** B1: a terminal pane's agent state, from PaneStateTracker. Undefined: not an agent. */
  setSurfaceAgent(surfaceId: string, agent: AgentStatus | undefined): void {
    const existing = this.surfaces[surfaceId];
    if (!existing || existing.type !== 'terminal') return;
    const next: TerminalSurface = { ...existing };
    if (agent) next.agent = agent;
    else delete next.agent;
    // C2: an agent runs here again (started by hand, or via the offer): the offer is done.
    if (agent && !agent.exit) delete next.restoredAgent;
    this.surfaces[surfaceId] = next;
    this.emitChanged();
    // E9: the activity timeline.
    this.emit('agent', surfaceId, agent, existing.agent);
  }

  /** Allow (or stop allowing) a terminal pane's token to control other panes. */
  setSurfaceControlGrant(surfaceId: string, granted: boolean): boolean {
    const existing = this.surfaces[surfaceId];
    if (!existing || existing.type !== 'terminal') return false;
    if (Boolean(existing.controlGranted) === granted) return true;
    this.surfaces[surfaceId] = { ...existing, controlGranted: granted || undefined };
    this.emitChanged();
    return true;
  }

  renameSurface(surfaceId: string, title: string): void {
    const existing = this.surfaces[surfaceId];
    if (!existing) return;
    const trimmed = title.trim();
    this.surfaces[surfaceId] = {
      ...existing,
      customTitle: trimmed || undefined,
      title: trimmed || existing.title,
    };
    this.emitChanged();
  }

  addNotification(opts: {
    workspaceId?: string;
    surfaceId?: string;
    title: string;
    subtitle?: string;
    body: string;
    level?: 'info' | 'success' | 'warn' | 'error';
  }): NotificationItem {
    const ws =
      (opts.surfaceId ? this.getWorkspaceForSurface(opts.surfaceId) : undefined) ??
      this.getWorkspace(opts.workspaceId) ??
      this.getActiveWorkspace();

    const isCurrentlyViewed =
      ws.id === this.activeWorkspaceId &&
      (!opts.surfaceId || findPane(ws.root, ws.focusedPaneId)?.activeSurfaceId === opts.surfaceId);

    const item: NotificationItem = {
      id: createId('notif'),
      workspaceId: ws.id,
      surfaceId: opts.surfaceId,
      title: opts.title,
      subtitle: opts.subtitle,
      body: opts.body,
      level: opts.level ?? 'info',
      read: isCurrentlyViewed,
      createdAt: Date.now(),
    };

    this.notifications = [item, ...this.notifications].slice(0, 120);

    if (!isCurrentlyViewed && opts.surfaceId && this.surfaces[opts.surfaceId]) {
      this.surfaces[opts.surfaceId] = { ...this.surfaces[opts.surfaceId], hasUnread: true };
    }
    this.recomputeUnreadCount(ws.id);
    this.emitChanged();
    this.emit('notification', item);
    return item;
  }

  markWorkspaceRead(workspaceId: string): void {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return;
    const ids = new Set(collectSurfaceIds(ws.root));
    for (const id of ids) {
      if (this.surfaces[id]?.hasUnread) {
        this.surfaces[id] = { ...this.surfaces[id], hasUnread: false };
      }
    }
    this.notifications = this.notifications.map((n) =>
      n.workspaceId === ws.id ? { ...n, read: true } : n,
    );
    this.workspaces = this.workspaces.map((w) => (w.id === ws.id ? { ...w, unreadCount: 0 } : w));
  }

  clearSurfaceUnread(surfaceId: string): void {
    if (this.surfaces[surfaceId]?.hasUnread) {
      this.surfaces[surfaceId] = { ...this.surfaces[surfaceId], hasUnread: false };
    }
    this.notifications = this.notifications.map((n) =>
      n.surfaceId === surfaceId ? { ...n, read: true } : n,
    );
    const ws = this.getWorkspaceForSurface(surfaceId);
    if (ws) {
      this.recomputeUnreadCount(ws.id);
    }
  }

  clearAllNotifications(workspaceId?: string): void {
    if (workspaceId) {
      const ws = this.getWorkspace(workspaceId);
      if (!ws) return;
      this.notifications = this.notifications.filter((n) => n.workspaceId !== ws.id);
      this.markWorkspaceRead(ws.id);
    } else {
      this.notifications = [];
      for (const ws of this.workspaces) {
        this.markWorkspaceRead(ws.id);
      }
    }
    this.emitChanged();
  }

  /** B3: focus the next pane in `state`, oldest first (Ctrl+Shift+J for waiting). */
  focusNextInState(state: PaneState): string | null {
    const ws = this.getActiveWorkspace();
    const current = ws ? findPane(ws.root, ws.focusedPaneId)?.activeSurfaceId : undefined;
    const next = nextSurfaceInState(this.getSnapshot(), state, current);
    if (!next || !this.selectSurface(next)) return null;
    return next;
  }

  markNotificationRead(notificationId: string): void {
    const item = this.notifications.find((n) => n.id === notificationId);
    if (!item || item.read) return;
    this.notifications = this.notifications.map((n) => (n.id === notificationId ? { ...n, read: true } : n));
    // The pane's unread dot stays while it has other unread alerts.
    if (item.surfaceId && !this.notifications.some((n) => n.surfaceId === item.surfaceId && !n.read)) {
      const s = this.surfaces[item.surfaceId];
      if (s?.hasUnread) this.surfaces[item.surfaceId] = { ...s, hasUnread: false };
    }
    this.recomputeUnreadCount(item.workspaceId);
    this.emitChanged();
  }

  markAllNotificationsRead(): void {
    for (const ws of this.workspaces) this.markWorkspaceRead(ws.id);
    this.emitChanged();
  }

  jumpToLatestUnread(): boolean {
    const unread = this.notifications.find((n) => !n.read);
    if (!unread) {
      const unreadWs = this.workspaces.find((w) => w.unreadCount > 0);
      if (!unreadWs) return false;
      return this.selectWorkspace(unreadWs.id);
    }
    if (unread.surfaceId && this.surfaces[unread.surfaceId]) {
      return this.selectSurface(unread.surfaceId);
    }
    return this.selectWorkspace(unread.workspaceId);
  }

  private recomputeUnreadCount(workspaceId: string): void {
    const unreadNotifs = this.notifications.filter((n) => n.workspaceId === workspaceId && !n.read).length;
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const unreadSurfaces = collectSurfaceIds(ws.root).filter((id) => this.surfaces[id]?.hasUnread).length;
    const unreadCount = Math.max(unreadNotifs, unreadSurfaces);
    this.workspaces = this.workspaces.map((w) => (w.id === workspaceId ? { ...w, unreadCount } : w));
  }

  setStatus(workspaceId: string | undefined, key: string, label: string, color?: string, icon?: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            statuses: {
              ...w.statuses,
              [key]: { key, label, color, icon, updatedAt: Date.now() },
            },
            updatedAt: Date.now(),
          }
        : w,
    );
    this.emitChanged();
    return true;
  }

  clearStatus(workspaceId: string | undefined, key: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    const next = { ...ws.statuses };
    delete next[key];
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, statuses: next, updatedAt: Date.now() } : w,
    );
    this.emitChanged();
    return true;
  }

  setProgress(workspaceId: string | undefined, value: number, label?: string): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    const clamped = Math.max(0, Math.min(1, value));
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            progress: { value: clamped, label, updatedAt: Date.now() },
            updatedAt: Date.now(),
          }
        : w,
    );
    this.emitChanged();
    return true;
  }

  clearProgress(workspaceId: string | undefined): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, progress: null, updatedAt: Date.now() } : w,
    );
    this.emitChanged();
    return true;
  }

  appendLog(
    workspaceId: string | undefined,
    message: string,
    level: LogEntry['level'] = 'info',
    source?: string,
  ): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    const entry: LogEntry = {
      id: createId('log'),
      level,
      source,
      message,
      timestamp: Date.now(),
    };
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id
        ? {
            ...w,
            logs: [...w.logs, entry].slice(-50),
            updatedAt: Date.now(),
          }
        : w,
    );
    this.emitChanged();
    return true;
  }

  clearLogs(workspaceId: string | undefined): boolean {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return false;
    this.workspaces = this.workspaces.map((w) =>
      w.id === ws.id ? { ...w, logs: [], updatedAt: Date.now() } : w,
    );
    this.emitChanged();
    return true;
  }
}

/** Surface fields the renderer may change through mux:update-surface (browser navigation state). */
const RENDERER_SURFACE_FIELDS = ['title', 'url', 'canGoBack', 'canGoForward', 'isLoading'] as const;

export function sanitizeRendererSurfacePatch(patch: unknown): Partial<Surface> {
  const out: Record<string, unknown> = {};
  if (!patch || typeof patch !== 'object') return out;
  const src = patch as Record<string, unknown>;
  for (const key of RENDERER_SURFACE_FIELDS) {
    const v = src[key];
    if (v === undefined) continue;
    if ((key === 'title' || key === 'url') && typeof v === 'string' && v.length <= 8192) out[key] = v;
    else if (key !== 'title' && key !== 'url' && typeof v === 'boolean') out[key] = v;
  }
  return out as Partial<Surface>;
}

function safeUrlTitle(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.host || rawUrl;
  } catch {
    return rawUrl;
  }
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The folder's real path in long form, lowercase (for comparing); the path itself when it's gone. */
function realFolder(p: string): string {
  let out = p;
  try {
    out = fs.realpathSync.native(p);
  } catch {
    // compared as given
  }
  return out.replace(/[\\/]+$/, '').toLowerCase();
}

/** An absolute path to an existing folder, in long form; throws with a message for the UI. */
function checkFolder(folder: string): string {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Pick a folder (a full path)');
  const resolved = path.resolve(folder);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`Folder not found: ${folder}`);
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${folder}`);
  try {
    // Long names (not C:\Users\JANEDO~1), as shells and Explorer show them.
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}
