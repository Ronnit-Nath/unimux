import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-spawn-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { detectShellProfiles } from '../electron/main/shellProfiles';
import { restartSurface } from '../electron/main/restartSurface';
import { terminalSurfaceEntries, wireSurfacesToPtys } from '../electron/main/surfaceLifecycle';
import { findPane } from '../src/shared/splitTree';

const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

describe('A4: main spawns PTYs when surfaces are created', () => {
  let pty: PtyManager | null = null;
  let unwire: (() => void) | null = null;
  afterEach(() => {
    unwire?.();
    pty?.killAll();
    pty = null;
    unwire = null;
  });

  function setup() {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    const mux = new MuxStateManager(new SessionStore(dir), detectShellProfiles(), 'test');
    pty = new PtyManager();
    pty.configure({ socketPath: 'test', binDir: '', shellProfiles: detectShellProfiles(), defaultShellId: 'auto' });
    const server = new ControlServer(mux, pty, {
      onKillSurfaces: (ids) => ids.forEach((id) => pty!.kill(id)),
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true, data: null }),
    });
    unwire = wireSurfacesToPtys(mux, pty);
    return { mux, server, pty };
  }

  it('lists every terminal surface with its workspace and pane', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'list-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'test');
    const ws = mux.getActiveWorkspace();
    const terminalPaneId = ws.focusedPaneId;
    const terminalId = findPane(ws.root, terminalPaneId)!.activeSurfaceId;
    mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right', surfaceType: 'browser', url: 'https://example.com' });
    expect(terminalSurfaceEntries(mux.getSnapshot())).toEqual([
      expect.objectContaining({ surfaceId: terminalId, workspaceId: ws.id, paneId: terminalPaneId }),
    ]);
  });

  it('the initial terminal has a PTY without any renderer', () => {
    const { mux, pty } = setup();
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    expect(pty.isRunning(sid)).toBe(true);
  });

  it('a pane created from the CLI accepts input immediately', async () => {
    const { server, pty } = setup();
    const split = (await server.dispatch('new-split', { direction: 'right' })) as { surfaceId: string };
    expect(pty.isRunning(split.surfaceId)).toBe(true);

    const sent = await server.dispatch('send', { surface: split.surfaceId, text: 'echo SPAWNED_BEFORE_RENDER', enter: true });
    expect(sent).toMatchObject({ surfaceId: split.surfaceId });

    const seen = await waitFor(async () => {
      const res = (await server.dispatch('read-screen', { surface: split.surfaceId, lines: 40 })) as { content: string };
      // The echoed command plus its output: the word appears at least twice.
      return res.content.split('SPAWNED_BEFORE_RENDER').length > 2;
    });
    expect(seen).toBe(true);
  }, 30000);

  it('replays the screen to a renderer that attaches later', async () => {
    const { server, pty } = setup();
    const split = (await server.dispatch('new-split', { direction: 'down' })) as { surfaceId: string };
    await server.dispatch('send', { surface: split.surfaceId, text: 'echo REPLAY_ME', enter: true });
    await waitFor(async () => (await pty.readScreen(split.surfaceId, 40)).split('REPLAY_ME').length > 2);

    const attached = await pty.attach(split.surfaceId);
    expect(attached.replay).toContain('REPLAY_ME');
    expect(attached.seq).toBeGreaterThan(0);
    expect(attached.exited).toBe(false);
  }, 30000);

  it('closing a surface kills its PTY', async () => {
    const { server, pty } = setup();
    const split = (await server.dispatch('new-split', { direction: 'right' })) as { surfaceId: string };
    expect(pty.isRunning(split.surfaceId)).toBe(true);
    await server.dispatch('close-surface', { surface: split.surfaceId });
    expect(pty.has(split.surfaceId)).toBe(false);
  });

  it('browser surfaces get no PTY', async () => {
    const { server, pty } = setup();
    const res = (await server.dispatch('new-split', { direction: 'right', type: 'browser', url: 'https://example.com' })) as {
      surfaceId: string;
    };
    expect(pty.has(res.surfaceId)).toBe(false);
  });

  it('B4: a pane whose shell exited keeps its output, and Restart starts a new shell in it', async () => {
    const { mux, pty } = setup();
    pty.on('exit', (sid: string, code: number) => mux.updateSurface(sid, { lastExitCode: code }));
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    const paneId = ws.focusedPaneId;
    expect(await waitFor(() => pty.isRunning(sid))).toBe(true);
    pty.write(sid, 'echo before-exit\r');
    expect(await waitFor(async () => (await pty.readScreen(sid)).includes('before-exit'))).toBe(true);
    pty.write(sid, 'exit 3\r');
    expect(await waitFor(() => (mux.getSurface(sid) as { lastExitCode?: number }).lastExitCode === 3)).toBe(true);
    // The pane and its output stay.
    expect(findPane(mux.getActiveWorkspace().root, paneId)?.surfaceIds).toContain(sid);
    expect(await pty.readScreen(sid)).toContain('[Process exited with code 3]');

    const resets: string[] = [];
    await restartSurface(
      {
        mux,
        pty: { isRunning: (s) => pty.isRunning(s), kill: (s) => pty.kill(s), write: (s, d) => pty.write(s, d), waitForPrompt: async () => {} },
        forgetState: () => {},
        notifyReset: (s) => resets.push(s),
      },
      sid,
      'restart',
    );
    expect(resets).toEqual([sid]);
    expect(pty.isRunning(sid)).toBe(true);
    expect((mux.getSurface(sid) as { lastExitCode?: number }).lastExitCode).toBeUndefined();
    pty.write(sid, 'echo after-restart\r');
    expect(await waitFor(async () => (await pty.readScreen(sid)).includes('after-restart'))).toBe(true);
    expect(await pty.readScreen(sid)).not.toContain('before-exit');
  }, 40000);
});
