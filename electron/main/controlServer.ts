import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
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
  FocusDirection,
  SplitOrientation,
  Workspace,
} from '../../src/shared/types';
import { ControlAuth, type ControlRole } from './controlAuth';
import {
  ControlCommandError,
  DEFAULT_RATE_LIMIT,
  HELLO_TIMEOUT_MS,
  LineReader,
  MAX_CONNECTIONS,
  MAX_MESSAGE_BYTES,
  RateLimiter,
  SUPPORTED_PROTOCOLS,
  isHostCommand,
  type ControlErrorCode,
  type EventMessage,
  type HelloReply,
  type ResponseMessage,
} from './controlProtocol';
import { isAllowedBrowserUrl, normalizeUrl } from '../../src/shared/urlPolicy';
import type { MuxStateManager } from './muxState';
import type { PtyManager } from './ptyManager';

export interface ResolvedTarget {
  workspace: Workspace;
  paneId: string;
  surfaceId: string;
  /** How the target was chosen; see ControlServer.resolveTarget. */
  via: 'surface' | 'pane' | 'workspace' | 'caller' | 'active';
}

const SERVER_VERSION = '1.0.0';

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
  /**
   * Ask the user before `browser eval` runs a script (A3). Without this hook eval is refused.
   * 'session' allows eval without asking until the app quits.
   */
  onConfirmBrowserEval?: (script: string, surfaceId: string) => Promise<'deny' | 'once' | 'session'>;
  /**
   * B1: a terminal pane reported its state (`unimux status`, or `unimux notify` aimed at a pane).
   * 'done' means idle.
   */
  onPaneReport?: (surfaceId: string, state: PaneReportState, message: string | undefined) => void;
  /** E10: `unimux spawn` types its command into the new shell at its first prompt. */
  onTypeAtPrompt?: (surfaceId: string, command: string) => Promise<void>;
  /**
   * C1: `subscribe`, `app.*` and `host.*` from the app credential (panes get `forbidden`).
   * Served by the background host; without this hook they are unknown commands.
   */
  onHostCommand?: (command: string, args: Record<string, unknown>, conn: ControlConnection) => Promise<unknown> | unknown;
}

/** One authenticated client connection, as the host sees it (C1). */
export interface ControlConnection {
  readonly id: number;
  /** Push an event to this client. Ignored once the connection is closed. */
  send(event: string, data: unknown): void;
  readonly closed: boolean;
  /** Runs once when the connection closes (immediately if it already has). */
  onClose(fn: () => void): void;
}

export type PaneReportState = 'waiting' | 'running' | 'done' | 'error';
const PANE_REPORT_STATES: readonly PaneReportState[] = ['waiting', 'running', 'done', 'error'];

export interface ControlServerOptions {
  auth?: ControlAuth;
  /** Defaults to a fresh createControlSocketPath(). */
  socketPath?: string;
  rateLimit?: { capacity: number; refillPerSecond: number };
}

/** Who sent a command. dispatch() called in-process (tests, the app itself) acts as the app. */
export type CallerContext = ControlRole;
const APP_CALLER: CallerContext = { role: 'app' };

/**
 * Commands a pane may run without the user's grant, and only about itself: report its
 * state, read its own screen and type into itself (anything running there could do that
 * anyway). Everything else (typing into or reading other panes, layout changes, browser
 * control, global listings) needs the grant.
 */
const SELF_COMMANDS = new Set([
  'ping',
  'identify',
  'notify',
  'status',
  'set-status',
  'clear-status',
  'set-progress',
  'clear-progress',
  'log',
  'clear-log',
  'read-screen',
  'send',
  'send-key',
  // E10: waiting on your own pane's state (any other pane needs the grant).
  'wait',
]);
type WaitState = 'waiting' | 'done' | 'error' | 'running' | 'idle';
const WAIT_STATES: readonly WaitState[] = ['waiting', 'done', 'error', 'running', 'idle'];
const UNTARGETED_SELF_COMMANDS = new Set(['ping', 'identify']);

export function userHash(): string {
  let name = 'user';
  try {
    name = os.userInfo().username;
  } catch {
    // no passwd entry; keep the fallback
  }
  const domain = process.env.USERDOMAIN ?? '';
  return crypto.createHash('sha256').update(`${domain}\\${name}`).digest('hex').slice(0, 12);
}

