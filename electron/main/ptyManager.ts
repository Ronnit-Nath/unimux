import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import * as pty from '@lydell/node-pty';
import type { IPty } from '@lydell/node-pty';
import { OscStreamParser, stripAnsi, type OscEvent } from './oscParser';
import { resolveShellProfile } from './shellProfiles';
import type { PtySpawnOptions, ShellProfile } from '../../src/shared/types';

interface ManagedPty {
  surfaceId: string;
  workspaceId: string;
  paneId: string;
  process: IPty;
  oscParser: OscStreamParser;
  cwd: string;
  screenLines: string[];
  partialLine: string;
  rawHistory: string;
  lastActivityAt: number;
  exited: boolean;
}

const MAX_SCREEN_LINES = 2500;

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
  if (opts.token) env.UNIMUX_TOKEN = opts.token;
  return env;
}
const MAX_RAW_HISTORY = 128 * 1024;

export class PtyManager extends EventEmitter {
  private ptys = new Map<string, ManagedPty>();
  private socketPath = '';
  private binDir = '';
  private shellProfiles: ShellProfile[] = [];
  private defaultShellId = 'auto';
  private auth: PaneTokenIssuer | null = null;

  configure(opts: {
    socketPath: string;
    binDir: string;
    shellProfiles: ShellProfile[];
    defaultShellId: string;
    /** Issues each pane's UNIMUX_TOKEN; revoked when the surface is killed. */
    auth?: PaneTokenIssuer;
  }): void {
    this.auth = opts.auth ?? null;
    this.socketPath = opts.socketPath;
    this.binDir = opts.binDir;
    this.shellProfiles = opts.shellProfiles;
    this.defaultShellId = opts.defaultShellId;
  }

  setDefaultShellId(defaultShellId: string): void {
    this.defaultShellId = defaultShellId;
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

    const profile = resolveShellProfile(
      this.shellProfiles,
      opts.shellProfileId,
      this.defaultShellId,
    );

    const requestedCwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
    const env = buildPtyEnv(process.env, {
      socketPath: this.socketPath,
      binDir: this.binDir,
      workspaceId: opts.workspaceId,
      paneId: opts.paneId,
      surfaceId: opts.surfaceId,
      token: this.auth?.issuePaneToken(opts.surfaceId),
    });

    const proc = pty.spawn(profile.executable, profile.args, {
      name: 'xterm-256color',
      cols: Math.max(10, opts.cols || 80),
      rows: Math.max(4, opts.rows || 24),
      cwd: requestedCwd,
      env,
    });

    const managed: ManagedPty = {
      surfaceId: opts.surfaceId,
      workspaceId: opts.workspaceId,
      paneId: opts.paneId,
      process: proc,
      oscParser: new OscStreamParser(),
      cwd: requestedCwd,
      screenLines: [],
      partialLine: '',
      rawHistory: '',
      lastActivityAt: Date.now(),
      exited: false,
    };

    this.ptys.set(opts.surfaceId, managed);

    proc.onData((data: string) => {
      managed.lastActivityAt = Date.now();
      this.appendToBuffers(managed, data);

      const events = managed.oscParser.push(data);
      for (const ev of events) {
        this.handleOscEvent(managed, ev);
      }

      this.emit('data', opts.surfaceId, data);
    });

    proc.onExit(({ exitCode, signal }) => {
      managed.exited = true;
      this.emit('exit', opts.surfaceId, exitCode, signal);
    });

    return {
      pid: proc.pid,
      cwd: requestedCwd,
      shellName: profile.name,
    };
  }

  private appendToBuffers(managed: ManagedPty, data: string): void {
    managed.rawHistory += data;
    if (managed.rawHistory.length > MAX_RAW_HISTORY) {
      managed.rawHistory = managed.rawHistory.slice(-MAX_RAW_HISTORY);
    }

    const plain = stripAnsi(data);
    if (!plain) return;

    const combined = managed.partialLine + plain;
    const parts = combined.split('\n');
    managed.partialLine = parts.pop() ?? '';
    if (parts.length > 0) {
      managed.screenLines.push(...parts);
      if (managed.screenLines.length > MAX_SCREEN_LINES) {
        managed.screenLines.splice(0, managed.screenLines.length - MAX_SCREEN_LINES);
      }
    }
  }

  private handleOscEvent(managed: ManagedPty, ev: OscEvent): void {
    if (ev.type === 'cwd' && ev.cwd) {
      managed.cwd = ev.cwd;
    }
    this.emit('osc', managed.surfaceId, managed.workspaceId, ev);
  }

  updateSurfaceLocation(surfaceId: string, workspaceId: string, paneId: string): void {
    const managed = this.ptys.get(surfaceId);
    if (managed) {
      managed.workspaceId = workspaceId;
      managed.paneId = paneId;
    }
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
    try {
      managed.process.resize(safeCols, safeRows);
    } catch {
      // Ignore resize race during process teardown
    }
  }

  kill(surfaceId: string): void {
    this.auth?.revokePaneToken(surfaceId);
    const managed = this.ptys.get(surfaceId);
    if (!managed) return;
    this.ptys.delete(surfaceId);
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

  getRawHistory(surfaceId: string): string {
    return this.ptys.get(surfaceId)?.rawHistory ?? '';
  }

  readScreen(surfaceId: string, lines = 80): string {
    const managed = this.ptys.get(surfaceId);
    if (!managed) return '';
    const allLines = managed.partialLine
      ? [...managed.screenLines, managed.partialLine]
      : managed.screenLines;
    const count = Math.max(1, Math.min(MAX_SCREEN_LINES, lines));
    return allLines.slice(-count).join('\n');
  }

  isRunning(surfaceId: string): boolean {
    const managed = this.ptys.get(surfaceId);
    return Boolean(managed && !managed.exited);
  }

  getWorkspacePids(surfaceIds: string[]): number[] {
    const pids: number[] = [];
    for (const id of surfaceIds) {
      const pid = this.getPid(id);
      if (pid) pids.push(pid);
    }
    return pids;
  }
}
