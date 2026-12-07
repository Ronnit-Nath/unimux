import { EventEmitter } from 'node:events';
import { AutomationRunner } from '../main/automations';
import { automationEvents } from '../../src/shared/automations';
import type { PortEvent } from '../../src/shared/devServers';
import type { AgentStatus } from '../../src/shared/types';
import { ActivityLog } from '../../src/shared/activity';
import { wireActivity } from '../main/activityLog';
import { PortWatcher } from '../../src/shared/devServers';
import { handlePortEvents } from '../main/devServers';
import type { HostBuild } from '../main/hostBuild';
import type net from 'node:net';
import path from 'node:path';
import { agentDetectionNames, findAgentById } from '../../src/shared/agents';
import { explorerRoots, isInsideFolder } from '../../src/shared/fileTree';
import { FileTreeService } from '../main/fileTree';
import { FolderWatcher } from './folderWatcher';
import { collectSurfaceIds } from '../../src/shared/splitTree';
import type { AppSettings } from '../../src/shared/types';
import {
  AttentionMonitor,
  desktopToastOptions,
  handleTerminalBell,
  handleTerminalNotify,
  wireAgentStates,
  type TerminalAlertDeps,
} from '../main/attention';
import { ControlAuth } from '../main/controlAuth';
import { removeControlFile, writeControlFile } from '../main/controlFile';
import { ControlCommandError, PROTOCOL_VERSION } from '../main/controlProtocol';
import { ControlServer, createControlSocketPath, type ControlConnection } from '../main/controlServer';
import { MuxStateManager } from '../main/muxState';
import type { OscEvent } from '../main/oscParser';
import { PaneStateTracker } from '../main/paneStates';
import { PtyManager } from '../main/ptyManager';
import { validateIpcArgs } from '../main/security';
import { ScrollbackStore } from '../main/scrollbackStore';
import { SessionStore } from '../main/sessionStore';
import { detectShellProfiles } from '../main/shellProfiles';
import type { ShellChange } from '../main/shellIntegration';
import { wireSurfacesToPtys } from '../main/surfaceLifecycle';
import { ProcessSnapshotter, collectWorkspaceMetadata, gitTarget, shouldPollProcessTree, type ProcessEntry } from '../main/workspaceTracker';
import { createAppMethods } from './appMethods';
import { HOST_METHOD_NAMES } from './methodNames';
import { ClientHub } from './clientHub';
import { typeCommandAtPrompt, type WorktreeActionDeps } from './worktreeActions';
import { acquireHostLock, HostAlreadyRunningError } from './hostLock';
import { resourceDirs } from '../main/appPaths';

export interface HostCoreOptions {
  /** Where settings.json, session.json and control.json live (the app's user data folder). */
  userDataDir: string;
  /** The folder holding bin/ and shell-integration/. */
  projectRoot: string;
  socketPath?: string;
  /** Poll git / ports / processes every 4.5 s (off in tests). Default true. */
  pollMetadata?: boolean;
  log?: (message: string) => void;
  /** The compiled code this host loaded (hostBuild.ts), reported to clients on attach. */
  build?: HostBuild | null;
}

/** C2: how often terminals with new output have their scrollback saved. */
const SCROLLBACK_SAVE_MS = 30_000;
/** Delay between answering host.shutdown and closing the pipe, so the answer gets out. */
const SHUTDOWN_DELAY_MS = 100;

/**
 * C1: the background host. Owns every PTY, screen model, pane state, the session store and the
 * control pipe; the Electron app is a client that subscribes over the pipe (docs/PROTOCOL.md).
 * Runs in its own Node process (hostMain.ts), so agents survive the app quitting, crashing or
 * being updated. Nothing in here may import Electron.
 *
 * Events: 'stopped' after shutdown().
 */
