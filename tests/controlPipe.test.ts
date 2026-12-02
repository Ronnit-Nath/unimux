import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-pipe-'));

vi.mock('electron', () => ({
  app: { getPath: () => tmpRoot },
}));

import { ControlAuth } from '../electron/main/controlAuth';
import { readControlFile, removeControlFile, writeControlFile } from '../electron/main/controlFile';
import { MAX_MESSAGE_BYTES, PROTOCOL_VERSION } from '../electron/main/controlProtocol';
import { ControlServer, createControlSocketPath } from '../electron/main/controlServer';
import { MuxStateManager, sanitizeRendererSurfacePatch } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { findPane } from '../src/shared/splitTree';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve(__dirname, '..', 'bin', 'unimux.js');

type Msg = Record<string, any>;

/** A raw protocol client that reads newline-delimited JSON messages. */
class RawClient {
  private socket: net.Socket;
  private buffer = '';
  private queue: Msg[] = [];
  private waiters: Array<(m: Msg) => void> = [];
  closed: Promise<void>;

  constructor(socketPath: string) {
    this.socket = net.createConnection(socketPath);
    this.socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        const msg = JSON.parse(line) as Msg;
        const w = this.waiters.shift();
        if (w) w(msg);
        else this.queue.push(msg);
        nl = this.buffer.indexOf('\n');
      }
    });
    this.socket.on('error', () => {});
    this.closed = new Promise((resolve) => this.socket.on('close', () => resolve()));
  }

  ready(): Promise<void> {
    return new Promise((resolve) => this.socket.once('connect', () => resolve()));
  }

  send(obj: unknown): void {
    this.socket.write(`${JSON.stringify(obj)}\n`);
  }

  writeRaw(text: string): void {
    this.socket.write(text);
  }

  next(): Promise<Msg> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async hello(token?: string, protocol: number = PROTOCOL_VERSION): Promise<Msg> {
    this.send({ type: 'hello', protocol, token, client: 'test' });
    return this.next();
  }

  private seq = 0;
  async request(command: string, args: Record<string, unknown> = {}): Promise<Msg> {
    const id = `r${++this.seq}`;
    this.send({ type: 'request', id, command, args });
    const resp = await this.next();
    expect(resp.id).toBe(id);
    return resp;
  }

  destroy(): void {
    this.socket.destroy();
  }
}

function setup(options: { rateLimit?: { capacity: number; refillPerSecond: number } } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
  const mux = new MuxStateManager(new SessionStore(dir), [], 'test');
  const ws = mux.getActiveWorkspace();
  const agentPaneId = ws.focusedPaneId;
  const agentSurfaceId = findPane(ws.root, agentPaneId)!.activeSurfaceId;
  const split = mux.splitWorkspacePane({ workspaceId: ws.id, paneId: agentPaneId, orientation: 'right' })!;
  const otherSurfaceId = split.surface.id;

  const pty = {
    write: vi.fn(() => true),
    readScreen: vi.fn((sid: string) => `screen of ${sid}`),
  };
  const auth = new ControlAuth();
  const socketPath = createControlSocketPath();
  const server = new ControlServer(
    mux,
    pty as unknown as PtyManager,
    {
      onKillSurfaces: (ids) => ids.forEach((id) => auth.revokePaneToken(id)),
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true, data: null }),
    },
    { auth, socketPath, rateLimit: options.rateLimit },
  );
  const agentToken = auth.issuePaneToken(agentSurfaceId);
  return { dir, mux, pty, auth, server, socketPath, agentSurfaceId, otherSurfaceId, agentToken, wsId: ws.id };
}

