import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-test-'));

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpDir,
  },
}));

import { ControlAuth } from '../electron/main/controlAuth';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { detectShellProfiles } from '../electron/main/shellProfiles';

const execFileAsync = promisify(execFile);

describe('ControlServer + MuxStateManager + CLI integration', () => {
  let server: ControlServer | null = null;
  let ptyManager: PtyManager | null = null;

  afterEach(() => {
    server?.stop();
    ptyManager?.killAll();
    server = null;
    ptyManager = null;
  });

  it('handles workspaces, splits, notifications, status pills, and CLI commands over named pipe', async () => {
    const store = new SessionStore(tmpDir);
    const profiles = detectShellProfiles();
    ptyManager = new PtyManager();
    const mux = new MuxStateManager(store, profiles, 'temp');

    const auth = new ControlAuth();
    server = new ControlServer(
      mux,
      ptyManager,
      {
        onKillSurfaces: (ids) => ids.forEach((id) => ptyManager?.kill(id)),
        onNotifyDesktop: () => {},
        onFocusWindow: () => {},
        onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true, data: { mocked: true } }),
      },
      { auth },
    );
    ptyManager.configure({
      socketPath: server.socketPath,
      binDir: path.resolve(__dirname, '..', 'bin'),
      shellProfiles: profiles,
      defaultShellId: 'auto',
      auth,
    });

    await server.start();

    const cliPath = path.resolve(__dirname, '..', 'bin', 'unimux.js');
    // Run the CLI as if from outside Unimux, even when the tests run inside a Unimux pane.
    // The app credential stands in for control.json here.
    const cliEnv = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^UNIMUX_/.test(k))),
      UNIMUX_TOKEN: auth.appToken,
    };
    const runCli = async (...args: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args, '--socket', server!.socketPath, '--json'], {
        timeout: 8000,
        env: cliEnv,
      });
      return JSON.parse(stdout);
    };

    const ping = await runCli('ping');
    expect(ping.pong).toBe(true);

    const created = await runCli('new-workspace', '--title', 'Agent Alpha');
    expect(created.workspaceId).toBeTruthy();

    const list = await runCli('list-workspaces');
    expect(list.length).toBe(2);
    expect(list.some((w: { title: string }) => w.title === 'Agent Alpha')).toBe(true);

    const split = await runCli('new-split', 'right');
    expect(split.paneId).toBeTruthy();
    expect(split.surfaceId).toBeTruthy();

    await runCli('set-status', 'agent', 'Running Tests', '#10b981');
    await runCli('set-progress', '0.75', '--label', 'Building');
    await runCli('log', '--level', 'success', '--source', 'vitest', 'Suite passed');
    await runCli('notify', '--title', 'Done', '--body', 'All green');

    const tree = await runCli('tree');
    const alphaWs = tree.workspaces.find((w: { title: string }) => w.title === 'Agent Alpha');
    expect(alphaWs.panes.length).toBe(2);

    const notifs = await runCli('list-notifications');
    expect(notifs.some((n: { title: string }) => n.title === 'Done')).toBe(true);

    // Spawn a real PTY on the active surface and wait for shell prompt, then test send + read-screen
    const activeSurfaceId = split.surfaceId as string;
    ptyManager.spawn({
      surfaceId: activeSurfaceId,
      workspaceId: created.workspaceId,
      paneId: split.paneId,
      cols: 80,
      rows: 24,
    });

    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise((r) => setTimeout(r, 150));
      const res = await runCli('read-screen', '--surface', activeSurfaceId, '--lines', '30');
      if (res.content.includes('>')) break;
    }

    await runCli('send', '--surface', activeSurfaceId, '--enter', 'echo UNIMUX_PTY_VERIFIED');

    // Wait briefly for the shell to echo back
    let screenText = '';
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 150));
      const res = await runCli('read-screen', '--surface', activeSurfaceId, '--lines', '30');
      screenText = res.content;
      if (screenText.includes('UNIMUX_PTY_VERIFIED')) break;
    }
    expect(screenText).toContain('UNIMUX_PTY_VERIFIED');
  }, 20000);
});