export class HostCore extends EventEmitter {
  readonly mux: MuxStateManager;
  readonly pty = new PtyManager();
  readonly auth = new ControlAuth();
  readonly hub = new ClientHub();
  readonly paneStates: PaneStateTracker;
  readonly server: ControlServer;
  readonly startedAt = Date.now();
  /** E4: turns the metadata poll's ports into opened / restarted / closed events. */
  private readonly portWatcher = new PortWatcher();
  /** E9: each pane's state changes, notifications and exits (in memory). */
  readonly activity = new ActivityLog();
  /** E10: Settings -> Automations, run on agent and port events. */
  readonly automations = new AutomationRunner(
    () => this.mux.getSettings().automations ?? [],
    (m) => this.log(m),
  );
  private readonly controlFilePath: string;
  private readonly methods: ReturnType<typeof createAppMethods>;
  private readonly processSnapshotter = new ProcessSnapshotter();
  /** E13: the file explorer's folder reads and edits, inside open workspace folders only. */
  readonly fileTree = new FileTreeService({ roots: () => explorerRoots(this.mux.getWorkspaces()) });
  /** E13: live updates for the folders the explorer shows. */
  private readonly folderWatcher = new FolderWatcher((root, dirs, git) => {
    this.fileTree.invalidate(root);
    this.hub.broadcast('fs.changed', { root, dirs, git });
  });
  private readonly scrollback: ScrollbackStore;
  /** Terminals with output since their scrollback was last saved. */
  private dirtyScrollback = new Set<string>();
  private lock: net.Server | null = null;
  private timers: NodeJS.Timeout[] = [];
  private unwire: Array<() => void> = [];
  private state: 'new' | 'running' | 'stopping' | 'stopped' = 'new';

  constructor(private readonly opts: HostCoreOptions) {
    super();
    const store = new SessionStore(opts.userDataDir);
    const shellProfiles = detectShellProfiles();
    const socketPath = opts.socketPath ?? createControlSocketPath();
    this.controlFilePath = path.join(opts.userDataDir, 'control.json');
    this.scrollback = new ScrollbackStore(path.join(opts.userDataDir, 'scrollback'));
    this.mux = new MuxStateManager(store, shellProfiles, socketPath);
    // B1: per-pane agent states. Read-only: keeps a state label and a one-line message per pane.
    this.paneStates = new PaneStateTracker({
      readScreen: (sid) => this.pty.readScreen(sid, 40),
      agentNames: () => agentDetectionNames(this.mux.getSettings().agents),
    });
    this.server = new ControlServer(
      this.mux,
      this.pty,
      {
        onKillSurfaces: (ids) => ids.forEach((id) => this.pty.kill(id)),
        onNotifyDesktop: (title, body) => this.toast(title, body),
        onFocusWindow: () => this.hub.focusWindow(),
        onBrowserBridge: (req) => this.hub.browserBridge(req),
        onConfirmBrowserEval: (script, surfaceId) => this.hub.confirmBrowserEval(script, surfaceId),
        onPaneReport: (surfaceId, state, message) => this.paneStates.report(surfaceId, state, message),
        onHostCommand: (command, args, conn) => this.handleHostCommand(command, args, conn),
        onTypeAtPrompt: (surfaceId, command) => this.worktreeDeps().typeAtPrompt(surfaceId, command),
      },
      { auth: this.auth, socketPath },
    );
    const settings = this.mux.getSettings();
    // G1: in a packaged build both live in app.asar.unpacked (shells run and read them).
    const dirs = resourceDirs(opts.projectRoot);
    this.pty.configure({
      socketPath,
      binDir: dirs.binDir,
      shellProfiles,
      defaultShellId: settings.defaultShellId,
      auth: this.auth,
      shellIntegration: {
        enabled: settings.shellIntegration,
        scriptsDir: dirs.shellIntegrationDir,
      },
    });
    this.methods = createAppMethods(this);
  }

  get socketPath(): string {
    return this.server.socketPath;
  }

  get appToken(): string {
    return this.auth.appToken;
  }

  log(message: string): void {
    this.opts.log?.(message);
  }

