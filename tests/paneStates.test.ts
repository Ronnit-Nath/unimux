import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-states-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  PaneStateTracker,
  detectPromptPattern,
  matchAgentName,
  DEFAULT_AGENT_NAMES,
} from '../electron/main/paneStates';
import { pickAgent, type ProcessEntry } from '../electron/main/workspaceTracker';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore, sanitizeSettingsPatch } from '../electron/main/sessionStore';
import { findPane } from '../src/shared/splitTree';
import { paneStateCounts } from '../src/shared/paneStates';
import type { AgentStatus } from '../src/shared/types';

const SID = 'surf_a';

function makeTracker(screen = '') {
  let now = 1_000_000;
  const screens: Record<string, string> = { [SID]: screen };
  const tracker = new PaneStateTracker({
    now: () => now,
    agentNames: () => DEFAULT_AGENT_NAMES,
    quietMs: 2000,
    readScreen: async (sid) => screens[sid] ?? '',
  });
  const changes: Array<AgentStatus | undefined> = [];
  tracker.on('change', (_sid: string, status: AgentStatus | undefined) => changes.push(status));
  return {
    tracker,
    changes,
    advance: (ms: number) => {
      now += ms;
    },
    setScreen: (text: string) => {
      screens[SID] = text;
    },
    state: () => tracker.get(SID)?.state,
    status: () => tracker.get(SID),
  };
}

describe('B1: agent detection', () => {
  it('matches the known agent names, case-insensitively and with or without .exe', () => {
    expect(DEFAULT_AGENT_NAMES).toEqual(['claude', 'codex', 'aider', 'gemini', 'opencode']);
    expect(matchAgentName('claude.exe', DEFAULT_AGENT_NAMES)).toBe('claude');
    expect(matchAgentName('Codex', DEFAULT_AGENT_NAMES)).toBe('codex');
    expect(matchAgentName('node', DEFAULT_AGENT_NAMES)).toBeUndefined();
    expect(matchAgentName('myagent', ['MyAgent'])).toBe('myagent');
  });

  it('finds an agent anywhere in the foreground chain, not only the deepest process', () => {
    // pwsh (10) -> claude (11) -> bash (12) running a tool -> git (13)
    const procs: ProcessEntry[] = [
      { pid: 10, ppid: 1, name: 'pwsh.exe' },
      { pid: 11, ppid: 10, name: 'claude.exe' },
      { pid: 12, ppid: 11, name: 'bash.exe' },
      { pid: 13, ppid: 12, name: 'git.exe' },
      { pid: 99, ppid: 1, name: 'codex.exe' }, // not under this shell
    ];
    expect(pickAgent(10, procs, DEFAULT_AGENT_NAMES)).toBe('claude');
    expect(pickAgent(12, procs, DEFAULT_AGENT_NAMES)).toBeUndefined();
  });

  it('a pane is not an agent until an agent runs in it or it reports', () => {
    const t = makeTracker();
    t.tracker.output(SID, 500);
    t.tracker.shell(SID, { phase: 'running' });
    expect(t.status()).toBeUndefined();
    expect(t.changes).toEqual([]);
  });
});

