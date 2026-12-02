// @vitest-environment happy-dom
/**
 * B3 check: `unimux status waiting` run from a pane (the real CLI, over the real control pipe,
 * with that pane's own token) triggers the waiting ring, the sidebar badge, a drawer entry and
 * the taskbar flash. Main's wiring (tracker -> state -> attention) is the same function
 * index.ts uses; the renderer parts are rendered from the resulting snapshot.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-e2e-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));
// xterm needs a real canvas; the terminal body isn't what this test is about.
vi.mock('../src/renderer/components/TerminalSurface', () => ({ TerminalSurfaceView: () => null }));

import { AttentionMonitor, wireAgentStates } from '../electron/main/attention';
import { ControlAuth } from '../electron/main/controlAuth';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import { PaneStateTracker } from '../electron/main/paneStates';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { findPane } from '../src/shared/splitTree';

const cliPath = path.resolve(__dirname, '..', 'bin', 'unimux.js');

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = new Proxy({}, { get: () => vi.fn(async () => undefined) });
});

let root: Root | null = null;
let server: ControlServer | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  server?.stop();
  server = null;
});

function runCli(args: string[], env: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('UNIMUX_')) clean[k] = v;
    const child = spawn(process.execPath, [cliPath, ...args], { env: { ...clean, ...env }, stdio: 'ignore' });
    child.on('close', (code) => resolve(code ?? -1));
  });
}

describe('B3 check: unimux status waiting from a pane', () => {
  it('rings the pane, badges its card, adds a drawer entry and flashes the taskbar', async () => {
    // Main process side, wired as in index.ts.
    const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 's-'))), [], 'sock');
    const agentWs = mux.getActiveWorkspace();
    const paneId = agentWs.focusedPaneId;
    const sid = findPane(agentWs.root, paneId)!.activeSurfaceId;
    mux.createWorkspace({ title: 'Elsewhere', activate: true }); // the user looks elsewhere
    const win = { isFocused: () => false, flashFrame: vi.fn() };
    const tracker = new PaneStateTracker({ readScreen: async () => '' });
    const monitor = new AttentionMonitor({ mux, window: () => win, toast: vi.fn(), beep: vi.fn() });
    wireAgentStates(mux, tracker, monitor);
    const auth = new ControlAuth();
    server = new ControlServer(mux, {} as PtyManager, {
      onKillSurfaces: () => {},
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true }),
      onPaneReport: (s, state, message) => tracker.report(s, state, message),
    }, { auth });
    await server.start();

    const code = await runCli(['status', 'waiting', 'Apply an edit to users.ts?'], {
      UNIMUX_SOCKET: server.socketPath,
      UNIMUX_TOKEN: auth.issuePaneToken(sid),
      UNIMUX_SURFACE_ID: sid,
      UNIMUX_PANE_ID: paneId,
      UNIMUX_WORKSPACE_ID: agentWs.id,
    });
    expect(code).toBe(0);

    // Taskbar flash (window not focused).
    expect(win.flashFrame).toHaveBeenCalledWith(true);

    // Renderer side, from the snapshot main would push.
    const { useMuxStore } = await import('../src/renderer/store/useMuxStore');
    const { PaneView } = await import('../src/renderer/components/PaneView');
    const { AgentsSection } = await import('../src/renderer/components/AgentsSection');
    const { NotificationDrawer } = await import('../src/renderer/components/NotificationDrawer');
    const snap = mux.getSnapshot();
    useMuxStore.getState().setSnapshot(snap);
    useMuxStore.getState().setNotificationsOpen(true);
    const ws = snap.workspaces.find((w) => w.id === agentWs.id)!;
    const pane = findPane(ws.root, paneId)!;

    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <>
          <PaneView pane={pane} workspaceId={ws.id} isFocused={false} isZoomed={false} totalPanes={1} />
          <AgentsSection workspace={ws} />
          <NotificationDrawer />
        </>,
      );
    });

    // Ring.
    expect(container.querySelector('.pane-waiting-ring')).not.toBeNull();
    // Sidebar card: waiting, with its message and an unread badge.
    const card = container.querySelector(`[data-agent-card="${sid}"]`)!;
    expect(card.getAttribute('data-state')).toBe('waiting');
    expect(card.textContent).toContain('Apply an edit to users.ts?');
    expect(card.querySelector('[aria-label="1 unread"]')).not.toBeNull();
    // Drawer entry: pane, message and time.
    const entry = container.querySelector('[data-notification]')!;
    expect(entry.textContent).toContain('Apply an edit to users.ts?');
    expect(entry.textContent).toContain(snap.surfaces[sid].title);
    expect(entry.textContent).toMatch(/\d+s ago/);
  }, 20000);
});
