import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-caller-'));

vi.mock('electron', () => ({
  app: { getPath: () => tmpRoot },
}));

import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { collectPanes, findPane } from '../src/shared/splitTree';

interface FakePty {
  write: ReturnType<typeof vi.fn>;
  readScreen: ReturnType<typeof vi.fn>;
}

/**
 * Layout used by every test:
 *   - Workspace "Agent" (background): one pane with the agent's terminal (the caller).
 *   - Workspace "Other" (active, what the user is looking at): one pane, one terminal.
 */
function setup() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
  const mux = new MuxStateManager(new SessionStore(dir), [], 'test-socket');
  const agentWs = mux.getActiveWorkspace();
  mux.renameWorkspace(agentWs.id, 'Agent');
  const agentPaneId = agentWs.focusedPaneId;
  const agentSurfaceId = findPane(agentWs.root, agentPaneId)!.activeSurfaceId;

  const other = mux.createWorkspace({ title: 'Other', activate: true });
  expect(mux.getActiveWorkspace().id).toBe(other.workspace.id);

  const pty: FakePty = {
    write: vi.fn(() => true),
    readScreen: vi.fn((sid: string) => `screen of ${sid}`),
  };
  const server = new ControlServer(mux, pty as unknown as PtyManager, {
    onKillSurfaces: () => {},
    onNotifyDesktop: () => {},
    onFocusWindow: () => {},
    onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true, data: null }),
  });

  const caller = {
    callerWorkspaceId: agentWs.id,
    callerPaneId: agentPaneId,
    callerSurfaceId: agentSurfaceId,
  };

  return {
    mux,
    server,
    pty,
    caller,
    agentWsId: agentWs.id,
    agentPaneId,
    agentSurfaceId,
    otherWsId: other.workspace.id,
    otherPaneId: other.paneId,
    otherSurfaceId: other.surface.id,
  };
}

describe('CLI commands target the calling pane by default', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('send types into the caller, not the pane the user is looking at', async () => {
    await t.server.dispatch('send', { ...t.caller, text: 'hello', enter: true });
    expect(t.pty.write).toHaveBeenCalledWith(t.agentSurfaceId, 'hello\r');
    expect(t.pty.write).not.toHaveBeenCalledWith(t.otherSurfaceId, expect.anything());
  });

  it('send-key and read-screen use the caller', async () => {
    await t.server.dispatch('send-key', { ...t.caller, key: 'ctrl-c' });
    expect(t.pty.write).toHaveBeenCalledWith(t.agentSurfaceId, '\x03');

    const res = (await t.server.dispatch('read-screen', { ...t.caller, lines: 10 })) as {
      surfaceId: string;
    };
    expect(res.surfaceId).toBe(t.agentSurfaceId);
  });

  it('targets the caller surface even when it is not the active tab in its pane', async () => {
    // Open a second tab in the agent's pane and make it active.
    t.mux.createSurfaceInPane({ workspaceId: t.agentWsId, paneId: t.agentPaneId, activate: true });
    t.mux.selectWorkspace(t.otherWsId);

    await t.server.dispatch('send', { ...t.caller, text: 'x' });
    expect(t.pty.write).toHaveBeenCalledWith(t.agentSurfaceId, 'x');
  });

  it('notify lands on the caller workspace and stays unread while the user looks elsewhere', async () => {
    const item = (await t.server.dispatch('notify', { ...t.caller, title: 'Need input' })) as {
      workspaceId: string;
      surfaceId?: string;
      read: boolean;
    };
    expect(item.workspaceId).toBe(t.agentWsId);
    expect(item.surfaceId).toBe(t.agentSurfaceId);
    expect(item.read).toBe(false);
    expect(t.mux.getWorkspace(t.agentWsId)!.unreadCount).toBe(1);
    expect(t.mux.getWorkspace(t.otherWsId)!.unreadCount).toBe(0);
  });

  it('set-status, set-progress and log go to the caller workspace', async () => {
    await t.server.dispatch('set-status', { ...t.caller, key: 'agent', label: 'Thinking' });
    await t.server.dispatch('set-progress', { ...t.caller, value: 0.5 });
    await t.server.dispatch('log', { ...t.caller, message: 'step 1' });

    const agent = t.mux.getWorkspace(t.agentWsId)!;
    const other = t.mux.getWorkspace(t.otherWsId)!;
    expect(agent.statuses.agent?.label).toBe('Thinking');
    expect(agent.progress?.value).toBe(0.5);
    expect(agent.logs.at(-1)?.message).toBe('step 1');
    expect(other.statuses.agent).toBeUndefined();
    expect(other.progress).toBeNull();
    expect(other.logs).toHaveLength(0);
  });

  it('new-split splits the caller pane', async () => {
    const res = (await t.server.dispatch('new-split', { ...t.caller, direction: 'right' })) as {
      workspaceId: string;
    };
    expect(res.workspaceId).toBe(t.agentWsId);
    expect(collectPanes(t.mux.getWorkspace(t.agentWsId)!.root)).toHaveLength(2);
    expect(collectPanes(t.mux.getWorkspace(t.otherWsId)!.root)).toHaveLength(1);
  });

  it('explicit --surface wins over the caller', async () => {
    await t.server.dispatch('send', { ...t.caller, surface: t.otherSurfaceId, text: 'y' });
    expect(t.pty.write).toHaveBeenCalledWith(t.otherSurfaceId, 'y');
  });

  it('explicit --workspace targets that workspace focused pane', async () => {
    await t.server.dispatch('send', { ...t.caller, workspace: 'Other', text: 'z' });
    expect(t.pty.write).toHaveBeenCalledWith(t.otherSurfaceId, 'z');

    await t.server.dispatch('set-status', { ...t.caller, workspace: t.otherWsId, key: 'k', label: 'v' });
    expect(t.mux.getWorkspace(t.otherWsId)!.statuses.k?.label).toBe('v');
  });

  it('explicit --pane finds its workspace even when it is not active', async () => {
    t.mux.selectWorkspace(t.otherWsId);
    await t.server.dispatch('send', { pane: t.agentPaneId, text: 'p' });
    expect(t.pty.write).toHaveBeenCalledWith(t.agentSurfaceId, 'p');
  });

  it('without caller ids (CLI run outside Unimux) it falls back to the active workspace', async () => {
    await t.server.dispatch('send', { text: 'outside' });
    expect(t.pty.write).toHaveBeenCalledWith(t.otherSurfaceId, 'outside');
  });

  it('a caller id that no longer exists is an error, not a fallback to the focused pane', async () => {
    await expect(
      t.server.dispatch('send', { callerSurfaceId: 'surf_gone', callerWorkspaceId: 'ws_gone', text: 'oops' }),
    ).rejects.toThrow(/calling pane/i);
    expect(t.pty.write).not.toHaveBeenCalled();
  });
});
