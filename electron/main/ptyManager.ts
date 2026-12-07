import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import * as pty from '@lydell/node-pty';
import type { IPty } from '@lydell/node-pty';
import { OscStreamParser, type OscEvent } from './oscParser';
import { ScreenModel } from './screenModel';
import type { SavedScrollback } from './scrollbackStore';
import { ShellTracker, applyShellIntegration, type ShellPhase } from './shellIntegration';
import { resolveShellProfile } from './shellProfiles';
import { refreshPathFromRegistry } from './registryPath';
import { windowsPtyFor } from '../../src/shared/windowsPty';
import type { PtySpawnOptions, ShellProfile } from '../../src/shared/types';

interface ManagedPty {
  surfaceId: string;
  workspaceId: string;
  paneId: string;
  process: IPty;
  oscParser: OscStreamParser;
  screen: ScreenModel;
  shell: ShellTracker;
  cwd: string;
  lastActivityAt: number;
  exited: boolean;
  exitCode?: number;
  /** The size the PTY was last given. */
  ptySize: { cols: number; rows: number };
  /** ConPTY was resized and its repaint hasn't started yet (see resize()). */
  resizing?: { cols: number; rows: number; timer: NodeJS.Timeout };
  /** A size asked for while a resize was in progress: sent once that one's repaint starts. */
  queuedSize?: { cols: number; rows: number };
}

/** ConPTY's repaint after a resize starts by hiding the cursor. */
const REPAINT_START = '\x1b[?25l';
/** How long a resize waits for ConPTY's repaint before the screen model resizes anyway. */
const REPAINT_WAIT_MS = 250;

/** ConPTY on Windows: the screen model must follow its resize behaviour (windowsPtyFor). */
const WINDOWS_PTY = windowsPtyFor(process.platform, os.release());
/** Scrollback kept by main's screen model (the renderer keeps its own, per settings). */
const SCREEN_SCROLLBACK = 5000;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

export interface PaneTokenIssuer {
  issuePaneToken(surfaceId: string): string;
  revokePaneToken(surfaceId: string): void;
}

export interface PtyEnvOptions {
  socketPath: string;
  binDir: string;
  workspaceId: string;
  paneId: string;
  surfaceId: string;
  /** The pane's control-pipe token (UNIMUX_TOKEN). */
  token?: string;
  /** E3: a recipe's variables (UNIMUX_* are ignored). */
  extraEnv?: Record<string, string>;
}

/** Environment for a pane's shell: the parent env plus `bin/` on PATH and the UNIMUX_* ids. */
export function buildPtyEnv(
  parentEnv: Record<string, string | undefined>,
  opts: PtyEnvOptions,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parentEnv)) {
    if (typeof v === 'string') env[k] = v;
  }

  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const currentPath = env[pathKey] ?? '';
  if (opts.binDir && !currentPath.split(path.delimiter).includes(opts.binDir)) {
    env[pathKey] = currentPath ? `${opts.binDir}${path.delimiter}${currentPath}` : opts.binDir;
  }

  // E3: a recipe's variables, before Unimux's own (which they can't replace).
  for (const [k, v] of Object.entries(opts.extraEnv ?? {})) if (!/^UNIMUX_/i.test(k)) env[k] = v;

  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'unimux';
  env.TERM_PROGRAM_VERSION = '1.0.0';
  env.UNIMUX_SOCKET = opts.socketPath;
  env.UNIMUX_WORKSPACE_ID = opts.workspaceId;
  env.UNIMUX_PANE_ID = opts.paneId;
  env.UNIMUX_SURFACE_ID = opts.surfaceId;
  // Never pass on a token inherited from an outer Unimux.
  delete env.UNIMUX_TOKEN;
  // The host runs on the Electron binary in Node mode (C1); a pane's programs must not
  // (an Electron app started from a pane, e.g. VS Code's `code`, would run as plain Node).
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[k];
  if (opts.token) env.UNIMUX_TOKEN = opts.token;
  return env;
}

/** What main needs to start a terminal surface's shell (see surfaceLifecycle.ts). */
export interface TerminalSpawnEntry {
  surfaceId: string;
  workspaceId: string;
  paneId: string;
  cwd?: string;
  shellProfileId?: string;
  /** E3: a recipe's environment variables for this terminal. */
  env?: Record<string, string>;
}

/** Scrollback lines saved per terminal for C2 (the screen model keeps more). */
export const SAVED_SCROLLBACK_LINES = 2000;

