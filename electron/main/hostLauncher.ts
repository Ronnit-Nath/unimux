import path from 'node:path';
import type { SpawnOptions } from 'node:child_process';
import type { ControlFileContents } from './controlFile';
import type { HostClient } from './hostClient';

/** How long the app waits for a host it started to come up. */
export const HOST_START_TIMEOUT_MS = 15_000;

export interface HostLaunchDeps {
  readControlFile(): ControlFileContents | null;
  isAlive(pid: number): boolean;
  connect(socketPath: string, token: string): Promise<HostClient>;
  /** Starts a detached host; resolves with its pid (0 when unknown). */
  spawnHost(): number | Promise<number>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface HostSpawnSpec {
  command: string;
  args: string[];
  options: SpawnOptions & { env: Record<string, string> };
  /** Windows: the command is a PowerShell launcher that prints the host's pid and exits. */
  printsPid: boolean;
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The detached host process: the Electron binary in Node mode running host/hostMain.js (C1).
 *
 * On Windows the host is started through PowerShell's Start-Process (ShellExecuteEx), not
 * spawned directly: Node's spawn always lets the child inherit every inheritable handle, so a
 * directly spawned host kept the app's sockets and pipes open for as long as it ran (the
 * DevTools port stayed bound after the app died, and quitting the app could hang).
 */
export function hostSpawnSpec(opts: {
  execPath: string;
  hostScript: string;
  userDataDir: string;
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  systemRoot?: string;
}): HostSpawnSpec {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.env)) {
    // A host started from inside a Unimux pane must not carry that pane's identity.
    if (typeof v === 'string' && !/^UNIMUX_(TOKEN|SOCKET|WORKSPACE_ID|PANE_ID|SURFACE_ID)$/.test(k)) env[k] = v;
  }
  env.ELECTRON_RUN_AS_NODE = '1';
  if ((opts.platform ?? process.platform) === 'win32') {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$p = Start-Process -FilePath ${psQuote(opts.execPath)} -ArgumentList @(${psQuote(`"${opts.hostScript}"`)}, '--user-data', ${psQuote(`"${opts.userDataDir}"`)}) -WorkingDirectory ${psQuote(opts.userDataDir)} -WindowStyle Hidden -PassThru`,
      '[Console]::Out.Write($p.Id)',
    ].join('\n');
    const systemRoot = opts.systemRoot ?? opts.env.SystemRoot ?? opts.env.SYSTEMROOT ?? 'C:\\Windows';
    return {
      command: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      options: { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], cwd: opts.userDataDir, env },
      printsPid: true,
    };
  }
  return {
    command: opts.execPath,
    args: [opts.hostScript, '--user-data', opts.userDataDir],
    // cwd: the data folder, so the host never holds the folder the app was started from.
    options: { detached: true, windowsHide: true, stdio: 'ignore', cwd: opts.userDataDir, env },
    printsPid: false,
  };
}

/**
 * The running host speaks a protocol version this app doesn't (it was started by another
 * version of Unimux): it can't be attached to, and a second host for the folder can't start.
 */
export class HostOutdatedError extends Error {
  constructor(
    readonly pid: number,
    message: string,
  ) {
    super(message);
  }
}

async function tryConnect(deps: HostLaunchDeps, file: ControlFileContents | null): Promise<HostClient | null> {
  if (!file || !file.pid || !deps.isAlive(file.pid)) return null;
  try {
    return await deps.connect(file.socketPath, file.token);
  } catch (err) {
    if ((err as { code?: unknown })?.code === 'unsupported_protocol') {
      throw new HostOutdatedError(file.pid, (err as Error).message);
    }
    return null;
  }
}

/**
 * Attach to the host named in control.json if it's alive, or start one and wait until it has
 * written its control file and answers. A second host for the same folder exits on its own
 * (host lock), so a race between two launches ends with both attached to the same host.
 */
export async function connectOrStartHost(
  deps: HostLaunchDeps,
  opts: { timeoutMs?: number } = {},
): Promise<{ client: HostClient; started: boolean }> {
  const before = deps.readControlFile();
  const existing = await tryConnect(deps, before);
  if (existing) return { client: existing, started: false };

  const pid = await deps.spawnHost();
  const deadline = deps.now() + (opts.timeoutMs ?? HOST_START_TIMEOUT_MS);
  while (deps.now() < deadline) {
    await deps.sleep(100);
    const file = deps.readControlFile();
    // Our host, or one another launch started first (never the stale file we found).
    if (file && file.pid !== before?.pid && (file.pid === pid || deps.isAlive(file.pid))) {
      const client = await tryConnect(deps, file);
      if (client) return { client, started: !pid || file.pid === pid };
    }
  }
  throw new Error("The Unimux background host didn't start. See host.log in the app's data folder.");
}