describe('B1: each source on its own', () => {
  let t: ReturnType<typeof makeTracker>;
  beforeEach(() => {
    t = makeTracker();
  });

  it('1. unimux status waiting|running|done|error sets the state and a one-line message', () => {
    t.tracker.report(SID, 'waiting', 'Apply an edit to users.ts?\nsecond line');
    expect(t.status()).toMatchObject({ state: 'waiting', message: 'Apply an edit to users.ts?', source: 'report' });
    t.tracker.report(SID, 'running');
    expect(t.state()).toBe('running');
    t.tracker.report(SID, 'error', 'npm test failed');
    expect(t.status()).toMatchObject({ state: 'error', message: 'npm test failed' });
    t.tracker.report(SID, 'done');
    expect(t.state()).toBe('idle');
  });

  it('1. messages are capped to one short line', () => {
    t.tracker.report(SID, 'waiting', 'x'.repeat(1000));
    expect(t.status()!.message!.length).toBeLessThanOrEqual(160);
  });

  it('2. OSC 9/99/777 notifications and BEL mark an agent pane as waiting', () => {
    t.tracker.foreground(SID, 'claude');
    expect(t.state()).toBe('running');
    t.tracker.oscNotify(SID, 'Claude needs your permission', 'info');
    expect(t.status()).toMatchObject({ state: 'waiting', source: 'notify', message: 'Claude needs your permission' });

    const t2 = makeTracker();
    t2.tracker.foreground(SID, 'codex');
    t2.tracker.bell(SID);
    expect(t2.status()).toMatchObject({ state: 'waiting', source: 'notify' });
  });

  it('2. a notification or bell from a non-agent pane does not make it an agent', () => {
    t.tracker.oscNotify(SID, 'Build done', 'info');
    t.tracker.bell(SID);
    expect(t.status()).toBeUndefined();
  });

  it('3. an agent in front is running; its exit code (from OSC 133) decides error or idle', () => {
    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.foreground(SID, 'claude');
    expect(t.status()).toMatchObject({ state: 'running', source: 'process', agentName: 'claude' });
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 2 });
    expect(t.status()).toMatchObject({ state: 'error', source: 'process', exit: { code: 2 } });

    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.foreground(SID, 'claude');
    expect(t.state()).toBe('running');
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 0 });
    expect(t.status()).toMatchObject({ state: 'idle', exit: { code: 0 } });
  });

  it('3. the command name from shell integration finds agents the process name cannot (npm: node.exe)', () => {
    t.tracker.shell(SID, { phase: 'running', command: 'claude' });
    expect(t.status()).toMatchObject({ state: 'running', agentName: 'claude' });
    // The process snapshot sees only node.exe: that must not end the agent.
    t.tracker.foreground(SID, undefined);
    expect(t.state()).toBe('running');
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 1 });
    expect(t.status()).toMatchObject({ state: 'error', exit: { code: 1 } });
    // Other commands don't make a pane an agent.
    const t2 = makeTracker();
    t2.tracker.shell(SID, { phase: 'running', command: 'npm' });
    expect(t2.status()).toBeUndefined();
  });

  it('3. without shell integration, the agent leaving the foreground means idle', () => {
    t.tracker.foreground(SID, 'aider');
    expect(t.state()).toBe('running');
    t.tracker.foreground(SID, undefined);
    expect(t.state()).toBe('idle');
  });

  it('3. a stale process snapshot after the command finished does not revive the agent', () => {
    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.foreground(SID, 'claude');
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 0 });
    t.tracker.foreground(SID, 'claude'); // snapshot taken just before it exited
    expect(t.state()).toBe('idle');
  });

  it('3. a shell that marks prompts but never command starts (cmd) still finds agents by process', () => {
    // cmd's PROMPT markers: prompt changes only, never a 'running' phase.
    t.tracker.shell(SID, { phase: 'prompt' });
    t.tracker.foreground(SID, 'claude');
    expect(t.state()).toBe('running');
    t.tracker.foreground(SID, undefined);
    expect(t.state()).toBe('idle');
  });

  it('1. a running or waiting report ends with the command it described (agent not found by process)', () => {
    // Git Bash + npm-installed claude: no process or command name, only the B2 hooks report.
    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.report(SID, 'running');
    t.advance(30_000);
    // Ctrl+C quit mid-turn: no Stop hook, but the shell is back at its prompt.
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 130 });
    expect(t.state()).toBe('idle');
  });

  it('1. a report made by the finishing command itself stays (unimux status typed at the prompt)', () => {
    t.tracker.shell(SID, { phase: 'running' });
    t.advance(150);
    t.tracker.report(SID, 'waiting', 'Check the build');
    t.advance(100);
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 0 });
    expect(t.status()).toMatchObject({ state: 'waiting', message: 'Check the build' });
    t.tracker.report(SID, 'error', 'Tests failed');
    t.tracker.shell(SID, { phase: 'running' });
    t.advance(30_000);
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 0 });
    expect(t.state()).toBe('error'); // done/error describe what happened; they don't go stale
  });

  it('4. output quiet for about 2 s after a burst means maybe waiting', async () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.output(SID, 400);
    t.advance(1500);
    await t.tracker.tick();
    expect(t.state()).toBe('running');
    t.advance(600);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'waiting', source: 'quiet' });
    // Output resumes: back to running.
    t.tracker.output(SID, 200);
    expect(t.state()).toBe('running');
  });

  it('4. quiet without a burst first (an agent that never printed) is not waiting', async () => {
    t.tracker.foreground(SID, 'claude');
    t.advance(5000);
    await t.tracker.tick();
    expect(t.state()).toBe('running');
  });

  it('5. prompt patterns on the last screen lines give a waiting label, never screen text', async () => {
    const cases: Array<[string, string]> = [
      ['Overwrite file? [y/n] ', 'yes/no'],
      ['Continue (y/N)? ', 'yes/no'],
      ['Apply this edit?\n❯ Yes\n  No', 'edit'],
      ['Do you want to make this edit to users.ts?\n❯ 1. Yes', 'edit'],
      ['Do you want to proceed?\n❯ 1. Yes\n  2. No', 'confirm'],
    ];
    for (const [screen, kind] of cases) {
      const label = detectPromptPattern(screen);
      expect(label, screen).toBeDefined();
      expect(label!.toLowerCase()).toContain(kind === 'yes/no' ? 'yes/no' : kind === 'edit' ? 'edit' : 'confirm');
      expect(label).not.toContain('users.ts');
    }
    expect(detectPromptPattern('PS C:\\> npm test\n\n  3 passing')).toBeUndefined();

    const t2 = makeTracker('Do you want to make this edit to secret.ts?\n❯ 1. Yes\n  2. No');
    t2.tracker.foreground(SID, 'claude');
    t2.tracker.output(SID, 300);
    t2.advance(2100);
    await t2.tracker.tick();
    expect(t2.status()).toMatchObject({ state: 'waiting', source: 'prompt' });
    expect(JSON.stringify(t2.status())).not.toContain('secret.ts');
  });

  it('a resize repaint does not count as the agent carrying on (waiting stays, no re-alert)', async () => {
    t.tracker.shell(SID, { phase: 'running', command: 'claude' });
    t.tracker.output(SID, 4000);
    t.advance(2500);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'waiting', source: 'quiet' });
    const since = t.status()!.since;
    const changes = t.changes.length;
    // The pane is resized: ConPTY (and a TUI) repaint the whole screen.
    t.tracker.resized(SID);
    t.advance(50);
    t.tracker.output(SID, 6000);
    t.advance(2500);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'waiting', since });
    expect(t.changes.length).toBe(changes);
    // A notification survives a repaint too.
    t.tracker.oscNotify(SID, 'Allow Bash?');
    t.advance(1500);
    t.tracker.resized(SID);
    t.tracker.output(SID, 6000);
    expect(t.status()).toMatchObject({ state: 'waiting', source: 'notify' });
    // Real output after the repaint window still means it carried on.
    t.advance(1500);
    t.tracker.output(SID, 500);
    expect(t.state()).toBe('running');
  });

  it('pressing Enter in a waiting pane answers it', () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.report(SID, 'waiting', 'Allow Bash?');
    t.tracker.input(SID, '1');
    expect(t.state()).toBe('waiting');
    t.tracker.input(SID, '\r');
    expect(t.state()).toBe('running');
  });

  it('keeps the time it entered a state while the state stays the same', () => {
    t.tracker.report(SID, 'waiting', 'one');
    const since = t.status()!.since;
    t.advance(5000);
    t.tracker.report(SID, 'waiting', 'two');
    expect(t.status()!.since).toBe(since);
    t.tracker.report(SID, 'running');
    expect(t.status()!.since).toBe(since + 5000);
  });

  it('emits only when something visible changes, and forgets removed panes', () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.foreground(SID, 'claude');
    t.tracker.output(SID, 10);
    expect(t.changes).toHaveLength(1);
    t.tracker.forget(SID);
    expect(t.tracker.get(SID)).toBeUndefined();
  });
});