/**
 * C2: what a restored terminal's screen starts with: the saved output, a dim separator, then
 * enough blank lines to move it all into scrollback, so the new shell starts on a clear screen.
 */
export function restoredScreen(saved: string, rows: number): string {
  return `${saved}\x1b[0m\r\n\x1b[2m--- Restored from the previous session ---\x1b[0m${'\r\n'.repeat(rows)}`;
}

export interface AttachResult {
  /** Serialized screen + scrollback to write into a fresh xterm. */
  replay: string;
  /** Live `pty:data` chunks with seq <= this are already in `replay`. */
  seq: number;
  exited: boolean;
  exitCode?: number;
  /** The screen size `replay` is laid out at: a renderer writes it at this size (see attachToPty). */
  cols?: number;
  rows?: number;
}

/**
 * Owns one PTY per terminal surface. Main starts them when surfaces are created
 * (wireSurfacesToPtys), keeps an accurate screen per terminal (ScreenModel) and tracks the
 * shell's command lifecycle from OSC 133 markers. Events:
 *   'data'  (surfaceId, data, seq)    'exit' (surfaceId, exitCode, signal)
 *   'osc'   (surfaceId, workspaceId, OscEvent)
 *   'shell' (surfaceId, ShellChange)
 */
export class PtyManager extends EventEmitter {
  private ptys = new Map<string, ManagedPty>();
  private socketPath = '';
  private binDir = '';
  private shellProfiles: ShellProfile[] = [];
  private defaultShellId = 'auto';
  private auth: PaneTokenIssuer | null = null;
  private shellIntegration = { enabled: false, scriptsDir: '' };
  /** C2: saved scrollback for surfaces whose first shell hasn't started yet. */
  private restored = new Map<string, SavedScrollback>();

  configure(opts: {
    socketPath: string;
    binDir: string;
    shellProfiles: ShellProfile[];
    defaultShellId: string;
    /** Issues each pane's UNIMUX_TOKEN; revoked when the surface is killed. */
    auth?: PaneTokenIssuer;
    /** Inject OSC 133 markers into supported shells (scripts in `scriptsDir`). */
    shellIntegration?: { enabled: boolean; scriptsDir: string };
  }): void {
    this.auth = opts.auth ?? null;
    this.socketPath = opts.socketPath;
    this.binDir = opts.binDir;
    this.shellProfiles = opts.shellProfiles;
    this.defaultShellId = opts.defaultShellId;
    this.shellIntegration = opts.shellIntegration ?? { enabled: false, scriptsDir: '' };
  }

  setDefaultShellId(defaultShellId: string): void {
    this.defaultShellId = defaultShellId;
  }

  /** Applies to shells started from now on. */
  setShellIntegrationEnabled(enabled: boolean): void {
    this.shellIntegration = { ...this.shellIntegration, enabled };
  }

  spawn(opts: PtySpawnOptions): { pid: number; cwd: string; shellName: string } {
    const existing = this.ptys.get(opts.surfaceId);
    if (existing && !existing.exited) {
      return {
        pid: existing.process.pid,
        cwd: existing.cwd,
        shellName: existing.process.process,
      };
    }
    existing?.screen.dispose();

    const profile = resolveShellProfile(
      this.shellProfiles,
      opts.shellProfileId,
      this.defaultShellId,
    );

    const requestedCwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
    // Windows: picks up PATH entries added since the host started, or missing from the PATH
    // it inherited (e.g. from an Explorer an installer restarted with a stub PATH).
    refreshPathFromRegistry();
    const baseEnv = buildPtyEnv(process.env, {
      socketPath: this.socketPath,
      binDir: this.binDir,
      workspaceId: opts.workspaceId,
      paneId: opts.paneId,
      surfaceId: opts.surfaceId,
      token: this.auth?.issuePaneToken(opts.surfaceId),
      extraEnv: opts.env,
    });
    const launch = applyShellIntegration(profile, { ...this.shellIntegration, env: baseEnv });

    // C2: a restored terminal starts at the width its scrollback was saved at (likely the pane's
    // width), so the screen isn't narrowed before the renderer fits it (no reflow on Windows 10).
    const saved = this.restored.get(opts.surfaceId);
    const cols = Math.max(10, saved?.cols || opts.cols || DEFAULT_COLS);
    const rows = Math.max(4, opts.rows || DEFAULT_ROWS);
    const proc = pty.spawn(launch.executable, launch.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: requestedCwd,
      env: launch.env,
    });