  /** Takes the per-folder lock, opens the pipe, writes control.json and starts the shells. */
  async start(): Promise<void> {
    if (this.state !== 'new') throw new Error('HostCore.start() called twice');
    try {
      this.lock = await acquireHostLock(this.opts.userDataDir);
    } catch (err) {
      this.state = 'stopped';
      throw err instanceof HostAlreadyRunningError ? err : new Error(`Couldn't take the host lock: ${String(err)}`);
    }
    this.state = 'running';
    await this.server.start();
    // Lets the app and the CLI outside Unimux find the pipe; holds the app credential (user-only file).
    writeControlFile(this.controlFilePath, { socketPath: this.socketPath, token: this.appToken, pid: process.pid });

    this.wirePtyEvents();
    // C2: restored terminals show their saved scrollback above their new shell.
    if (this.mux.getSettings().restoreScrollback) {
      for (const sid of this.terminalIds()) {
        const saved = this.scrollback.load(sid);
        if (saved) this.pty.setRestoredScrollback(sid, saved);
      }
    } else {
      this.scrollback.clear();
    }
    // Shells start once the pipe is up. Subscribed before the state forwarder, so every
    // terminal surface has its PTY by the time a client hears about it.
    this.unwire.push(wireSurfacesToPtys(this.mux, this.pty));
    this.unwire.push(wireActivity(this.mux, this.activity));
    this.unwire.push(this.wireAutomations());
    // B1 states -> surfaces, and B3 alerts on transitions.
    const attention = new AttentionMonitor({
      mux: this.mux,
      window: () =>
        this.hub.hasClient
          ? { isFocused: () => this.hub.windowFocused(), flashFrame: (flag) => flag && this.hub.flash() }
          : null,
      toast: (title, body, surfaceId, silent) => this.toast(title, body, { surfaceId, silent }),
      beep: () => this.hub.beep(),
    });
    wireAgentStates(this.mux, this.paneStates, attention);
    const onChanged = (snapshot: ReturnType<MuxStateManager['getSnapshot']>) => {
      this.paneStates.retain(new Set(Object.keys(snapshot.surfaces)));
      this.hub.broadcast('state', snapshot);
    };
    this.mux.on('changed', onChanged);
    this.unwire.push(() => this.mux.off('changed', onChanged));
    this.timers.push(setInterval(() => attention.checkEscalations(), 15_000));
    this.timers.push(
      setInterval(() => {
        if (this.paneStates.hasLiveAgents()) void this.paneStates.tick();
      }, 500),
    );
    this.timers.push(setInterval(() => void this.saveScrollback(false), SCROLLBACK_SAVE_MS));
    if (this.opts.pollMetadata !== false) this.startMetadataPolling();
    this.log(`host started: pid ${process.pid}, ${Object.keys(this.mux.getSnapshot().surfaces).length} surfaces`);
  }

  /** Stops every PTY, saves the session, closes the pipe and removes control.json. Idempotent. */
  async shutdown(): Promise<void> {
    if (this.state === 'stopping' || this.state === 'stopped') return;
    const wasRunning = this.state === 'running';
    this.state = 'stopping';
    for (const t of this.timers.splice(0)) clearInterval(t);
    for (const fn of this.unwire.splice(0)) fn();
    this.processSnapshotter.dispose();
    this.folderWatcher.dispose();
    // Before anything is awaited: shells that exit from here on (ours below, or killed by the OS
    // during a reboot) must not change the state that's being saved, e.g. cancel a resume offer.
    this.pty.removeAllListeners();
    if (wasRunning) {
      await this.saveScrollback(true);
      this.mux.flushSave();
      this.server.stop();
      removeControlFile(this.controlFilePath, process.pid);
    }
    this.pty.killAll();
    await new Promise<void>((resolve) => (this.lock ? this.lock.close(() => resolve()) : resolve()));
    this.lock = null;
    this.state = 'stopped';
    this.log('host stopped');
    this.emit('stopped');
  }

  /** A Windows toast through the window (B3), unless do-not-disturb. Clicking it focuses `surfaceId`. */
  toast(title: string, body: string, opts: { surfaceId?: string; silent?: boolean } = {}): void {
    const options = desktopToastOptions(this.mux.getSettings(), title, body, opts.silent);
    if (!options) return;
    this.hub.toast(options.title, options.body, { surfaceId: opts.surfaceId, silent: options.silent });
  }