describe('B1: priority when sources disagree', () => {
  let t: ReturnType<typeof makeTracker>;
  beforeEach(() => {
    t = makeTracker('Continue? [y/n]');
  });

  it('an explicit report beats a notification, the process and the heuristics', async () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.report(SID, 'running', 'Working');
    t.tracker.oscNotify(SID, 'ping', 'info');
    t.tracker.output(SID, 300);
    t.advance(3000);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'running', source: 'report', message: 'Working' });
  });

  it('a notification beats the running process and the heuristics', async () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.oscNotify(SID, 'Needs input', 'info');
    t.tracker.output(SID, 10); // the notification's own bytes
    t.advance(3000);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'waiting', source: 'notify', message: 'Needs input' });
  });

  it('an agent exit beats a leftover prompt pattern and quiet output', async () => {
    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.foreground(SID, 'claude');
    t.tracker.output(SID, 300);
    t.advance(2500);
    await t.tracker.tick();
    expect(t.state()).toBe('waiting');
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 1 });
    t.advance(3000);
    await t.tracker.tick();
    expect(t.status()).toMatchObject({ state: 'error', source: 'process' });
  });

  it('the agent exiting clears what it reported, and its exit code decides', () => {
    t.tracker.shell(SID, { phase: 'running' });
    t.tracker.foreground(SID, 'claude');
    t.tracker.report(SID, 'waiting', 'Allow?');
    t.tracker.shell(SID, { phase: 'prompt', finished: true, exitCode: 0 });
    expect(t.status()).toMatchObject({ state: 'idle', source: 'process' });
  });

  it('a prompt pattern beats plain quiet output (better message, same state)', async () => {
    t.tracker.foreground(SID, 'claude');
    t.tracker.output(SID, 300);
    t.advance(2500);
    await t.tracker.tick();
    expect(t.status()!.source).toBe('prompt');
  });
});