    const managed: ManagedPty = {
      surfaceId: opts.surfaceId,
      workspaceId: opts.workspaceId,
      paneId: opts.paneId,
      process: proc,
      oscParser: new OscStreamParser(),
      screen: new ScreenModel({ cols, rows, scrollback: SCREEN_SCROLLBACK, windowsPty: WINDOWS_PTY }),
      shell: new ShellTracker(),
      cwd: requestedCwd,
      lastActivityAt: Date.now(),
      exited: false,
      ptySize: { cols, rows },
    };

    this.ptys.set(opts.surfaceId, managed);
    if (saved !== undefined) {
      this.restored.delete(opts.surfaceId);
      managed.screen.writeRestored(restoredScreen(saved.text, rows), saved.cols);
    }

    proc.onData((data: string) => {
      if (this.ptys.get(opts.surfaceId) !== managed) return;
      managed.lastActivityAt = Date.now();
      const repaintAt = managed.resizing ? data.indexOf(REPAINT_START) : -1;
      if (repaintAt >= 0) {
        // Output before the repaint is still laid out for the old size.
        if (repaintAt > 0) managed.screen.write(data.slice(0, repaintAt));
        this.finishResize(managed);
        managed.screen.write(data.slice(repaintAt));
      } else {
        managed.screen.write(data);
      }

      for (const ev of managed.oscParser.push(data)) {
        this.handleOscEvent(managed, ev);
      }

      this.emit('data', opts.surfaceId, data, managed.screen.seq);
    });

    proc.onExit(({ exitCode, signal }) => {
      managed.exited = true;
      managed.exitCode = exitCode;
      if (this.ptys.get(opts.surfaceId) !== managed) return;
      // Part of the screen, so a renderer attaching later sees it too.
      const notice = `\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`;
      managed.screen.write(notice);
      this.emit('data', opts.surfaceId, notice, managed.screen.seq);
      this.emit('exit', opts.surfaceId, exitCode, signal);
    });