  applySettings(patch: Partial<AppSettings>): AppSettings {
    const wasSaving = this.mux.getSettings().restoreScrollback;
    const updated = this.mux.updateSettings(patch);
    if (!updated.restoreScrollback) this.scrollback.clear();
    // Turned back on: nothing was saved meanwhile, so the next save covers idle terminals too.
    else if (!wasSaving) for (const sid of this.terminalIds()) this.dirtyScrollback.add(sid);
    this.pty.setDefaultShellId(updated.defaultShellId);
    this.pty.setShellIntegrationEnabled(updated.shellIntegration);
    return updated;
  }

  private terminalIds(): string[] {
    return Object.values(this.mux.getSnapshot().surfaces)
      .filter((s) => s.type === 'terminal')
      .map((s) => s.id);
  }

  /** C2: saves the scrollback of terminals with new output (or of all of them), drops closed ones. */
  async saveScrollback(all: boolean): Promise<void> {
    // Checked after every await too: the setting can be turned off while this runs.
    const enabled = () => this.mux.getSettings().restoreScrollback;
    if (!enabled()) {
      this.scrollback.clear();
      return;
    }
    const ids = this.terminalIds();
    const dirty = this.dirtyScrollback;
    this.dirtyScrollback = new Set();
    for (const sid of ids) {
      if (!all && !dirty.has(sid)) continue;
      try {
        const saved = await this.pty.savedText(sid);
        if (!enabled()) break;
        if (saved?.text) this.scrollback.save(sid, saved);
      } catch (err) {
        this.log(`couldn't save scrollback of ${sid}: ${String(err)}`);
        // Tried again on the next tick, even if the terminal stays idle (e.g. a passing file lock).
        this.dirtyScrollback.add(sid);
      }
    }
    if (enabled()) this.scrollback.retain(new Set(ids));
    else this.scrollback.clear();
  }

  /** E13: watch the folders the explorer shows (open workspace folders only); [] stops. */
  watchFolders(roots: string[]): void {
    const open = explorerRoots(this.mux.getWorkspaces()).map((r) => path.resolve(r).toLowerCase());
    this.folderWatcher.watch(roots.filter((r) => path.isAbsolute(r) && open.includes(path.resolve(r).toLowerCase())));
  }

  /**
   * E13: the explorer's "Start agent here": a new terminal tab in the focused pane, in `cwd`,
   * with the agent typed at its first prompt.
   */
  startAgentHere(cwd: string, agentId: string): { surfaceId: string } {
    const def = findAgentById(this.mux.getSettings().agents, agentId);
    if (!def) throw new Error(`Unknown agent: ${agentId}`);
    if (!path.isAbsolute(cwd) || !explorerRoots(this.mux.getWorkspaces()).some((r) => isInsideFolder(r, cwd))) {
      throw new Error(`Not inside an open workspace folder: ${cwd}`);
    }
    const res = this.mux.createSurfaceInPane({ surfaceType: 'terminal', cwd });
    if (!res) throw new Error('No pane to start the agent in');
    this.worktreeDeps()
      .typeAtPrompt(res.surface.id, def.command)
      .catch((err) => this.log(`couldn't start ${def.command}: ${String(err)}`));
    return { surfaceId: res.surface.id };
  }