describe('A2: control pipe access control', () => {
  let t: ReturnType<typeof setup>;
  const clients: RawClient[] = [];
  const connect = async () => {
    const c = new RawClient(t.socketPath);
    clients.push(c);
    await c.ready();
    return c;
  };

  beforeEach(async () => {
    t = setup();
    await t.server.start();
  });

  afterEach(() => {
    clients.splice(0).forEach((c) => c.destroy());
    t.server.stop();
  });

  it('uses a per-user random pipe name, never a fixed one', () => {
    const a = createControlSocketPath();
    const b = createControlSocketPath();
    expect(a).not.toBe(b);
    if (process.platform === 'win32') {
      expect(a).toMatch(/^\\\\\.\\pipe\\unimux-[0-9a-f]{12}-[0-9a-f]{32}$/);
      expect(a.slice(0, -32)).toBe(b.slice(0, -32)); // same user hash
    }
  });

  it('rejects a request sent before hello and closes the connection', async () => {
    const c = await connect();
    c.send({ type: 'request', id: '1', command: 'send', args: { surface: t.otherSurfaceId, text: 'x' } });
    const resp = await c.next();
    expect(resp.ok).toBe(false);
    expect(resp.error.code).toBe('unauthorized');
    await c.closed;
    expect(t.pty.write).not.toHaveBeenCalled();
  });

  it('rejects the old unversioned message format', async () => {
    const c = await connect();
    c.send({ id: '1', command: 'ping', args: {} });
    const resp = await c.next();
    expect(resp.ok).toBe(false);
    expect(resp.error.code).toBe('unauthorized');
    await c.closed;
  });

  it('rejects hello with no token', async () => {
    const c = await connect();
    const resp = await c.hello(undefined);
    expect(resp).toMatchObject({ type: 'hello', ok: false, error: { code: 'unauthorized' } });
    await c.closed;
  });

  it('rejects hello with a wrong token, and that process cannot send commands', async () => {
    const c = await connect();
    const resp = await c.hello('0'.repeat(64));
    expect(resp.ok).toBe(false);
    expect(resp.error.code).toBe('unauthorized');
    // Anything sent after a failed hello is ignored; the server hangs up.
    c.send({ type: 'request', id: '2', command: 'send', args: { surface: t.otherSurfaceId, text: 'rm -rf' } });
    await c.closed;
    expect(t.pty.write).not.toHaveBeenCalled();
  });

  it('rejects an unsupported protocol version', async () => {
    const c = await connect();
    const resp = await c.hello(t.auth.appToken, 999);
    expect(resp.ok).toBe(false);
    expect(resp.error.code).toBe('unsupported_protocol');
    expect(resp.supported).toContain(PROTOCOL_VERSION);
  });

  it('rejects an oversized message and closes the connection', async () => {
    const c = await connect();
    expect((await c.hello(t.auth.appToken)).ok).toBe(true);
    c.writeRaw('x'.repeat(MAX_MESSAGE_BYTES + 10));
    const resp = await c.next();
    expect(resp.ok).toBe(false);
    expect(resp.error.code).toBe('too_large');
    await c.closed;
  });

  it('rejects malformed JSON cleanly and keeps the connection usable', async () => {
    const c = await connect();
    expect((await c.hello(t.auth.appToken)).ok).toBe(true);
    c.writeRaw('{not json\n');
    const bad = await c.next();
    expect(bad).toMatchObject({ type: 'response', ok: false, error: { code: 'bad_request' } });
    const ping = await c.request('ping');
    expect(ping.ok).toBe(true);
  });

  it('the app token has full rights', async () => {
    const c = await connect();
    const hello = await c.hello(t.auth.appToken);
    expect(hello).toMatchObject({ type: 'hello', ok: true, protocol: PROTOCOL_VERSION, role: 'app' });
    const resp = await c.request('send', { surface: t.otherSurfaceId, text: 'hi' });
    expect(resp.ok).toBe(true);
    expect(t.pty.write).toHaveBeenCalledWith(t.otherSurfaceId, 'hi');
  });

  it('a pane token can report about and read itself', async () => {
    const c = await connect();
    const hello = await c.hello(t.agentToken);
    expect(hello).toMatchObject({ ok: true, role: 'pane', surfaceId: t.agentSurfaceId, granted: false });

    expect((await c.request('ping')).ok).toBe(true);
    expect((await c.request('set-status', { key: 'agent', label: 'Thinking' })).ok).toBe(true);
    expect((await c.request('set-progress', { value: 0.5 })).ok).toBe(true);
    expect((await c.request('log', { message: 'step' })).ok).toBe(true);
    const notify = await c.request('notify', { title: 'Need input' });
    expect(notify.ok).toBe(true);
    expect(notify.data.surfaceId).toBe(t.agentSurfaceId);

    const screen = await c.request('read-screen', {});
    expect(screen.ok).toBe(true);
    expect(screen.data.surfaceId).toBe(t.agentSurfaceId);
    // Naming itself explicitly is fine too.
    expect((await c.request('read-screen', { surface: t.agentSurfaceId })).ok).toBe(true);
  });

  it('a pane token can type into its own pane without the grant', async () => {
    const c = await connect();
    await c.hello(t.agentToken);

    const sent = await c.request('send', { text: 'echo hi', enter: true });
    expect(sent.ok).toBe(true);
    expect(sent.data.surfaceId).toBe(t.agentSurfaceId);
    expect(t.pty.write).toHaveBeenLastCalledWith(t.agentSurfaceId, 'echo hi\r');

    const key = await c.request('send-key', { surface: t.agentSurfaceId, key: 'ctrl-c' });
    expect(key.ok).toBe(true);
    expect(t.pty.write).toHaveBeenLastCalledWith(t.agentSurfaceId, '\x03');

    // Every write went to the pane itself.
    for (const call of t.pty.write.mock.calls) expect(call[0]).toBe(t.agentSurfaceId);
  });

  it('a pane token cannot act on another pane without the grant', async () => {
    const c = await connect();
    await c.hello(t.agentToken);

    for (const [command, args] of [
      ['send', { surface: t.otherSurfaceId, text: 'x' }],
      ['send-key', { surface: t.otherSurfaceId, key: 'enter' }],
      ['read-screen', { surface: t.otherSurfaceId }],
      ['notify', { surface: t.otherSurfaceId, title: 'spoof' }],
      ['send', { workspace: t.wsId, text: 'resolves to the focused pane, not itself' }],
      ['new-split', { direction: 'right' }],
      ['close-surface', { surface: t.otherSurfaceId }],
      ['tree', {}],
      ['list-workspaces', {}],
      ['new-workspace', {}],
      ['browser', { action: 'open', url: 'https://example.com' }],
    ] as const) {
      const resp = await c.request(command, args);
      expect(resp.ok, command).toBe(false);
      expect(resp.error.code, command).toBe('forbidden');
    }
    expect(t.pty.write).not.toHaveBeenCalled();
    expect(t.mux.getSurface(t.otherSurfaceId)).toBeDefined();
  });

  it('a pane cannot impersonate another pane through caller ids in args', async () => {
    const c = await connect();
    await c.hello(t.agentToken);
    const resp = await c.request('notify', {
      title: 'x',
      callerSurfaceId: t.otherSurfaceId,
      callerWorkspaceId: t.wsId,
    });
    expect(resp.ok).toBe(true);
    expect(resp.data.surfaceId).toBe(t.agentSurfaceId);
  });

  it('a pane can act on other panes after the user grants it, and not after revoking', async () => {
    const c = await connect();
    await c.hello(t.agentToken);

    t.mux.setSurfaceControlGrant(t.agentSurfaceId, true);
    const sent = await c.request('send', { surface: t.otherSurfaceId, text: 'go' });
    expect(sent.ok).toBe(true);
    expect(t.pty.write).toHaveBeenCalledWith(t.otherSurfaceId, 'go');
    expect((await c.request('tree')).ok).toBe(true);

    t.mux.setSurfaceControlGrant(t.agentSurfaceId, false);
    const denied = await c.request('send', { surface: t.otherSurfaceId, text: 'again' });
    expect(denied.error.code).toBe('forbidden');
  });

  it('a pane token stops working once its pane is closed', async () => {
    const c = await connect();
    await c.hello(t.agentToken);
    t.mux.closeSurface(t.agentSurfaceId);
    t.auth.revokePaneToken(t.agentSurfaceId);
    const resp = await c.request('ping');
    expect(resp.error.code).toBe('unauthorized');

    const c2 = await connect();
    expect((await c2.hello(t.agentToken)).ok).toBe(false);
  });

  it('only the app can change grants (no update-surface back door)', () => {
    expect(sanitizeRendererSurfacePatch({ title: 'ok', controlGranted: true } as never)).toEqual({ title: 'ok' });
    t.mux.updateSurface(t.agentSurfaceId, sanitizeRendererSurfacePatch({ controlGranted: true } as never));
    expect((t.mux.getSurface(t.agentSurfaceId) as { controlGranted?: boolean }).controlGranted).toBeFalsy();
  });

  it('grants are not restored from a saved session', () => {
    t.mux.setSurfaceControlGrant(t.agentSurfaceId, true);
    t.mux.flushSave();
    const restored = new SessionStore(t.dir).loadSession()!;
    expect((restored.surfaces[t.agentSurfaceId] as { controlGranted?: boolean }).controlGranted).toBeFalsy();
  });
});

