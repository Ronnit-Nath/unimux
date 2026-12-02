import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { userHash } from '../main/controlServer';

/**
 * C1: one host per user data folder. The lock is a pipe (Unix: socket) whose name is derived
 * from the folder: the OS frees it when the host dies, so a crashed host never leaves a stale
 * lock behind. The lock endpoint serves nothing (every connection is closed at once); the
 * control pipe keeps its random name and token (A2).
 */
export function hostLockPath(userDataDir: string): string {
  const dirHash = crypto.createHash('sha256').update(path.resolve(userDataDir).toLowerCase()).digest('hex').slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\unimux-${userHash()}-host-${dirHash}`;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const dir = path.join(os.tmpdir(), `unimux-${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `host-${dirHash}.lock`);
}

export class HostAlreadyRunningError extends Error {
  constructor() {
    super('A Unimux host is already running for this user data folder');
  }
}

function listen(lockPath: string): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', reject);
    server.listen(lockPath, () => {
      server.off('error', reject);
      server.on('error', () => {});
      resolve(server);
    });
  });
}

/** Whether something answers on a Unix lock socket (a stale file from a dead host doesn't). */
function answers(lockPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(lockPath);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Takes the lock, or throws HostAlreadyRunningError. Close the returned server to release it. */
export async function acquireHostLock(userDataDir: string): Promise<net.Server> {
  const lockPath = hostLockPath(userDataDir);
  try {
    return await listen(lockPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    if (process.platform === 'win32' || (await answers(lockPath))) throw new HostAlreadyRunningError();
    fs.unlinkSync(lockPath);
    return listen(lockPath);
  }
}