    return {
      pid: proc.pid,
      cwd: requestedCwd,
      shellName: profile.name,
    };
  }

  private handleOscEvent(managed: ManagedPty, ev: OscEvent): void {
    if (ev.type === 'cwd' && ev.cwd) {
      managed.cwd = ev.cwd;
    }
    const change = managed.shell.push(ev);
    if (change) this.emit('shell', managed.surfaceId, change);
    this.emit('osc', managed.surfaceId, managed.workspaceId, ev);
  }

  /**
   * Start a PTY for every listed terminal surface that has none, and kill PTYs whose
   * surface is gone. Exited PTYs are kept (their output stays visible).
   */
  reconcile(entries: TerminalSpawnEntry[]): void {
    const wanted = new Set<string>();
    for (const entry of entries) {
      wanted.add(entry.surfaceId);
      const managed = this.ptys.get(entry.surfaceId);
      if (managed) {
        managed.workspaceId = entry.workspaceId;
        managed.paneId = entry.paneId;
        continue;
      }
      try {
        this.spawn({ ...entry, cols: DEFAULT_COLS, rows: DEFAULT_ROWS });
      } catch (err) {
        this.emit('spawn-error', entry.surfaceId, err);
      }
    }
    for (const surfaceId of Array.from(this.ptys.keys())) {
      if (!wanted.has(surfaceId)) this.kill(surfaceId);
    }
  }

  has(surfaceId: string): boolean {
    return this.ptys.has(surfaceId);
  }

  write(surfaceId: string, data: string): boolean {
    const managed = this.ptys.get(surfaceId);
    if (!managed || managed.exited) return false;
    managed.process.write(data);
    return true;
  }

  resize(surfaceId: string, cols: number, rows: number): void {
    const managed = this.ptys.get(surfaceId);
    if (!managed || managed.exited) return;
    const safeCols = Math.max(10, Math.floor(cols));
    const safeRows = Math.max(4, Math.floor(rows));
    if (!WINDOWS_PTY) {
      try {
        managed.process.resize(safeCols, safeRows);
        managed.screen.resize(safeCols, safeRows);
      } catch {
        // Ignore resize race during process teardown
      }
      return;
    }
    // ConPTY: output it sent before applying a resize is laid out for the old size and may still
    // be on its way. Parsed at the new size, a newline there doesn't scroll, and ConPTY's repaint
    // (from its viewport top) then overwrites a line for good. So the screen model takes the new
    // size where the repaint starts, and the next resize waits for it.
    if (managed.resizing) {
      managed.queuedSize = { cols: safeCols, rows: safeRows };
      return;
    }
    if (managed.ptySize.cols === safeCols && managed.ptySize.rows === safeRows) return;
    this.startResize(managed, safeCols, safeRows);
  }

  private startResize(managed: ManagedPty, cols: number, rows: number): void {
    try {
      managed.process.resize(cols, rows);
    } catch {
      return; // the process is going away
    }
    managed.ptySize = { cols, rows };
    const timer = setTimeout(() => this.finishResize(managed), REPAINT_WAIT_MS);
    timer.unref?.();
    managed.resizing = { cols, rows, timer };
  }

  /** The repaint started (or is late): the screen takes the new size, then a queued size is sent. */
  private finishResize(managed: ManagedPty): void {
    const done = managed.resizing;
    if (!done) return;
    clearTimeout(done.timer);
    managed.resizing = undefined;
    managed.screen.resize(done.cols, done.rows);
    const next = managed.queuedSize;
    managed.queuedSize = undefined;
    if (next && !managed.exited && (next.cols !== done.cols || next.rows !== done.rows)) {
      this.startResize(managed, next.cols, next.rows);
    }
  }

  kill(surfaceId: string): void {
    this.auth?.revokePaneToken(surfaceId);
    const managed = this.ptys.get(surfaceId);
    if (!managed) return;
    this.ptys.delete(surfaceId);
    if (managed.resizing) clearTimeout(managed.resizing.timer);
    managed.resizing = undefined;
    managed.screen.dispose();
    if (!managed.exited) {
      try {
        managed.process.kill();
      } catch {
        // Ignore already-dead process
      }
    }
  }

  killAll(): void {
    for (const surfaceId of Array.from(this.ptys.keys())) {
      this.kill(surfaceId);
    }
  }

  getPid(surfaceId: string): number | null {
    const managed = this.ptys.get(surfaceId);
    if (!managed || managed.exited) return null;
    return managed.process.pid;
  }

  /** The current screen for a renderer that (re)mounts this terminal. */
  async attach(surfaceId: string): Promise<AttachResult> {
    const managed = this.ptys.get(surfaceId);
    if (!managed) return { replay: '', seq: 0, exited: true };
    const { replay, seq, cols, rows } = await managed.screen.snapshot();
    return { replay, seq, cols, rows, exited: managed.exited, exitCode: managed.exitCode };
  }

  /** C2: show this saved scrollback above the surface's next (first) shell. */
  setRestoredScrollback(surfaceId: string, saved: SavedScrollback): void {
    this.restored.set(surfaceId, saved);
  }

  /** C2: the terminal's screen and scrollback to save, with the width it's laid out at, or null without a PTY. */
  async savedText(surfaceId: string): Promise<SavedScrollback | null> {
    const managed = this.ptys.get(surfaceId);
    if (!managed) return null;
    const text = await managed.screen.savedText(SAVED_SCROLLBACK_LINES);
    return { text, cols: managed.screen.cols };
  }

  /** Plain text of the last `lines` lines, as the terminal shows them. */
  async readScreen(surfaceId: string, lines = 80): Promise<string> {
    const managed = this.ptys.get(surfaceId);
    if (!managed) return '';
    return managed.screen.readScreen(Math.max(1, Math.min(SCREEN_SCROLLBACK, lines)));
  }

  /** From shell integration: 'prompt', 'running', or 'unknown' (no markers seen). */
  getShellPhase(surfaceId: string): ShellPhase {
    return this.ptys.get(surfaceId)?.shell.phase ?? 'unknown';
  }

  isRunning(surfaceId: string): boolean {
    const managed = this.ptys.get(surfaceId);
    return Boolean(managed && !managed.exited);
  }

  getWorkspacePids(surfaceIds: string[]): number[] {
    return this.getSurfacePids(surfaceIds).map((s) => s.pid);
  }

  getSurfacePids(surfaceIds: string[]): Array<{ surfaceId: string; pid: number }> {
    const out: Array<{ surfaceId: string; pid: number }> = [];
    for (const surfaceId of surfaceIds) {
      const pid = this.getPid(surfaceId);
      if (pid) out.push({ surfaceId, pid });
    }
    return out;
  }
}