/**
 * A fresh, unguessable control endpoint for this run:
 *   Windows: \\.\pipe\unimux-<user-hash>-<random>
 *   Unix:    <tmp>/unimux-<uid>/<random>.sock, in a 0700 directory (the socket is 0600).
 * There is deliberately no fixed, well-known name.
 */
export function createControlSocketPath(): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\unimux-${userHash()}-${crypto.randomBytes(16).toString('hex')}`;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const dir = path.join(os.tmpdir(), `unimux-${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || (typeof process.getuid === 'function' && st.uid !== uid)) {
    throw new Error(`Refusing to use socket directory ${dir}: not a directory owned by this user`);
  }
  fs.chmodSync(dir, 0o700);
  return path.join(dir, `${crypto.randomBytes(12).toString('hex')}.sock`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function forbidden(command: string): ControlCommandError {
  return new ControlCommandError(
    'forbidden',
    `This pane doesn't have permission to run "${command}" here. A pane can only report ` +
      'about, read and type into itself unless you choose "Allow Control of Other Panes" in its menu.',
  );
}

interface Session {
  token: string;
  role: ControlRole;
  conn: ControlConnection;
}

type HelloFail = (code: ControlErrorCode, message: string, extra?: { supported?: number[] }) => void;

export class ControlServer {
  private server: net.Server | null = null;
  private connections = new Set<net.Socket>();
  private readonly auth: ControlAuth;
  private readonly limiter: RateLimiter;
  private browserEvalAllowedForSession = false;
  private nextConnectionId = 1;
  readonly socketPath: string;

  constructor(
    private readonly mux: MuxStateManager,
    private readonly pty: PtyManager,
    private readonly hooks: ControlServerHooks,
    options: ControlServerOptions = {},
  ) {
    this.auth = options.auth ?? new ControlAuth();
    this.socketPath = options.socketPath ?? createControlSocketPath();
    const rl = options.rateLimit ?? DEFAULT_RATE_LIMIT;
    this.limiter = new RateLimiter(rl.capacity, rl.refillPerSecond);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.handleConnection(socket));
      server.once('error', reject);
      server.listen(this.socketPath, () => {
        server.off('error', reject);
        server.on('error', () => {});
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.socketPath, 0o600);
          } catch {
            // the 0700 directory still protects it
          }
        }
        this.server = server;
        resolve();
      });
    });
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    for (const socket of this.connections) socket.destroy();
    this.connections.clear();
    if (process.platform !== 'win32') {
      try {
        if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
      } catch {
        // ignore
      }
    }
  }

  private handleConnection(socket: net.Socket): void {
    socket.on('error', () => {});
    const send = (msg: HelloReply | ResponseMessage | EventMessage) => {
      if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(msg)}\n`);
    };
    const closeListeners: Array<() => void> = [];
    let connClosed = false;
    const conn: ControlConnection = {
      id: this.nextConnectionId++,
      send: (event, data) => {
        if (!connClosed) send({ type: 'event', event, data });
      },
      get closed() {
        return connClosed;
      },
      onClose: (fn) => {
        if (connClosed) fn();
        else closeListeners.push(fn);
      },
    };
    let closing = false;
    const hangUp = () => {
      closing = true;
      socket.end();
    };
    const helloError: HelloFail = (code, message, extra = {}) => {
      send({ type: 'hello', ok: false, error: { code, message }, ...extra });
      hangUp();
    };

    if (this.connections.size >= MAX_CONNECTIONS) {
      helloError('rate_limited', 'Too many open connections');
      return;
    }
    this.connections.add(socket);

    const reader = new LineReader(MAX_MESSAGE_BYTES);
    let session: Session | null = null;
    const helloTimer = setTimeout(() => {
      if (!session) socket.destroy();
    }, HELLO_TIMEOUT_MS);
    socket.on('close', () => {
      clearTimeout(helloTimer);
      this.connections.delete(socket);
      connClosed = true;
      for (const fn of closeListeners.splice(0)) {
        try {
          fn();
        } catch {
          // a listener's failure must not affect the others
        }
      }
    });

    socket.on('data', (chunk: Buffer) => {
      if (closing) return;
      const lines = reader.push(chunk);
      if (lines === null) {
        const error = { code: 'too_large' as const, message: `Message exceeds ${MAX_MESSAGE_BYTES} bytes` };
        if (session) send({ type: 'response', id: null, ok: false, error });
        else send({ type: 'hello', ok: false, error });
        hangUp();
        return;
      }
      for (const line of lines) {
        if (closing) return;
        if (!line.trim()) continue;
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          if (!session) {
            helloError('bad_request', 'Invalid JSON');
            return;
          }
          send({ type: 'response', id: null, ok: false, error: { code: 'bad_request', message: 'Invalid JSON' } });
          continue;
        }

        if (!session) {
          session = this.handleHello(msg, send, helloError, conn);
          if (!session) return;
          clearTimeout(helloTimer);
          continue;
        }
        void this.handleRequest(msg, session, send, hangUp);
      }
    });
  }

  private handleHello(
    msg: unknown,
    send: (m: HelloReply) => void,
    fail: HelloFail,
    conn: ControlConnection,
  ): Session | null {
    if (!isRecord(msg) || msg.type !== 'hello') {
      fail('unauthorized', 'The first message must be a hello with a token (see docs/PROTOCOL.md)');
      return null;
    }
    if (typeof msg.protocol !== 'number' || !SUPPORTED_PROTOCOLS.includes(msg.protocol)) {
      fail('unsupported_protocol', `Unsupported protocol version: ${String(msg.protocol)}`, {
        supported: SUPPORTED_PROTOCOLS,
      });
      return null;
    }
    const role = this.auth.authenticate(msg.token);
    if (!role) {
      fail('unauthorized', 'Missing or invalid token');
      return null;
    }
    send({
      type: 'hello',
      ok: true,
      protocol: msg.protocol,
      server: 'unimux',
      serverVersion: SERVER_VERSION,
      role: role.role,
      ...(role.role === 'pane'
        ? { surfaceId: role.surfaceId, granted: this.isGranted(role.surfaceId) }
        : {}),
    });
    return { token: msg.token as string, role, conn };
  }

  private async handleRequest(
    msg: unknown,
    session: Session,
    send: (m: ResponseMessage) => void,
    hangUp: () => void,
  ): Promise<void> {
    const rawId = isRecord(msg) ? msg.id : undefined;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : null;
    const fail = (code: ControlErrorCode, message: string) =>
      send({ type: 'response', id, ok: false, error: { code, message } });

    if (
      !isRecord(msg) ||
      msg.type !== 'request' ||
      id === null ||
      typeof msg.command !== 'string' ||
      (msg.args !== undefined && !isRecord(msg.args))
    ) {
      fail('bad_request', 'Expected {"type":"request","id":...,"command":...,"args":{...}}');
      return;
    }

    // A pane token dies with its pane; re-check on every request.
    const role = this.auth.authenticate(session.token);
    if (!role) {
      fail('unauthorized', 'Token is no longer valid');
      hangUp();
      return;
    }
    const args = (msg.args as Record<string, unknown>) ?? {};
    if (isHostCommand(msg.command)) {
      // Only the app credential talks to the host itself. Its UI client sends a request per
      // keystroke and resize, so these aren't rate limited.
      if (role.role !== 'app') {
        fail('forbidden', `"${msg.command}" needs the app credential`);
        return;
      }
      if (!this.hooks.onHostCommand) {
        fail('failed', `Unknown command: ${msg.command}`);
        return;
      }
      try {
        const data = await this.hooks.onHostCommand(msg.command, args, session.conn);
        send({ type: 'response', id, ok: true, data: data ?? null });
      } catch (err) {
        const code = err instanceof ControlCommandError ? err.code : 'failed';
        fail(code, err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!this.limiter.take(role.role === 'app' ? 'app' : `pane:${role.surfaceId}`)) {
      fail('rate_limited', 'Too many requests; slow down');
      return;
    }

    try {
      const data = await this.dispatch(msg.command, args, role, session.conn);
      send({ type: 'response', id, ok: true, data: data ?? null });
    } catch (err) {
      const code = err instanceof ControlCommandError ? err.code : 'failed';
      fail(code, err instanceof Error ? err.message : String(err));
    }
  }

  private waitForState(surfaceId: string, want: WaitState, timeoutMs: number, conn?: Pick<ControlConnection, 'onClose'>): Promise<unknown> {
    const check = (): { done: true; value: unknown } | { done: false; gone?: boolean } => {
      const s = this.mux.getSurface(surfaceId);
      if (!s || s.type !== 'terminal') return { done: false, gone: true };
      const a = s.agent;
      const hit = want === 'done' ? Boolean(a && (a.exit || a.state === 'idle')) : Boolean(a && !a.exit && a.state === want);
      return hit ? { done: true, value: { surfaceId, state: want, agent: a?.agentName ?? null, message: a?.message ?? null } } : { done: false };
    };
    const first = check();
    if (first.done) return Promise.resolve(first.value);
    if (first.gone) return Promise.reject(new Error(`Surface ${surfaceId} is not a terminal`));
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (fn: () => void) => {
        this.mux.off('changed', onChanged);
        if (timer) clearTimeout(timer);
        fn();
      };
      const onChanged = () => {
        const r = check();
        if (r.done) finish(() => resolve(r.value));
        else if (r.gone) finish(() => reject(new Error(`The pane closed before it was ${want}`)));
      };
      this.mux.on('changed', onChanged);
      if (timeoutMs) timer = setTimeout(() => finish(() => reject(new ControlCommandError('failed', `Timed out waiting for ${want}`))), timeoutMs);
      conn?.onClose(() => finish(() => reject(new Error('The caller went away'))));
    });
  }

  private isGranted(surfaceId: string): boolean {
    const s = this.mux.getSurface(surfaceId);
    return Boolean(s && s.type === 'terminal' && s.controlGranted);
  }

  /**
   * Pane callers: identity comes from the token, never from args. Without the user's grant
   * only SELF_COMMANDS are allowed, and only when they resolve to the caller itself.
   */
  private authorize(
    command: string,
    args: Record<string, unknown>,
    caller: CallerContext,
  ): Record<string, unknown> {
    if (caller.role === 'app') return args;
    const ws = this.mux.getWorkspaceForSurface(caller.surfaceId);
    const pane = ws ? findPaneBySurfaceId(ws.root, caller.surfaceId) : null;
    const scoped = {
      ...args,
      callerSurfaceId: caller.surfaceId,
      callerWorkspaceId: ws?.id,
      callerPaneId: pane?.id,
    };
    if (this.isGranted(caller.surfaceId)) return scoped;
    if (!SELF_COMMANDS.has(command)) throw forbidden(command);
    if (!UNTARGETED_SELF_COMMANDS.has(command) && this.resolveTarget(scoped).surfaceId !== caller.surfaceId) {
      throw forbidden(command);
    }
    return scoped;
  }

  async dispatch(
    command: string,
    rawArgs: Record<string, unknown>,
    caller: CallerContext = APP_CALLER,
    /** The connection asking, when there is one: `wait` stops listening when it closes. */
    conn?: Pick<ControlConnection, 'onClose'>,
  ): Promise<unknown> {
    const args = this.authorize(command, rawArgs, caller);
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
        // What the user is looking at is information about other panes.
        const granted = caller.role === 'pane' ? this.isGranted(caller.surfaceId) : undefined;
        const mayRevealFocus = caller.role === 'app' || granted;
        return {
          socketPath: this.socketPath,
          role: caller.role,
          granted,
          focused: !mayRevealFocus ? null : {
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

      // E10: a summary of every workspace, pane and surface with its state.
      case 'list': {
        const snap = this.mux.getSnapshot();
        return snap.workspaces.map((ws, index) => ({
          index: index + 1,
          workspaceId: ws.id,
          title: ws.customTitle ?? ws.title,
          folder: ws.folder ?? ws.cwd,
          active: ws.id === snap.activeWorkspaceId,
          branch: snap.metadata[ws.id]?.git?.branch ?? null,
          ports: snap.metadata[ws.id]?.ports ?? [],
          panes: collectPanes(ws.root).map((pane) => ({
            paneId: pane.id,
            focused: pane.id === ws.focusedPaneId,
            surfaces: pane.surfaceIds
              .map((sid) => snap.surfaces[sid])
              .filter(Boolean)
              .map((s) =>
                s.type === 'browser'
                  ? { surfaceId: s.id, type: 'browser', title: s.customTitle ?? s.title, active: s.id === pane.activeSurfaceId, url: s.url }
                  : {
                      surfaceId: s.id,
                      type: 'terminal',
                      title: s.customTitle ?? s.title,
                      active: s.id === pane.activeSurfaceId,
                      cwd: s.cwd,
                      state: s.agent ? (s.agent.exit ? 'exited' : s.agent.state) : null,
                      agent: s.agent?.agentName ?? null,
                      message: s.agent?.message ?? null,
                    },
              ),
          })),
        }));
      }

      // E10: a new pane in a workspace (split right of its focused pane) running a command.
      case 'spawn': {
        const command = str('command')?.trim();
        if (!command) throw new Error('spawn needs a command: unimux spawn [--workspace <name>] -- <command>');
        if (!this.hooks.onTypeAtPrompt) throw new Error('spawn is not available here');
        const t = target();
        const res = this.mux.splitWorkspacePane({ workspaceId: t.workspace.id, paneId: t.paneId, orientation: 'right', cwd: str('cwd'), shellProfileId: str('shell') });
        if (!res) throw new Error('Failed to split pane');
        const title = str('title');
        if (title) this.mux.renameSurface(res.surface.id, title);
        this.hooks.onTypeAtPrompt(res.surface.id, command).catch(() => {});
        return { workspaceId: res.workspace.id, paneId: res.newPaneId, surfaceId: res.surface.id };
      }

      // E10: blocks until the pane's agent is in that state ("done" = idle or exited).
      case 'wait': {
        const want = str('state');
        if (!want || !WAIT_STATES.includes(want as WaitState)) throw new Error(`wait needs --state ${WAIT_STATES.join('|')}`);
        const timeout = num('timeout');
        return this.waitForState(target().surfaceId, want as WaitState, timeout && timeout > 0 ? timeout * 1000 : 0, conn);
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
          initialUrl: str('url') ? browserUrl(str('url')!) : undefined,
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
          url: str('url') ? browserUrl(str('url')!) : undefined,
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
          url: str('url') ? browserUrl(str('url')!) : undefined,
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
          content: await this.pty.readScreen(sid, lines),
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
        // From (or aimed at) a terminal pane: that pane wants attention (B1 source 1).
        if (t.via !== 'workspace' && t.via !== 'active' && this.mux.getSurface(t.surfaceId)?.type === 'terminal') {
          this.hooks.onPaneReport?.(t.surfaceId, level === 'error' ? 'error' : 'waiting', body || subtitle || title);
        }
        return item;
      }

      case 'status': {
        const state = str('state') as PaneReportState | undefined;
        if (!state || !PANE_REPORT_STATES.includes(state)) {
          throw new ControlCommandError('bad_request', 'Usage: unimux status waiting|running|done|error ["message"]');
        }
        const sid = resolveTargetSurfaceId();
        if (this.mux.getSurface(sid)?.type !== 'terminal') throw new Error(`Surface ${sid} is not a terminal`);
        this.hooks.onPaneReport?.(sid, state, str('message'));
        return { surfaceId: sid, state };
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
        const url = browserUrl(str('url') ?? 'https://example.com');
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
          return this.dispatch('open-url', { ...rawArgs, newSplit: true }, caller);
        }
        const targetSurfaceId = str('surface') ?? this.findBrowserSurfaceId(target().workspace.id);
        if (!targetSurfaceId) {
          throw new Error('No browser surface found in workspace. Run "unimux browser open <url>" first.');
        }
        const surface = this.mux.getSurface(targetSurfaceId);
        if (!surface || surface.type !== 'browser') {
          throw new Error(`Surface ${targetSurfaceId} is not a browser surface`);
        }
        if (action === 'eval') await this.confirmBrowserEval(str('code') ?? '', targetSurfaceId);

        const resp = await this.hooks.onBrowserBridge({
          requestId: createId('br'),
          surfaceId: targetSurfaceId,
          action: action as BrowserBridgeRequest['action'],
          payload: {
            url: str('url') ? browserUrl(str('url')!) : undefined,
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

  private async confirmBrowserEval(script: string, surfaceId: string): Promise<void> {
    if (this.browserEvalAllowedForSession) return;
    if (!this.hooks.onConfirmBrowserEval) {
      throw new ControlCommandError('forbidden', 'browser eval is turned off');
    }
    const answer = await this.hooks.onConfirmBrowserEval(script, surfaceId);
    if (answer === 'deny') {
      throw new ControlCommandError('forbidden', 'The user declined to run the script (browser eval)');
    }
    if (answer === 'session') this.browserEvalAllowedForSession = true;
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

/** Normalizes a URL for a browser pane and refuses anything that isn't a web page. */
function browserUrl(raw: string): string {
  const url = normalizeUrl(raw);
  if (!isAllowedBrowserUrl(url)) throw new Error(`URL not allowed in a browser pane: ${url}`);
  return url;
}
