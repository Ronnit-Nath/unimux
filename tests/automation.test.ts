import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-auto-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { automationEvents, automationEnv, sanitizeAutomations, type AutomationEvent } from '../src/shared/automations';
import { AutomationRunner, runAutomationCommand } from '../electron/main/automations';
import { ControlAuth } from '../electron/main/controlAuth';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { sanitizeSettingsPatch } from '../electron/main/sessionStore';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import { collectPanes, findPane } from '../src/shared/splitTree';
import type { AgentStatus } from '../src/shared/types';

const execFileAsync = promisify(execFile);
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const st = (state: AgentStatus['state'], extra: Partial<AgentStatus> = {}): AgentStatus => ({ state, source: 'process', since: 0, agentName: 'claude', ...extra });

describe('E10: which agent changes are events', () => {
  it('waiting and error when entered, done when running work ends or the agent exits', () => {
    expect(automationEvents(st('running'), st('waiting'))).toEqual(['waiting']);
    expect(automationEvents(st('waiting'), st('waiting', { message: 'again' }))).toEqual([]);
    expect(automationEvents(st('running'), st('error'))).toEqual(['error']);
    expect(automationEvents(st('running'), st('idle'))).toEqual(['done']);
    expect(automationEvents(st('waiting'), st('idle'))).toEqual(['done']);
    expect(automationEvents(st('running'), st('idle', { exit: { code: 0, at: 1 } }))).toEqual(['done']);
    expect(automationEvents(undefined, st('running'))).toEqual([]);
    expect(automationEvents(undefined, st('idle'))).toEqual([]);
  });

  it('passes the event as environment variables', () => {
    const e: AutomationEvent = { event: 'waiting', workspace: 'api', workspaceId: 'w1', surfaceId: 's1', paneTitle: 'agent', agent: 'claude', state: 'waiting', message: 'apply edit?' };
    expect(automationEnv(e)).toEqual({
      UNIMUX_EVENT: 'waiting',
      UNIMUX_WORKSPACE: 'api',
      UNIMUX_WORKSPACE_ID: 'w1',
      UNIMUX_SURFACE_ID: 's1',
      UNIMUX_PANE_TITLE: 'agent',
      UNIMUX_AGENT: 'claude',
      UNIMUX_STATE: 'waiting',
      UNIMUX_MESSAGE: 'apply edit?',
    });
    expect(automationEnv({ event: 'port', workspace: 'web', workspaceId: 'w2', port: 5173 })).toMatchObject({ UNIMUX_PORT: '5173', UNIMUX_URL: 'http://localhost:5173' });
  });
});

describe('E10: automations in settings', () => {
  it('are off by default and checked on load', () => {
    expect(DEFAULT_SETTINGS.automations).toEqual([]);
    expect(
      sanitizeAutomations([
        { id: 'a', event: 'waiting', command: 'curl -d hi ntfy.sh/x', enabled: true },
        { id: 'b', event: 'nope', command: 'x', enabled: true },
        { id: 'c', event: 'done', command: '', enabled: true },
        { id: 'a', event: 'error', command: 'dup', enabled: true },
        { id: 'd', event: 'port', command: 'echo port' },
      ]),
    ).toEqual([
      { id: 'a', event: 'waiting', command: 'curl -d hi ntfy.sh/x', enabled: true },
      { id: 'd', event: 'port', command: 'echo port', enabled: false },
    ]);
    expect(sanitizeSettingsPatch({ automations: [{ id: 'x', event: 'error', command: 'echo', enabled: true }] }).automations).toHaveLength(1);
  });
});

describe('E10: running them', () => {
  it('runs the command through the shell with the event in its environment, and reports its output', async () => {
    const r = await runAutomationCommand(`"${process.execPath}" -e "console.log(process.env.UNIMUX_EVENT + '|' + process.env.UNIMUX_PORT)"`, { UNIMUX_EVENT: 'port', UNIMUX_PORT: '5173' });
    expect(r.code).toBe(0);
    expect(r.output.trim()).toBe('port|5173');
  });

  it('stops a command that runs too long', async () => {
    const r = await runAutomationCommand(`"${process.execPath}" -e "setTimeout(() => {}, 60000)"`, {}, 500);
    expect(r.timedOut).toBe(true);
  });

  it('runs only the enabled hooks for the event, and logs what happened', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'ok', timedOut: false }));
    const log = vi.fn();
    const runner = new AutomationRunner(() => [
      { id: 'a', event: 'waiting', command: 'notify-me', enabled: true },
      { id: 'b', event: 'waiting', command: 'off', enabled: false },
      { id: 'c', event: 'error', command: 'other', enabled: true },
    ], log, run);
    await runner.fire({ event: 'waiting', workspace: 'api', workspaceId: 'w' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('notify-me', expect.objectContaining({ UNIMUX_EVENT: 'waiting', UNIMUX_WORKSPACE: 'api' }));
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/automation waiting: notify-me -> exit 0/));
  });
});

// ---- CLI: spawn, wait, list ----

function setupServer() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'srv-'));
  const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
  const ws = mux.getActiveWorkspace();
  mux.renameWorkspace(ws.id, 'api');
  const callerSid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
  const typed: [string, string][] = [];
  const pty = { write: vi.fn(() => true), readScreen: vi.fn(() => '') };
  const auth = new ControlAuth();
  const server = new ControlServer(
    mux,
    pty as unknown as PtyManager,
    {
      onKillSurfaces: () => {},
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true, data: null }),
      onTypeAtPrompt: async (sid, cmd) => void typed.push([sid, cmd]),
    },
    { auth },
  );
  return { mux, server, auth, ws, callerSid, typed };
}

