import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }));

import { PortWatcher, isLocalUrlOnPort } from '../src/shared/devServers';
import { handlePortEvents } from '../electron/main/devServers';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { hostEventToRenderer } from '../electron/main/hostBridge';
import { collectPanes } from '../src/shared/splitTree';
import type { WorkspaceMetadata } from '../src/shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-ports-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const meta = (ports: Record<number, number>): WorkspaceMetadata => ({
  ports: Object.keys(ports).map(Number),
  portPids: ports,
});

describe('E4: watching dev server ports', () => {
  it('reports a new port once, nothing while it stays, and its close', () => {
    const w = new PortWatcher();
    expect(w.update({ w1: meta({}) }, 0)).toEqual([]);
    expect(w.update({ w1: meta({ 5173: 100 }) }, 1000)).toEqual([{ workspaceId: 'w1', port: 5173, kind: 'opened' }]);
    expect(w.update({ w1: meta({ 5173: 100 }) }, 2000)).toEqual([]);
    expect(w.update({ w1: meta({}) }, 3000)).toEqual([{ workspaceId: 'w1', port: 5173, kind: 'closed' }]);
  });

  it('a port taken over by a new process, or back soon after closing, is a restart', () => {
    const w = new PortWatcher();
    w.update({ w1: meta({ 3000: 1 }) }, 0);
    expect(w.update({ w1: meta({ 3000: 2 }) }, 1000)).toEqual([{ workspaceId: 'w1', port: 3000, kind: 'restarted' }]);
    w.update({ w1: meta({}) }, 2000);
    expect(w.update({ w1: meta({ 3000: 3 }) }, 30_000)).toEqual([{ workspaceId: 'w1', port: 3000, kind: 'restarted' }]);
    w.update({ w1: meta({}) }, 40_000);
    // Long gone: a new server, not a restart.
    expect(w.update({ w1: meta({ 3000: 4 }) }, 40_000 + 3 * 60_000)).toEqual([{ workspaceId: 'w1', port: 3000, kind: 'opened' }]);
  });

  it('forgets workspaces that closed', () => {
    const w = new PortWatcher();
    w.update({ w1: meta({ 8080: 1 }) }, 0);
    expect(w.update({}, 1000)).toEqual([]);
    expect(w.update({ w1: meta({ 8080: 1 }) }, 2000)).toEqual([{ workspaceId: 'w1', port: 8080, kind: 'opened' }]);
  });

  it('matches browser addresses on that local port', () => {
    expect(isLocalUrlOnPort('http://localhost:5173/app', 5173)).toBe(true);
    expect(isLocalUrlOnPort('http://127.0.0.1:5173', 5173)).toBe(true);
    expect(isLocalUrlOnPort('http://[::1]:5173/', 5173)).toBe(true);
    expect(isLocalUrlOnPort('http://localhost:5174/', 5173)).toBe(false);
    expect(isLocalUrlOnPort('https://example.com:5173/', 5173)).toBe(false);
    expect(isLocalUrlOnPort('not a url', 5173)).toBe(false);
  });
});

describe('E4: offering to open a dev server', () => {
  const store = () => new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 's-')));

  it('offers each port once per workspace, even after a restart of Unimux', () => {
    const s = store();
    const m = new MuxStateManager(s, [], 'sock');
    const ws = m.getActiveWorkspace().id;
    expect(m.offerPort(ws, 5173)).toBe(true);
    expect(m.getWorkspace(ws)!.portOffers).toEqual([5173]);
    expect(m.offerPort(ws, 5173)).toBe(false);
    m.dismissPortOffer(ws, 5173);
    expect(m.getWorkspace(ws)!.portOffers).toEqual([]);
    expect(m.offerPort(ws, 5173)).toBe(false);
    m.flushSave();
    const back = new MuxStateManager(s, [], 'sock');
    expect(back.offerPort(back.getActiveWorkspace().id, 5173)).toBe(false);
    expect(back.offerPort(back.getActiveWorkspace().id, 3000)).toBe(true);
  });

  it("doesn't offer a port a browser pane in the workspace already shows", () => {
    const m = new MuxStateManager(store(), [], 'sock');
    const ws = m.getActiveWorkspace().id;
    m.splitWorkspacePane({ workspaceId: ws, orientation: 'right', surfaceType: 'browser', url: 'http://localhost:4200/' });
    expect(m.offerPort(ws, 4200)).toBe(false);
  });

  it('Open puts the server in a browser split of that workspace and clears the offer', () => {
    const m = new MuxStateManager(store(), [], 'sock');
    const ws = m.getActiveWorkspace().id;
    m.offerPort(ws, 5173);
    m.openPortOffer(ws, 5173);
    const w = m.getWorkspace(ws)!;
    const panes = collectPanes(w.root);
    expect(panes).toHaveLength(2);
    expect(m.getSnapshot().surfaces[panes[1].surfaceIds[0]]).toMatchObject({ type: 'browser', url: 'http://localhost:5173' });
    expect(w.portOffers).toEqual([]);
  });

  it('the host offers opened ports and reloads browsers on a restart, as Settings say', () => {
    const m = new MuxStateManager(store(), [], 'sock');
    const ws = m.getActiveWorkspace().id;
    const broadcast = vi.fn();
    const deps = { mux: m, broadcast };
    handlePortEvents(deps, [{ workspaceId: ws, port: 5173, kind: 'opened' }, { workspaceId: ws, port: 3000, kind: 'restarted' }]);
    expect(m.getWorkspace(ws)!.portOffers).toEqual([5173]);
    expect(broadcast).toHaveBeenCalledWith('browser.reload', { port: 3000 });

    m.updateSettings({ offerDevServers: false, reloadBrowserOnServerRestart: false });
    broadcast.mockClear();
    handlePortEvents(deps, [{ workspaceId: ws, port: 8080, kind: 'opened' }, { workspaceId: ws, port: 3000, kind: 'restarted' }]);
    expect(m.getWorkspace(ws)!.portOffers).toEqual([5173]);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('the window hears about reloads', () => {
    expect(hostEventToRenderer('browser.reload', { port: 3000 })).toEqual(['browser:reload', 3000]);
  });
});
