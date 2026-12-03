import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostBuild, hostBuildMismatch, loadedBuildFiles } from '../electron/main/hostBuild';
import { friendlyHostError } from '../electron/main/hostErrors';
import { HostSupervisor } from '../electron/main/hostSupervisor';
import { connectOrStartHost, HostOutdatedError, type HostLaunchDeps } from '../electron/main/hostLauncher';
import { HostClientError } from '../electron/main/hostClient';
import { ipcErrorMessage } from '../src/renderer/services/ipcError';

/**
 * The window attached to a background host started from an older build: the Explorer said
 * "Unknown app method: fs:list". The host now reports the code it loaded; the window compares
 * it with the files on disk and offers to restart the host.
 */

let dist: string;
beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-build-'));
  fs.mkdirSync(path.join(dist, 'electron', 'host'), { recursive: true });
  fs.mkdirSync(path.join(dist, 'src', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'electron', 'host', 'hostCore.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(dist, 'src', 'shared', 'types.js'), 'module.exports = 2;');
});
afterEach(() => fs.rmSync(dist, { recursive: true, force: true }));

const loaded = () => [path.join(dist, 'electron', 'host', 'hostCore.js'), path.join(dist, 'src', 'shared', 'types.js'), path.join(os.tmpdir(), 'elsewhere.js')];

describe('host build identity', () => {
  it('is the compiled files the host loaded, relative to dist-electron, outside files left out', () => {
    expect(loadedBuildFiles(dist, loaded())).toEqual(['electron/host/hostCore.js', 'src/shared/types.js']);
  });

  it('a host whose code is still on disk matches', () => {
    const build = hostBuild(dist, loaded())!;
    expect(build.id).toMatch(/^[0-9a-f]{16,}$/);
    expect(hostBuildMismatch({ build }, dist)).toBeNull();
  });

  it('a rebuild or update that changed its code does not match', () => {
    const build = hostBuild(dist, loaded())!;
    fs.writeFileSync(path.join(dist, 'src', 'shared', 'types.js'), 'module.exports = 3;');
    expect(hostBuildMismatch({ build }, dist)).toMatch(/changed/);
  });

  it('a file it loaded that is gone does not match', () => {
    const build = hostBuild(dist, loaded())!;
    fs.rmSync(path.join(dist, 'electron', 'host', 'hostCore.js'));
    expect(hostBuildMismatch({ build }, dist)).toMatch(/changed/);
  });

  it('a host started before builds were reported does not match', () => {
    expect(hostBuildMismatch({ protocol: 1, pid: 5 }, dist)).toMatch(/older/);
  });

  it('a file list that leaves dist-electron is never read', () => {
    const build = { id: 'x', files: ['../../secret.txt'] };
    expect(hostBuildMismatch({ build }, dist)).toMatch(/changed/);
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
}

describe('restarting the background host', () => {
  it('stops the old host (it saves layout, scrollback and resume offers) and attaches a new one', async () => {
    const clients: FakeClient[] = [];
    const onLost = vi.fn(async () => 'quit' as const);
    const sup = new HostSupervisor({
      connect: async () => {
        const c = new FakeClient();
        clients.push(c);
        return { client: c as never, started: true };
      },
      onLost,
    });
    const connected = vi.fn();
    sup.on('connected', connected);
    await sup.start();
    await sup.restartHost();
    expect(clients[0].requests).toContain('host.shutdown');
    expect(clients[0].closed).toBe(true);
    expect(clients).toHaveLength(2);
    expect(connected).toHaveBeenLastCalledWith(clients[1], { restarted: true });
    expect(onLost).not.toHaveBeenCalled();
    expect(sup.client).toBe(clients[1]);
  });
});

describe('a host that speaks another protocol version', () => {
  it('is reported as outdated (with its pid) instead of starting a second host', async () => {
    const spawnHost = vi.fn(() => 0);
    const deps: HostLaunchDeps = {
      readControlFile: () => ({ pid: 42, socketPath: 'pipe', token: 't' }) as never,
      isAlive: () => true,
      connect: async () => {
        throw new HostClientError('unsupported_protocol', 'Unsupported protocol version: 2');
      },
      spawnHost,
      sleep: async () => {},
      now: () => 0,
    };
    const err = await connectOrStartHost(deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostOutdatedError);
    expect((err as HostOutdatedError).pid).toBe(42);
    expect(spawnHost).not.toHaveBeenCalled();
  });
});

describe('unknown-method errors', () => {
  it('say the background host is older and how to restart it', () => {
    const err = friendlyHostError(new HostClientError('bad_request', 'Unknown app method: fs:list'));
    const text = ipcErrorMessage(new Error(`Error invoking remote method 'fs:list': Error: ${err.message}`));
    expect(text).toMatch(/background host is running an older version of Unimux/);
    expect(text).toMatch(/Restart background host/);
    expect(text).not.toMatch(/Unknown app method/);
  });

  it('leave every other error as it was', () => {
    const original = new HostClientError('failed', 'Not a folder: C:\\x');
    expect(friendlyHostError(original)).toBe(original);
  });
});
