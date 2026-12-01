import net from 'node:net';
import fs from 'node:fs';
import {
  collectPanes,
  collectSurfaceIds,
  createId,
  findPane,
  findPaneBySurfaceId,
} from '../../src/shared/splitTree';
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  ControlRequest,
  ControlResponse,
  FocusDirection,
  SplitOrientation,
  Workspace,
} from '../../src/shared/types';
import type { MuxStateManager } from './muxState';
import type { PtyManager } from './ptyManager';

export interface ResolvedTarget {
  workspace: Workspace;
  paneId: string;
  surfaceId: string;
  /** How the target was chosen; see ControlServer.resolveTarget. */
  via: 'surface' | 'pane' | 'workspace' | 'caller' | 'active';
}

const SPECIAL_KEYS: Record<string, string> = {
  enter: '\r',
  return: '\r',
  tab: '\t',
  'shift-tab': '\x1b[Z',
  escape: '\x1b',
  esc: '\x1b',
  backspace: '\x7f',
  delete: '\x1b[3~',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  'ctrl-c': '\x03',
  'ctrl-d': '\x04',
  'ctrl-z': '\x1a',
  'ctrl-l': '\x0c',
  space: ' ',
};

export interface ControlServerHooks {
  onKillSurfaces: (surfaceIds: string[]) => void;
  onNotifyDesktop: (title: string, body: string) => void;
  onFocusWindow: () => void;
  onBrowserBridge: (req: BrowserBridgeRequest) => Promise<BrowserBridgeResponse>;
}

export function getControlSocketPaths(): { socketPath: string; aliasSocketPath: string } {
  if (process.platform === 'win32') {
    return {
      socketPath: `\\\\.\\pipe\\unimux-${process.pid}`,
      aliasSocketPath: `\\\\.\\pipe\\unimux`,
    };
  }
  return {
    socketPath: `/tmp/unimux-${process.pid}.sock`,
    aliasSocketPath: `/tmp/unimux.sock`,
  };
}

export class ControlServer {
  private primaryServer: net.Server | null = null;
  private aliasServer: net.Server | null = null;
  readonly socketPath: string;
  private readonly aliasSocketPath: string;