describe('B1: unimux status from a pane', () => {
  function setup() {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'test-socket');
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    const other = mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' })!;
    const reports: Array<[string, string, string | undefined]> = [];
    const server = new ControlServer(mux, {} as PtyManager, {
      onKillSurfaces: () => {},
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true }),
      onPaneReport: (surfaceId, state, message) => reports.push([surfaceId, state, message]),
    });
    return { mux, server, sid, otherSid: other.surface.id, reports };
  }

  it('a pane may report its own state without a grant, but not another pane\'s', async () => {
    const { server, sid, otherSid, reports } = setup();
    const pane = { role: 'pane' as const, surfaceId: sid };
    await server.dispatch('status', { state: 'waiting', message: 'Apply edit?' }, pane);
    expect(reports).toEqual([[sid, 'waiting', 'Apply edit?']]);
    await expect(server.dispatch('status', { state: 'running', surface: otherSid }, pane)).rejects.toThrow(/permission/);
    await expect(server.dispatch('status', { state: 'sleeping' }, pane)).rejects.toThrow(/waiting\|running\|done\|error/);
  });

  it('unimux notify from a pane is a report too: waiting, or error for level error', async () => {
    const { server, sid, reports } = setup();
    const pane = { role: 'pane' as const, surfaceId: sid };
    await server.dispatch('notify', { title: 'Claude', body: 'Needs you' }, pane);
    await server.dispatch('notify', { title: 'CI', body: 'Tests failed', level: 'error' }, pane);
    expect(reports).toEqual([
      [sid, 'waiting', 'Needs you'],
      [sid, 'error', 'Tests failed'],
    ]);
  });

  it('agent state lives on the surface, and is not restored from a saved session', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'persist-'));
    const store = new SessionStore(dir);
    const mux = new MuxStateManager(store, [], 'sock');
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    mux.setSurfaceAgent(sid, { state: 'waiting', source: 'report', since: 1 });
    const snap = mux.getSnapshot();
    expect(paneStateCounts(snap)).toEqual({ waiting: 1, running: 0, error: 0, idle: 0 });
    mux.flushSave();
    const restored = new MuxStateManager(store, [], 'sock');
    expect(restored.getSurface(sid)).toBeDefined();
    expect((restored.getSurface(sid) as { agent?: unknown }).agent).toBeUndefined();
  });

  it('the agent list is a setting, sanitized (E0 replaced agentProcessNames)', () => {
    expect(sanitizeSettingsPatch({ agents: [{ id: 'myagent', command: 'myagent', processNames: ['MyAgent.exe', 42, ''] }] })).toEqual({
      agents: [{ id: 'myagent', name: 'myagent', command: 'myagent', processNames: ['myagent'] }],
    });
    expect(sanitizeSettingsPatch({ agentProcessNames: ['claude'] })).toEqual({});
  });
});