  /** E10: agent state changes and new dev server ports fire the matching automations. */
  private wireAutomations(): () => void {
    const onAgent = (surfaceId: string, next: AgentStatus | undefined, prev: AgentStatus | undefined) => {
      const events = automationEvents(prev, next);
      if (!events.length) return;
      const ws = this.mux.getWorkspaceForSurface(surfaceId);
      const s = this.mux.getSurface(surfaceId);
      for (const event of events) {
        void this.automations.fire({
          event,
          workspace: ws ? (ws.customTitle ?? ws.title) : '',
          workspaceId: ws?.id ?? '',
          surfaceId,
          paneTitle: s ? (s.customTitle ?? s.title) : undefined,
          agent: next?.agentName,
          state: next?.exit ? 'exited' : next?.state,
          message: next?.message,
        });
      }
    };
    const onPorts = (events: PortEvent[]) => {
      for (const e of events) {
        if (e.kind !== 'opened') continue;
        const ws = this.mux.getWorkspace(e.workspaceId);
        if (ws?.id !== e.workspaceId) continue;
        void this.automations.fire({ event: 'port', workspace: ws.customTitle ?? ws.title, workspaceId: ws.id, port: e.port });
      }
    };
    this.mux.on('agent', onAgent);
    this.on('ports', onPorts);
    return () => {
      this.mux.off('agent', onAgent);
      this.off('ports', onPorts);
    };
  }

  /** D1: what New Agent + Worktree and closing a worktree workspace need from the host. */
  worktreeDeps(): WorktreeActionDeps {
    return {
      mux: this.mux,
      killSurface: (sid) => this.pty.kill(sid),
      typeAtPrompt: (sid, command) =>
        typeCommandAtPrompt(
          {
            phase: () => {
              const s = this.mux.getSurface(sid);
              return s?.type === 'terminal' ? s.shell?.phase : undefined;
            },
            waitForPrompt: () => this.waitForPrompt(sid, 8000),
            write: (data) => this.pty.write(sid, data),
          },
          command,
        ),
      log: (message) => this.log(message),
    };
  }