  constructor(
    private readonly mux: MuxStateManager,
    private readonly pty: PtyManager,
    private readonly hooks: ControlServerHooks,
  ) {
    const paths = getControlSocketPaths();
    this.socketPath = paths.socketPath;
    this.aliasSocketPath = paths.aliasSocketPath;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.primaryServer = this.createNetServer();
      this.primaryServer.on('error', reject);
      this.primaryServer.listen(this.socketPath, () => {
        // Also try binding the default well-known pipe/socket for external CLI calls.
        if (process.platform !== 'win32' && fs.existsSync(this.aliasSocketPath)) {
          try {
            fs.unlinkSync(this.aliasSocketPath);
          } catch {
            // ignore
          }
        }
        const alias = this.createNetServer();
        alias.on('error', () => {
          // Another instance owns the default alias; primary pid-scoped socket still works.
        });
        alias.listen(this.aliasSocketPath, () => {
          this.aliasServer = alias;
        });
        resolve();
      });
    });
  }

  stop(): void {
    this.primaryServer?.close();
    this.aliasServer?.close();
    if (process.platform !== 'win32') {
      try {
        if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
      } catch {
        // ignore
      }
    }
  }

  private createNetServer(): net.Server {
    return net.createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx = buffer.indexOf('\n');
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) {
            void this.handleRawLine(line, socket);
          }
          idx = buffer.indexOf('\n');
        }
      });
    });
  }

  private async handleRawLine(line: string, socket: net.Socket): Promise<void> {
    let req: ControlRequest;
    try {
      req = JSON.parse(line) as ControlRequest;
    } catch {
      const resp: ControlResponse = { id: 'parse-error', ok: false, error: 'Invalid JSON request' };
      socket.write(`${JSON.stringify(resp)}\n`);
      return;
    }

    try {
      const data = await this.dispatch(req.command, req.args ?? {});
      const resp: ControlResponse = { id: req.id, ok: true, data };
      socket.write(`${JSON.stringify(resp)}\n`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const resp: ControlResponse = { id: req.id, ok: false, error: message };
      socket.write(`${JSON.stringify(resp)}\n`);
    }
  }

  async dispatch(command: string, args: Record<string, unknown>): Promise<unknown> {
    const str = (key: string): string | undefined =>
      typeof args[key] === 'string' ? (args[key] as string) : undefined;
    const num = (key: string): number | undefined =>
      typeof args[key] === 'number' && Number.isFinite(args[key]) ? (args[key] as number) : undefined;

    // Resolved lazily so commands that don't target anything (ping, tree, ...) never fail on it.
    let cachedTarget: ResolvedTarget | null = null;
    const target = (): ResolvedTarget => (cachedTarget ??= this.resolveTarget(args));
    const resolveTargetSurfaceId = (): string => target().surfaceId;

    switch (command) {
      case 'ping':
        return { pong: true, pid: process.pid, socketPath: this.socketPath };

      case 'identify': {
        const ws = this.mux.getWorkspace(str('workspace'));
        const activePane = ws ? findPane(ws.root, ws.focusedPaneId) : null;
        return {
          socketPath: this.socketPath,
          focused: {
            workspaceId: ws?.id ?? null,
            paneId: activePane?.id ?? null,
            surfaceId: activePane?.activeSurfaceId ?? null,
          },
          caller: {
            workspaceId: str('callerWorkspaceId') ?? null,
            paneId: str('callerPaneId') ?? null,
            surfaceId: str('callerSurfaceId') ?? null,
          },
        };
      }

      case 'tree': {
        const snap = this.mux.getSnapshot();
        return {
          activeWorkspaceId: snap.activeWorkspaceId,
          workspaces: snap.workspaces.map((ws, index) => ({
            index: index + 1,
            id: ws.id,
            title: ws.customTitle ?? ws.title,
            cwd: ws.cwd,
            focusedPaneId: ws.focusedPaneId,
            unreadCount: ws.unreadCount,
            metadata: snap.metadata[ws.id] ?? null,
            panes: collectPanes(ws.root).map((pane) => ({
              id: pane.id,
              focused: pane.id === ws.focusedPaneId,
              activeSurfaceId: pane.activeSurfaceId,
              surfaces: pane.surfaceIds.map((sid) => snap.surfaces[sid]).filter(Boolean),
            })),
          })),
        };
      }

      case 'list-workspaces': {
        const snap = this.mux.getSnapshot();
        return snap.workspaces.map((w, i) => ({
          index: i + 1,
          id: w.id,
          title: w.customTitle ?? w.title,
          cwd: w.cwd,
          active: w.id === snap.activeWorkspaceId,
          unreadCount: w.unreadCount,
          gitBranch: snap.metadata[w.id]?.git?.branch ?? null,
          ports: snap.metadata[w.id]?.ports ?? [],
        }));
      }

      case 'new-workspace': {
        const created = this.mux.createWorkspace({
          title: str('title'),
          cwd: str('cwd'),
          color: str('color'),
          shellProfileId: str('shell'),
          initialUrl: str('url'),
          activate: args.activate !== false,
        });
        return {
          workspaceId: created.workspace.id,
          paneId: created.paneId,
          surfaceId: created.surface.id,
        };
      }

      case 'select-workspace': {
        const target = str('workspace') ?? str('id');
        if (!target) throw new Error('Missing workspace id or name');
        const indexNum = Number(target);
        const ok =
          Number.isInteger(indexNum) && indexNum >= 1
            ? this.mux.selectWorkspaceByIndex(indexNum - 1)
            : this.mux.selectWorkspace(target);
        if (!ok) throw new Error(`Workspace not found: ${target}`);
        this.hooks.onFocusWindow();
        return { selected: this.mux.getActiveWorkspace().id };
      }

      case 'rename-workspace': {
        const title = str('title');
        if (!title) throw new Error('Missing title');
        const ws = target().workspace;
        this.mux.renameWorkspace(ws.id, title);
        return { workspaceId: ws.id, title };
      }

      case 'close-workspace': {
        const ws = target().workspace;
        const removed = this.mux.closeWorkspace(ws.id);
        this.hooks.onKillSurfaces(removed);
        return { closedWorkspaceId: ws.id, removedSurfaces: removed.length };
      }

      case 'list-panes': {
        const ws = target().workspace;
        return collectPanes(ws.root).map((p) => ({
          id: p.id,
          focused: p.id === ws.focusedPaneId,
          activeSurfaceId: p.activeSurfaceId,
          surfaceCount: p.surfaceIds.length,
        }));
      }

      case 'list-pane-surfaces': {
        const t = target();
        const pane = findPane(t.workspace.root, t.paneId);
        if (!pane) throw new Error('Pane not found');
        return pane.surfaceIds.map((id) => ({
          ...this.mux.getSurface(id),
          active: id === pane.activeSurfaceId,
        }));
      }

      case 'new-split': {
        const orientation = (str('direction') ?? 'right') as SplitOrientation;
        if (!['left', 'right', 'up', 'down'].includes(orientation)) {
          throw new Error(`Invalid split direction: ${orientation}`);
        }
        const surfaceType = str('type') === 'browser' || str('url') ? 'browser' : 'terminal';
        const t = target();
        const res = this.mux.splitWorkspacePane({
          workspaceId: t.workspace.id,
          paneId: t.paneId,
          orientation,
          surfaceType,
          url: str('url'),
          cwd: str('cwd'),
          shellProfileId: str('shell'),
        });
        if (!res) throw new Error('Failed to split pane');
        return {
          workspaceId: res.workspace.id,
          paneId: res.newPaneId,
          surfaceId: res.surface.id,
        };
      }

      case 'new-surface': {
        const surfaceType = str('type') === 'browser' || str('url') ? 'browser' : 'terminal';
        const t = target();
        const res = this.mux.createSurfaceInPane({
          workspaceId: t.workspace.id,
          paneId: t.paneId,
          surfaceType,
          url: str('url'),
          cwd: str('cwd'),
          shellProfileId: str('shell'),
          activate: args.activate !== false,
        });
        if (!res) throw new Error('Failed to create surface');
        return {
          workspaceId: res.workspace.id,
          paneId: res.paneId,
          surfaceId: res.surface.id,
        };
      }

      case 'focus-pane': {
        const dir = str('direction') as FocusDirection | undefined;
        if (dir && ['left', 'right', 'up', 'down'].includes(dir)) {
          const next = this.mux.focusDirection(dir, target().workspace.id);
          if (!next) throw new Error(`No adjacent pane in direction: ${dir}`);
          return { paneId: next };
        }
        const paneId = str('pane');
        if (!paneId) throw new Error('Specify --pane or --direction');
        const ok = this.mux.focusPane(target().workspace.id, paneId);
        if (!ok) throw new Error(`Pane not found: ${paneId}`);
        return { paneId };
      }

      case 'select-surface': {
        const sid = str('surface');
        if (!sid) throw new Error('Missing --surface');
        if (!this.mux.selectSurface(sid)) throw new Error(`Surface not found: ${sid}`);
        return { surfaceId: sid };
      }

      case 'close-surface': {
        const sid = resolveTargetSurfaceId();
        const res = this.mux.closeSurface(sid);
        if (!res.closed) throw new Error(`Surface not found: ${sid}`);
        this.hooks.onKillSurfaces([sid]);
        return { closedSurfaceId: sid };
      }

      case 'close-pane': {
        const t = target();
        const removed = this.mux.closePane(t.workspace.id, t.paneId);
        if (removed.length === 0) throw new Error(`Pane not found: ${t.paneId}`);
        this.hooks.onKillSurfaces(removed);
        return { closedPaneId: t.paneId, removedSurfaces: removed };
      }

      case 'toggle-zoom': {
        const t = target();
        this.mux.toggleZoomPane(t.workspace.id, t.paneId);
        const ws = this.mux.getWorkspace(t.workspace.id);
        return { zoomedPaneId: ws?.zoomedPaneId ?? null };
      }

      case 'send': {
        const sid = resolveTargetSurfaceId();
        const text = str('text') ?? '';
        const enter = Boolean(args.enter);
        const payload = enter ? `${text}\r` : text;
        const ok = this.pty.write(sid, payload);
        if (!ok) throw new Error(`Terminal surface not running: ${sid}`);
        return { surfaceId: sid, bytes: Buffer.byteLength(payload) };
      }

      case 'send-key': {
        const sid = resolveTargetSurfaceId();
        const key = (str('key') ?? '').toLowerCase();
        const seq = SPECIAL_KEYS[key];
        if (!seq) {
          throw new Error(
            `Unknown key "${key}". Supported: ${Object.keys(SPECIAL_KEYS).join(', ')}`,
          );
        }
        const ok = this.pty.write(sid, seq);
        if (!ok) throw new Error(`Terminal surface not running: ${sid}`);
        return { surfaceId: sid, key };
      }

      case 'read-screen': {
        const sid = resolveTargetSurfaceId();
        const lines = num('lines') ?? 80;
        const surface = this.mux.getSurface(sid);
        if (!surface) throw new Error(`Surface not found: ${sid}`);
        if (surface.type !== 'terminal') {
          throw new Error(`Surface ${sid} is a browser surface, not a terminal`);
        }
        return {
          surfaceId: sid,
          lines,
          content: this.pty.readScreen(sid, lines),
        };
      }

      case 'notify': {
        const title = str('title') ?? 'Unimux';
        const body = str('body') ?? '';
        const subtitle = str('subtitle');
        const level = (str('level') as 'info' | 'success' | 'warn' | 'error') ?? 'info';
        const t = target();
        const item = this.mux.addNotification({
          workspaceId: t.workspace.id,
          // A bare --workspace (or no target outside Unimux) is a workspace-level notification.
          surfaceId: t.via === 'workspace' || t.via === 'active' ? undefined : t.surfaceId,
          title,
          subtitle,
          body,
          level,
        });
        if (this.mux.getSettings().desktopNotifications) {
          this.hooks.onNotifyDesktop(title, body || subtitle || '');
        }
        return item;
      }

      case 'list-notifications': {
        const wsFilter = str('workspace');
        const unreadOnly = Boolean(args.unreadOnly);
        return this.mux.getSnapshot().notifications.filter((n) => {
          if (wsFilter && n.workspaceId !== wsFilter) return false;
          if (unreadOnly && n.read) return false;
          return true;
        });
      }

      case 'clear-notifications': {
        this.mux.clearAllNotifications(str('workspace'));
        return { cleared: true };
      }

      case 'set-status': {
        const key = str('key');
        const label = str('label') ?? '';
        if (!key) throw new Error('Missing status key');
        const ok = this.mux.setStatus(target().workspace.id, key, label, str('color'), str('icon'));
        if (!ok) throw new Error('Workspace not found');
        return { key, label };
      }

      case 'clear-status': {
        const key = str('key');
        if (!key) throw new Error('Missing status key');
        const ok = this.mux.clearStatus(target().workspace.id, key);
        if (!ok) throw new Error('Workspace not found');
        return { cleared: key };
      }

      case 'set-progress': {
        const value = num('value');
        if (value === undefined) throw new Error('Missing numeric progress value (0..1)');
        const ok = this.mux.setProgress(target().workspace.id, value, str('label'));
        if (!ok) throw new Error('Workspace not found');
        return { value, label: str('label') ?? null };
      }

      case 'clear-progress': {
        const ok = this.mux.clearProgress(target().workspace.id);
        if (!ok) throw new Error('Workspace not found');
        return { cleared: true };
      }

      case 'log': {
        const message = str('message') ?? '';
        const level = (str('level') as 'info' | 'warn' | 'error' | 'success') ?? 'info';
        const ok = this.mux.appendLog(target().workspace.id, message, level, str('source'));
        if (!ok) throw new Error('Workspace not found');
        return { logged: true };
      }

      case 'clear-log': {
        const ok = this.mux.clearLogs(target().workspace.id);
        if (!ok) throw new Error('Workspace not found');
        return { cleared: true };
      }

      case 'open-url': {
        const url = normalizeUrl(str('url') ?? 'https://example.com');
        const t = target();
        const ws = t.workspace;
        // Check if an existing browser pane exists in this workspace unless --new-split is set
        if (!args.newSplit) {
          const allIds = collectSurfaceIds(ws.root);
          const existingBrowser = allIds
            .map((id) => this.mux.getSurface(id))
            .find((s) => s?.type === 'browser');
          if (existingBrowser) {
            this.mux.selectSurface(existingBrowser.id);
            const resp = await this.hooks.onBrowserBridge({
              requestId: createId('br'),
              surfaceId: existingBrowser.id,
              action: 'navigate',
              payload: { url },
            });
            return { surfaceId: existingBrowser.id, url, reused: true, bridge: resp.data };
          }
        }
        const splitRes = this.mux.splitWorkspacePane({
          workspaceId: ws.id,
          paneId: t.paneId,
          orientation: (str('direction') as SplitOrientation) ?? 'right',
          surfaceType: 'browser',
          url,
        });
        if (!splitRes) throw new Error('Failed to open browser split');
        return {
          workspaceId: splitRes.workspace.id,
          paneId: splitRes.newPaneId,
          surfaceId: splitRes.surface.id,
          url,
        };
      }

      case 'browser': {
        const action = str('action') ?? 'open';
        if (action === 'open') {
          return this.dispatch('open-url', { ...args, newSplit: true });
        }
        const targetSurfaceId = str('surface') ?? this.findBrowserSurfaceId(target().workspace.id);
        if (!targetSurfaceId) {
          throw new Error('No browser surface found in workspace. Run "unimux browser open <url>" first.');
        }
        const surface = this.mux.getSurface(targetSurfaceId);
        if (!surface || surface.type !== 'browser') {
          throw new Error(`Surface ${targetSurfaceId} is not a browser surface`);
        }

        const resp = await this.hooks.onBrowserBridge({
          requestId: createId('br'),
          surfaceId: targetSurfaceId,
          action: action as BrowserBridgeRequest['action'],
          payload: {
            url: str('url') ? normalizeUrl(str('url')!) : undefined,
            code: str('code'),
          },
        });
        if (!resp.ok) {
          throw new Error(resp.error ?? `Browser action ${action} failed`);
        }
        return { surfaceId: targetSurfaceId, ...(typeof resp.data === 'object' ? resp.data : { result: resp.data }) };
      }

      default:
        throw new Error(`Unknown command: ${command}`);
    }
  }

  /**
   * Decide which workspace/pane/surface a command acts on, in priority order:
   *   1. --surface, 2. --pane, 3. --workspace (its focused pane),
   *   4. the calling pane (UNIMUX_SURFACE_ID sent by the CLI as callerSurfaceId),
   *   5. the active workspace's focused pane (CLI run outside Unimux).
   * A caller id that no longer exists is an error: falling back to the focused pane would
   * let a stray process type into whatever the user is looking at.
   */
  resolveTarget(args: Record<string, unknown>): ResolvedTarget {
    const str = (key: string): string | undefined =>
      typeof args[key] === 'string' && args[key] !== '' ? (args[key] as string) : undefined;

    const workspaceRef = str('workspace');
    const paneId = str('pane');
    const surfaceId = str('surface');

    const explicitWs = workspaceRef ? this.mux.getWorkspace(workspaceRef) : undefined;
    if (workspaceRef && !explicitWs) throw new Error(`Workspace not found: ${workspaceRef}`);

    if (surfaceId) {
      const ws = this.mux.getWorkspaceForSurface(surfaceId);
      const pane = ws ? findPaneBySurfaceId(ws.root, surfaceId) : null;
      if (!ws || !pane) throw new Error(`Surface not found: ${surfaceId}`);
      if (explicitWs && explicitWs.id !== ws.id) {
        throw new Error(`Surface ${surfaceId} is not in workspace ${workspaceRef}`);
      }
      return { workspace: ws, paneId: pane.id, surfaceId, via: 'surface' };
    }

    if (paneId) {
      const ws = explicitWs ?? this.mux.getWorkspaces().find((w) => findPane(w.root, paneId));
      const pane = ws ? findPane(ws.root, paneId) : null;
      if (!ws || !pane) throw new Error(`Pane not found: ${paneId}`);
      return { workspace: ws, paneId: pane.id, surfaceId: pane.activeSurfaceId, via: 'pane' };
    }

    if (explicitWs) return this.focusedTarget(explicitWs, 'workspace');

    const callerSurfaceId = str('callerSurfaceId');
    if (callerSurfaceId) {
      const ws = this.mux.getWorkspaceForSurface(callerSurfaceId);
      const pane = ws ? findPaneBySurfaceId(ws.root, callerSurfaceId) : null;
      if (!ws || !pane) {
        throw new Error(
          `The calling pane (${callerSurfaceId}) no longer exists. Pass --workspace, --pane or --surface.`,
        );
      }
      return { workspace: ws, paneId: pane.id, surfaceId: callerSurfaceId, via: 'caller' };
    }

    return this.focusedTarget(this.mux.getActiveWorkspace(), 'active');
  }

  private focusedTarget(ws: Workspace, via: 'workspace' | 'active'): ResolvedTarget {
    const pane = findPane(ws.root, ws.focusedPaneId) ?? collectPanes(ws.root)[0];
    return { workspace: ws, paneId: pane.id, surfaceId: pane.activeSurfaceId, via };
  }

  private findBrowserSurfaceId(workspaceId?: string): string | undefined {
    const ws = this.mux.getWorkspace(workspaceId);
    if (!ws) return undefined;
    const focused = findPane(ws.root, ws.focusedPaneId);
    if (focused) {
      const s = this.mux.getSurface(focused.activeSurfaceId);
      if (s?.type === 'browser') return s.id;
    }
    for (const sid of collectSurfaceIds(ws.root)) {
      const s = this.mux.getSurface(sid);
      if (s?.type === 'browser') return s.id;
    }
    // Check across all workspaces if still not found
    for (const w of this.mux.getWorkspaces()) {
      const pane = findPaneBySurfaceId(w.root, w.focusedPaneId);
      if (pane) continue;
      for (const sid of collectSurfaceIds(w.root)) {
        const s = this.mux.getSurface(sid);
        if (s?.type === 'browser') return s.id;
      }
    }
    return undefined;
  }
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'https://example.com';
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[^\s]+\.[^\s]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}
