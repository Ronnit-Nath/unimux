import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { connectOrStartHost, hostSpawnSpec, type HostLaunchDeps } from '../electron/main/hostLauncher';
import { HostSupervisor } from '../electron/main/hostSupervisor';
import { buildPtyEnv } from '../electron/main/ptyManager';
import { HOST_METHOD_NAMES } from '../electron/host/appMethods';
import { ELECTRON_LOCAL_CHANNELS } from '../electron/main/hostBridge';
import { IPC_SCHEMAS } from '../electron/main/security';
import { quitPromptModel, trayStatus } from '../src/shared/background';
import type { MuxStateSnapshot, TerminalSurface } from '../src/shared/types';

function term(id: string, extra: Partial<TerminalSurface> = {}): TerminalSurface {
  return { id, type: 'terminal', title: id, cwd: 'C:\\', createdAt: 0, ...extra };
}

function snapshotOf(surfaces: TerminalSurface[]): Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'> {
  return {
    workspaces: [
      {
        id: 'ws',
        title: 'ws',
        color: '#fff',
        root: { kind: 'pane', id: 'p', surfaceIds: surfaces.map((s) => s.id), activeSurfaceId: surfaces[0]?.id ?? '' },
        focusedPaneId: 'p',
        zoomedPaneId: null,
        cwd: 'C:\\',
        statuses: {},
        progress: null,
        logs: [],
        unreadCount: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    surfaces: Object.fromEntries(surfaces.map((s) => [s.id, s])),
  };
}

const agent = (state: 'waiting' | 'running' | 'error' | 'idle', extra = {}) => ({ state, source: 'process' as const, since: 1, ...extra });

describe('C1 tray and quit prompt', () => {
  it('tray shows running and waiting counts', () => {
    const snap = snapshotOf([
      term('a', { agent: agent('running') }),
      term('b', { agent: agent('running') }),
      term('c', { agent: agent('waiting') }),
      term('d'),
    ]);
    expect(trayStatus(snap)).toBe('2 running, 1 waiting');
    expect(trayStatus(snapshotOf([term('x')]))).toBe('0 running, 0 waiting');
  });

  it('does not ask on quit when nothing is running', () => {
    expect(quitPromptModel(snapshotOf([term('a'), term('b', { shell: { phase: 'prompt', changedAt: 0 } })]))).toBeNull();
    // An agent that exited, or a shell whose process exited, isn't running.
    expect(
      quitPromptModel(
        snapshotOf([term('a', { agent: agent('idle', { exit: { code: 0, at: 1 } }) }), term('b', { lastExitCode: 1, agent: agent('error') })]),
      ),
    ).toBeNull();
  });

  it('offers to keep live agents running', () => {
    const model = quitPromptModel(
      snapshotOf([term('a', { agent: agent('running') }), term('b', { agent: agent('idle') }), term('c', { agent: agent('waiting') })]),
    );
    expect(model).toMatchObject({ count: 3, keepLabel: 'Keep 3 agents running in the background', stopLabel: 'Stop all' });
    expect(quitPromptModel(snapshotOf([term('a', { agent: agent('waiting') })]))?.keepLabel).toBe(
      'Keep 1 agent running in the background',
    );
  });

  it('counts commands running in a plain shell too', () => {
    const busy = { shell: { phase: 'running' as const, changedAt: 0 } };
    expect(quitPromptModel(snapshotOf([term('a', busy)]))?.keepLabel).toBe('Keep 1 command running in the background');
    expect(quitPromptModel(snapshotOf([term('a', busy), term('b', { agent: agent('running'), ...busy })]))?.keepLabel).toBe(
      'Keep 1 agent and 1 command running in the background',
    );
  });
});

describe('C1 host launch', () => {
  it('on Windows starts the host through ShellExecute, so it inherits none of the app handles', () => {
    // Node's spawn passes bInheritHandles=TRUE: a host spawned directly kept the app's sockets
    // and pipes open (the DevTools port stayed bound after the app died, and quitting hung).
    const spec = hostSpawnSpec({
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execPath: "C:\\Program Files\\O'Brien\\electron.exe",
      hostScript: 'C:\\app dir\\host.js',
      userDataDir: 'C:\\data dir',
      env: { PATH: 'x', UNIMUX_TOKEN: 'leak' },
    });
    expect(spec.command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    const encoded = spec.args[spec.args.indexOf('-EncodedCommand') + 1];
    const script = Buffer.from(encoded, 'base64').toString('utf16le');
    expect(script).toContain("Start-Process -FilePath 'C:\\Program Files\\O''Brien\\electron.exe'");
    expect(script).toContain(`-ArgumentList @('"C:\\app dir\\host.js"', '--user-data', '"C:\\data dir"')`);
    expect(script).toContain("-WorkingDirectory 'C:\\data dir'");
    expect(script).toContain('-WindowStyle Hidden');
    expect(script).toContain('-PassThru');
    expect(spec.options).toMatchObject({ windowsHide: true });
    expect(spec.options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(spec.options.env.UNIMUX_TOKEN).toBeUndefined();
  });

  it('elsewhere spawns the host detached on the Electron binary in Node mode', () => {
    const spec = hostSpawnSpec({
      platform: 'linux',
      execPath: 'C:\\app\\electron.exe',
      hostScript: 'C:\\app\\host.js',
      userDataDir: 'C:\\data',
      env: { PATH: 'x', UNIMUX_TOKEN: 'leak' },
    });
    expect(spec.command).toBe('C:\\app\\electron.exe');
    expect(spec.args).toEqual(['C:\\app\\host.js', '--user-data', 'C:\\data']);
    expect(spec.options).toMatchObject({ detached: true, windowsHide: true, stdio: 'ignore' });
    expect(spec.options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(spec.options.env.PATH).toBe('x');
    // The host never inherits a pane identity from a Unimux it was started in.
    expect(spec.options.env.UNIMUX_TOKEN).toBeUndefined();
  });

  function fakeDeps(over: Partial<HostLaunchDeps>): HostLaunchDeps {
    return {
      readControlFile: () => null,
      isAlive: () => false,
      connect: async () => {
        throw new Error('no host');
      },
      spawnHost: () => 0,
      sleep: async () => {},
      now: (() => {
        let t = 0;
        return () => (t += 100);
      })(),
      ...over,
    };
  }

  it('attaches to a live host without starting another', async () => {
    const client = { id: 'live' };
    const spawnHost = vi.fn();
    const res = await connectOrStartHost(
      fakeDeps({
        readControlFile: () => ({ protocol: 1, socketPath: 'pipe-a', token: 't', pid: 42 }),
        isAlive: (pid) => pid === 42,
        connect: async (socket, token) => (socket === 'pipe-a' && token === 't' ? (client as never) : Promise.reject(new Error('x'))),
        spawnHost,
      }),
    );
    expect(res.client).toBe(client);
    expect(res.started).toBe(false);
    expect(spawnHost).not.toHaveBeenCalled();
  });

  it('starts a host when the control file is stale and waits for it', async () => {
    let file: { protocol: number; socketPath: string; token: string; pid: number } | null = {
      protocol: 1,
      socketPath: 'old',
      token: 'old',
      pid: 7,
    };
    const client = { id: 'new' };
    let reads = 0;
    const res = await connectOrStartHost(
      fakeDeps({
        readControlFile: () => {
          reads++;
          return file;
        },
        isAlive: (pid) => pid === 99,
        spawnHost: () => {
          // The host writes its control file a little later.
          setTimeout(() => (file = { protocol: 1, socketPath: 'new', token: 'n', pid: 99 }), 0);
          return 99;
        },
        sleep: () => new Promise((r) => setTimeout(r, 5)),
        connect: async (socket) => (socket === 'new' ? (client as never) : Promise.reject(new Error('dead'))),
      }),
    );
    expect(res).toMatchObject({ client, started: true });
    expect(reads).toBeGreaterThan(1);
  });

  it('gives up with a clear error when the host never comes up', async () => {
    await expect(connectOrStartHost(fakeDeps({ spawnHost: () => 5 }), { timeoutMs: 1000 })).rejects.toThrow(
      /background host didn't start/i,
    );
  });
});

class FakeClient extends EventEmitter {
  closed = false;
  requests: string[] = [];
  close(): void {
    this.closed = true;
  }
  async request(command: string): Promise<unknown> {
    this.requests.push(command);
    if (command === 'host.shutdown') setTimeout(() => this.emit('close'), 0);
    return null;
  }
  async subscribe(): Promise<void> {}
}

describe('C1 host crash', () => {
  it('a host that drops the connection unexpectedly shows an error and can be restarted', async () => {
    const clients: FakeClient[] = [];
    const onLost = vi.fn(async () => 'restart' as const);
    const sup = new HostSupervisor({
      connect: async () => {
        const c = new FakeClient();
        clients.push(c);
        return { client: c as never, started: clients.length > 1 };
      },
      onLost,
    });
    const connected = vi.fn();
    sup.on('connected', connected);
    await sup.start();
    expect(connected).toHaveBeenLastCalledWith(clients[0], { restarted: false });

    clients[0].emit('close');
    await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(2));
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(connected).toHaveBeenLastCalledWith(clients[1], { restarted: true });
  });

  it('choosing Quit after a crash does not restart the host', async () => {
    const quit = vi.fn();
    const sup = new HostSupervisor({
      connect: async () => ({ client: new FakeClient() as never, started: true }),
      onLost: async () => 'quit',
    });
    sup.on('quit', quit);
    await sup.start();
    (sup.client as unknown as FakeClient).emit('close');
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());
  });

  it('stopping the host on purpose is not a crash', async () => {
    const onLost = vi.fn(async () => 'restart' as const);
    const sup = new HostSupervisor({
      connect: async () => ({ client: new FakeClient() as never, started: false }),
      onLost,
    });
    await sup.start();
    const c = sup.client as unknown as FakeClient;
    await sup.stopHost();
    expect(c.requests).toContain('host.shutdown');
    await new Promise((r) => setTimeout(r, 10));
    expect(onLost).not.toHaveBeenCalled();
  });

  it('detaching (quit and keep running) leaves the host alone', async () => {
    const onLost = vi.fn(async () => 'restart' as const);
    const sup = new HostSupervisor({
      connect: async () => ({ client: new FakeClient() as never, started: false }),
      onLost,
    });
    await sup.start();
    const c = sup.client as unknown as FakeClient;
    sup.detach();
    expect(c.closed).toBe(true);
    expect(c.requests).not.toContain('host.shutdown');
    c.emit('close');
    await new Promise((r) => setTimeout(r, 10));
    expect(onLost).not.toHaveBeenCalled();
  });
});

describe('C1 pane environment', () => {
  it('panes never inherit the host process Node mode', () => {
    const env = buildPtyEnv(
      { PATH: 'C:\\x', ELECTRON_RUN_AS_NODE: '1' },
      { socketPath: 's', binDir: 'C:\\bin', workspaceId: 'w', paneId: 'p', surfaceId: 's1' },
    );
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});

describe('C1 IPC routing', () => {
  it('every IPC channel is either handled by Electron or forwarded to a host method', () => {
    const local = new Set<string>(ELECTRON_LOCAL_CHANNELS);
    for (const channel of Object.keys(IPC_SCHEMAS)) {
      if (channel === 'pty:kill') continue; // schema only; no preload method uses it
      expect(local.has(channel) || HOST_METHOD_NAMES.includes(channel), channel).toBe(true);
      expect(local.has(channel) && HOST_METHOD_NAMES.includes(channel), `${channel} handled twice`).toBe(false);
    }
    // And the host has no method a renderer can't reach through a validated channel.
    for (const method of HOST_METHOD_NAMES) {
      if (method === 'client:focus') continue; // sent by Electron main itself
      expect(IPC_SCHEMAS, method).toHaveProperty(method);
    }
  });
});

describe('C1 tray icon and event forwarding', () => {
  it('draws a valid PNG of the requested size', async () => {
    const { renderTrayIconPng } = await import('../electron/main/trayIcon');
    const png = renderTrayIconPng(32);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(32);
    expect(png.readUInt32BE(20)).toBe(32);
  });

  it('turns host events into the renderer messages it already knows', async () => {
    const { hostEventToRenderer } = await import('../electron/main/hostBridge');
    expect(hostEventToRenderer('pty.data', { surfaceId: 's', data: 'x', seq: 3 })).toEqual(['pty:data', 's', 'x', 3]);
    expect(hostEventToRenderer('pty.exit', { surfaceId: 's', exitCode: 1 })).toEqual(['pty:exit', 's', 1]);
    expect(hostEventToRenderer('pty.reset', { surfaceId: 's' })).toEqual(['pty:reset', 's']);
    expect(hostEventToRenderer('state', { a: 1 })).toEqual(['mux:state', { a: 1 }]);
    expect(hostEventToRenderer('alert', {})).toBeNull();
  });

  it('splits big pastes for the pipe without cutting a surrogate pair', async () => {
    const { splitForPipe } = await import('../electron/main/hostClient');
    const text = 'a'.repeat(9) + '😀' + 'b'.repeat(5);
    const parts = splitForPipe(text, 10);
    expect(parts.join('')).toBe(text);
    expect(parts.every((p) => p.length <= 10)).toBe(true);
    expect(parts[0]).toBe('a'.repeat(9));
  });
});