describe('E10: unimux spawn / wait / list', () => {
  it('spawn opens a pane in the named workspace and runs the command there', async () => {
    const { mux, server, typed } = setupServer();
    mux.createWorkspace({ title: 'other', activate: true });
    const res = (await server.dispatch('spawn', { workspace: 'api', title: 'tests', command: 'npm test' })) as { workspaceId: string; surfaceId: string };
    const ws = mux.getWorkspace(res.workspaceId)!;
    expect(ws.title).toBe('api');
    expect(collectPanes(ws.root)).toHaveLength(2);
    expect(mux.getSurface(res.surfaceId)).toMatchObject({ type: 'terminal', customTitle: 'tests' });
    await vi.waitFor(() => expect(typed).toEqual([[res.surfaceId, 'npm test']]));
    await expect(server.dispatch('spawn', { workspace: 'nope', command: 'x' })).rejects.toThrow(/Workspace not found/);
    await expect(server.dispatch('spawn', { workspace: 'api' })).rejects.toThrow(/command/);
  });

  it('a pane needs the grant to spawn, list, or wait on another pane, but may wait on itself', async () => {
    const { mux, server, callerSid } = setupServer();
    const other = mux.createWorkspace({ title: 'other' });
    const pane = { role: 'pane' as const, surfaceId: callerSid };
    await expect(server.dispatch('spawn', { command: 'x' }, pane)).rejects.toThrow(/permission/i);
    await expect(server.dispatch('list', {}, pane)).rejects.toThrow(/permission/i);
    await expect(server.dispatch('wait', { pane: other.paneId, state: 'waiting' }, pane)).rejects.toThrow(/permission/i);
    mux.setSurfaceAgent(callerSid, st('waiting'));
    await expect(server.dispatch('wait', { state: 'waiting' }, pane)).resolves.toMatchObject({ state: 'waiting' });
  });

  it('wait returns at once when the pane is already there, else when it gets there', async () => {
    const { mux, server, ws, callerSid } = setupServer();
    const paneId = ws.focusedPaneId;
    mux.setSurfaceAgent(callerSid, st('running'));
    const done = server.dispatch('wait', { pane: paneId, state: 'done' });
    let settled = false;
    void done.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    mux.setSurfaceAgent(callerSid, st('waiting'));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    mux.setSurfaceAgent(callerSid, st('idle', { exit: { code: 0, at: 1 } }));
    await expect(done).resolves.toMatchObject({ surfaceId: callerSid, state: 'done' });
    await expect(server.dispatch('wait', { pane: paneId, state: 'done' })).resolves.toMatchObject({ state: 'done' });
  });

  it('wait gives up after --timeout, and when the pane closes', async () => {
    const { mux, server, ws, callerSid } = setupServer();
    await expect(server.dispatch('wait', { surface: callerSid, state: 'error', timeout: 0.05 })).rejects.toThrow(/Timed out/);
    const split = mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' })!;
    const pending = server.dispatch('wait', { surface: split.surface.id, state: 'waiting' });
    mux.closeSurface(split.surface.id);
    await expect(pending).rejects.toThrow(/closed/);
    await expect(server.dispatch('wait', { surface: callerSid, state: 'sleeping' })).rejects.toThrow(/state/);
  });

  it('list --json describes every workspace, pane and surface with its state', async () => {
    const { mux, server, callerSid } = setupServer();
    mux.setSurfaceAgent(callerSid, st('waiting', { message: 'apply edit?' }));
    const list = (await server.dispatch('list', {})) as Array<{ title: string; panes: Array<{ surfaces: Array<Record<string, unknown>> }> }>;
    expect(list[0].title).toBe('api');
    expect(list[0].panes[0].surfaces[0]).toMatchObject({ surfaceId: callerSid, type: 'terminal', state: 'waiting', agent: 'claude', message: 'apply edit?' });
  });

  it('the CLI maps spawn (with --), list --json and wait to the server', async () => {
    const { server, auth, ws, callerSid, mux } = setupServer();
    await server.start();
    try {
      const cli = path.resolve(__dirname, '..', 'bin', 'unimux.js');
      const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^UNIMUX_/.test(k))), UNIMUX_TOKEN: auth.appToken };
      const run = async (...args: string[]) => JSON.parse((await execFileAsync(process.execPath, [cli, '--socket', server.socketPath, '--json', ...args], { env, timeout: 15000 })).stdout);
      const spawned = await run('spawn', '--workspace', 'api', '--title', 'srv', '--', 'npm', 'run', 'dev', '--', '--port', '5173');
      expect(mux.getSurface(spawned.surfaceId)).toMatchObject({ customTitle: 'srv' });
      const list = await run('list');
      expect(list[0].panes).toHaveLength(2);
      mux.setSurfaceAgent(callerSid, st('running'));
      const waiting = run('wait', '--pane', ws.focusedPaneId, '--state', 'waiting', '--timeout', '20');
      setTimeout(() => mux.setSurfaceAgent(callerSid, st('waiting')), 9000);
      await expect(waiting).resolves.toMatchObject({ state: 'waiting' });
    } finally {
      server.stop();
    }
  }, 30000);
});