  /** Resolves when `surfaceId`'s shell reports its prompt (shell integration), or after `ms`. */
  waitForPrompt(surfaceId: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.pty.off('shell', onShell);
        resolve();
      };
      const onShell = (sid: string, change: ShellChange) => {
        if (sid === surfaceId && change.phase === 'prompt') done();
      };
      const timer = setTimeout(done, ms);
      this.pty.on('shell', onShell);
    });
  }

  private async handleHostCommand(command: string, args: Record<string, unknown>, conn: ControlConnection): Promise<unknown> {
    switch (command) {
      case 'subscribe':
        this.hub.subscribe(conn);
        conn.send('state', this.mux.getSnapshot());
        return this.info();

      case 'app.call': {
        const method = args.method;
        // JSON turns an undefined argument into null; IPC schemas treat both as "not given".
        const params = Array.isArray(args.params) ? args.params.map((p) => (p === null ? undefined : p)) : (args.params ?? []);
        if (typeof method !== 'string' || !HOST_METHOD_NAMES.includes(method) || !this.methods[method]) {
          throw new ControlCommandError('bad_request', `Unknown app method: ${String(method)}`);
        }
        if (!Array.isArray(params) || !validateIpcArgs(method, params)) {
          throw new ControlCommandError('bad_request', `Invalid arguments for ${method}`);
        }
        return this.methods[method](conn, ...params);
      }

      case 'app.reply':
        return { accepted: this.hub.reply(conn, args.replyTo, args.value) };

      case 'host.info':
        return this.info();

      case 'host.shutdown':
        this.log('shutdown requested by a client');
        setTimeout(() => void this.shutdown(), SHUTDOWN_DELAY_MS);
        return { stopping: true };

      default:
        throw new ControlCommandError('failed', `Unknown command: ${command}`);
    }
  }

  private info() {
    return {
      protocol: PROTOCOL_VERSION,
      pid: process.pid,
      startedAt: this.startedAt,
      userDataDir: this.opts.userDataDir,
      build: this.opts.build ?? null,
    };
  }

  /** OSC notifications and BEL: drawer entry and toast first, then the pane-state source (B3). */
  private terminalAlertDeps(): TerminalAlertDeps {
    return {
      mux: this.mux,
      tracker: this.paneStates,
      windowFocused: () => this.hub.windowFocused(),
      toast: (title, body, surfaceId) => this.toast(title, body, { surfaceId }),
    };
  }

  private wirePtyEvents(): void {
    const { pty, mux, paneStates, hub } = this;
    pty.on('data', (surfaceId: string, data: string, seq: number) => {
      hub.broadcast('pty.data', { surfaceId, data, seq });
      this.dirtyScrollback.add(surfaceId);
      paneStates.output(surfaceId, data.length);
    });

    pty.on('shell', (surfaceId: string, change: ShellChange) => {
      paneStates.shell(surfaceId, change);
      const surface = mux.getSurface(surfaceId);
      if (!surface || surface.type !== 'terminal') return;
      const lastExitCode = change.exitCode ?? surface.shell?.lastExitCode;
      mux.updateSurface(surfaceId, {
        shell: {
          phase: change.phase,
          ...(lastExitCode === undefined ? {} : { lastExitCode }),
          changedAt: Date.now(),
        },
        // The command that set a title has ended: back to "<folder> · <shell>".
        ...(change.finished && surface.programTitle !== undefined ? { programTitle: undefined } : {}),
      });
    });

    pty.on('exit', (surfaceId: string, exitCode: number) => {
      mux.updateSurface(surfaceId, { lastExitCode: exitCode });
      paneStates.exit(surfaceId, exitCode);
      hub.broadcast('pty.exit', { surfaceId, exitCode });
    });

    pty.on('spawn-error', (surfaceId: string, err: unknown) => {
      this.log(`couldn't start a shell for ${surfaceId}: ${String(err)}`);
    });

    pty.on('osc', (surfaceId: string, workspaceId: string, ev: OscEvent) => {
      const surface = mux.getSurface(surfaceId);
      if (ev.type === 'title' && surface?.type === 'terminal') {
        mux.setTerminalProgramTitle(surfaceId, ev.title ?? '');
      } else if (ev.type === 'cwd' && ev.cwd) {
        mux.updateSurface(surfaceId, { cwd: ev.cwd });
      } else if (ev.type === 'progress') {
        if (ev.progress === null || ev.progress === undefined) mux.clearProgress(workspaceId);
        else mux.setProgress(workspaceId, ev.progress);
      } else if (ev.type === 'notify') {
        handleTerminalNotify(this.terminalAlertDeps(), surfaceId, workspaceId, ev);
      } else if (ev.type === 'bell') {
        handleTerminalBell(this.terminalAlertDeps(), surfaceId, workspaceId, surface?.title);
      }
    });
  }

  private startMetadataPolling(): void {
    let tick = 0;
    let processes: ProcessEntry[] = [];
    let running = false;
    const refresh = async () => {
      if (running || this.state !== 'running') return;
      running = true;
      try {
        const workspaces = this.mux.getWorkspaces().map((ws) => ({
          id: ws.id,
          // A worktree workspace reports its worktree and its commits ahead of the base branch.
          ...gitTarget(ws),
          surfaces: this.pty.getSurfacePids(collectSurfaceIds(ws.root)),
        }));
        // Shells idle at their prompt have nothing in front: refresh the process table rarely.
        const phases = workspaces.flatMap((w) => w.surfaces.map((s) => this.pty.getShellPhase(s.surfaceId)));
        if (shouldPollProcessTree(phases, tick++)) processes = await this.processSnapshotter.snapshot();
        const metadata = await collectWorkspaceMetadata(workspaces, processes, agentDetectionNames(this.mux.getSettings().agents));
        if (this.state !== 'running') return;
        this.mux.setMetadata(metadata);
        // E4: new and restarted dev servers.
        const portEvents = this.portWatcher.update(metadata, Date.now());
        if (portEvents.length) {
          handlePortEvents({ mux: this.mux, broadcast: (event, data) => this.hub.broadcast(event, data) }, portEvents);
          this.emit('ports', portEvents);
        }
        for (const ws of workspaces) {
          for (const s of ws.surfaces) this.paneStates.foreground(s.surfaceId, metadata[ws.id]?.agents?.[s.surfaceId]);
        }
      } catch {
        // Ignore polling errors
      } finally {
        running = false;
      }
    };
    void refresh();
    this.timers.push(setInterval(() => void refresh(), 4500));
  }
}