describe('A2: rate limit', () => {
  it('answers rate_limited once a credential exceeds its budget', async () => {
    const t = setup({ rateLimit: { capacity: 5, refillPerSecond: 0.001 } });
    await t.server.start();
    const c = new RawClient(t.socketPath);
    await c.ready();
    try {
      await c.hello(t.auth.appToken);
      const results: string[] = [];
      for (let i = 0; i < 8; i++) {
        const r = await c.request('ping');
        results.push(r.ok ? 'ok' : r.error.code);
      }
      expect(results.slice(0, 5)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
      expect(results.slice(5)).toEqual(['rate_limited', 'rate_limited', 'rate_limited']);
    } finally {
      c.destroy();
      t.server.stop();
    }
  });
});

describe('A2: CLI credentials', () => {
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^UNIMUX_/.test(k)));

  it('outside Unimux the CLI uses the app credential from the control file', async () => {
    const t = setup();
    await t.server.start();
    const file = path.join(t.dir, 'control.json');
    writeControlFile(file, { socketPath: t.socketPath, token: t.auth.appToken, pid: process.pid });
    expect(readControlFile(file)).toMatchObject({ socketPath: t.socketPath, protocol: PROTOCOL_VERSION });
    try {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, 'list-workspaces', '--json'], {
        env: { ...baseEnv, UNIMUX_CONTROL_FILE: file },
        timeout: 8000,
      });
      expect(JSON.parse(stdout)).toHaveLength(1);
    } finally {
      t.server.stop();
      removeControlFile(file, process.pid);
    }
    expect(fs.existsSync(file)).toBe(false);
  });

  it('inside a pane the CLI uses the pane token and never the control file', async () => {
    const t = setup();
    await t.server.start();
    const file = path.join(t.dir, 'control.json');
    writeControlFile(file, { socketPath: t.socketPath, token: t.auth.appToken, pid: process.pid });
    const paneEnv = {
      ...baseEnv,
      UNIMUX_CONTROL_FILE: file,
      UNIMUX_SOCKET: t.socketPath,
      UNIMUX_TOKEN: t.agentToken,
      UNIMUX_SURFACE_ID: t.agentSurfaceId,
    };
    try {
      await expect(
        execFileAsync(process.execPath, [cliPath, 'list-workspaces'], { env: paneEnv, timeout: 8000 }),
      ).rejects.toMatchObject({ stderr: expect.stringMatching(/permission|forbidden/i) });

      const { stdout } = await execFileAsync(process.execPath, [cliPath, 'notify', '--title', 'hi', '--json'], {
        env: paneEnv,
        timeout: 8000,
      });
      expect(JSON.parse(stdout).surfaceId).toBe(t.agentSurfaceId);

      // A pane with the socket but no token does not fall back to the app credential.
      const { UNIMUX_TOKEN: _drop, ...noToken } = paneEnv;
      await expect(
        execFileAsync(process.execPath, [cliPath, 'ping'], { env: noToken, timeout: 8000 }),
      ).rejects.toMatchObject({ stderr: expect.stringMatching(/UNIMUX_TOKEN/) });
    } finally {
      t.server.stop();
    }
  });
});
