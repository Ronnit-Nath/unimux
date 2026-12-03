import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostCore } from '../electron/host/hostCore';
import { restartSurface, type RestartDeps } from '../electron/main/restartSurface';
import { ScrollbackStore } from '../electron/main/scrollbackStore';
import { SessionStore, type PersistedSession } from '../electron/main/sessionStore';
import { exitBarModel } from '../src/shared/exitBar';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { AgentStatus, TerminalSurface } from '../src/shared/types';

/**
 * C2: a host that starts with no live sessions (after a reboot, a crash or "Stop all") restores
 * the layout, folders, titles and scrollback, and offers to resume each agent that was running.
 * It never runs anything by itself.
 */

const projectRoot = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2-'));

function waitFor<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 15000, label = 'condition'): Promise<T> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      const v = await fn();
      if (v) return resolve(v as T);
      if (Date.now() - start > ms) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(tick, 50);
    };
    void tick();
  });
}

const term = (patch: Partial<TerminalSurface> = {}): TerminalSurface => ({
  id: 'surf_a', type: 'terminal', title: 't', cwd: 'C:\\', createdAt: 0, ...patch,
});
const live = (agentName: string, extra: Partial<AgentStatus> = {}): AgentStatus => ({
  state: 'running', source: 'process', since: 1, agentName, ...extra,
});

function sessionWith(surface: TerminalSurface): PersistedSession {
  return {
    version: 1,
    activeWorkspaceId: 'ws',
    workspaces: [
      {
        id: 'ws', title: 'repo', color: '#fff', cwd: 'C:\\',
        root: { kind: 'pane', id: 'p', surfaceIds: [surface.id], activeSurfaceId: surface.id },
        focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
      },
    ],
    surfaces: { [surface.id]: surface },
  };
}

function loadBack(surface: TerminalSurface): TerminalSurface {
  const dir = tmp();
  const store = new SessionStore(dir);
  store.saveSession(sessionWith(surface));
  return store.loadSession()!.surfaces[surface.id] as TerminalSurface;
}

describe('C2: scrollback store', () => {
  it('saves, loads and forgets scrollback per surface', () => {
    const store = new ScrollbackStore(path.join(tmp(), 'scrollback'));
    store.save('surf_1', { text: 'hello\r\nworld', cols: 132 });
    store.save('surf_2', { text: 'other', cols: 80 });
    expect(store.load('surf_1')).toEqual({ text: 'hello\r\nworld', cols: 132 });
    store.retain(new Set(['surf_2']));
    expect(store.load('surf_1')).toBeNull();
    expect(store.load('surf_2')).toEqual({ text: 'other', cols: 80 });
    store.clear();
    expect(store.load('surf_2')).toBeNull();
  });

  it('refuses surface ids that could leave its folder', () => {
    const store = new ScrollbackStore(path.join(tmp(), 'scrollback'));
    expect(() => store.save('..\\evil', { text: 'x', cols: 80 })).toThrow();
    expect(store.load('../evil')).toBeNull();
  });
});

describe('C2: saved scrollback text', () => {
  it('repeated restores do not pile up screens of blank lines', async () => {
    const { ScreenModel } = await import('../electron/main/screenModel');
    const { restoredScreen } = await import('../electron/main/ptyManager');
    let saved = 'first session output';
    for (let restart = 0; restart < 3; restart++) {
      const model = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
      model.write(restoredScreen(saved, 24));
      // The new shell draws its prompt at the top of the (blank) screen, as ConPTY does.
      model.write(`\x1b[HPS C:\\> session ${restart + 2}`);
      saved = await model.savedText(2000);
      model.dispose();
    }
    const replay = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
    replay.write(saved);
    const text = await replay.readScreen(1000);
    replay.dispose();
    expect(text).toContain('first session output');
    expect(text).toContain('PS C:\\> session 4');
    expect(text).not.toMatch(/\n\s*\n\s*\n/); // never two blank lines in a row
    expect(text.split('\n').length).toBeLessThan(20);
  });
});

describe('C2: offer to resume agents', () => {
  it('a pane whose agent was running when the session was saved offers to resume it', () => {
    const back = loadBack(term({ agent: live('claude') }));
    expect(back.agent).toBeUndefined();
    expect(back.restoredAgent).toMatchObject({ agentName: 'claude' });
    expect(exitBarModel(back)).toEqual({
      kind: 'restored',
      label: 'Claude Code was running here when Unimux closed',
      canRestart: true,
      resumeCommand: 'claude --continue',
    });
  });

  it('an agent without a resume command can still be started again', () => {
    expect(exitBarModel(loadBack(term({ agent: live('myagent') })))).toMatchObject({ kind: 'restored', canRestart: true, resumeCommand: undefined });
  });

  it('no offer for an agent that had exited, a dead shell, an unnamed agent or a suspicious name', () => {
    expect(loadBack(term({ agent: live('claude', { exit: { code: 0, at: 1 } }) })).restoredAgent).toBeUndefined();
    expect(loadBack(term({ agent: live('claude'), lastExitCode: 1 })).restoredAgent).toBeUndefined();
    expect(loadBack(term({ agent: { state: 'waiting', source: 'report', since: 1 } })).restoredAgent).toBeUndefined();
    // The name is typed into a shell: it must be a plain program name.
    expect(loadBack(term({ agent: live('claude; del /q *') })).restoredAgent).toBeUndefined();
  });

  it('an offer nobody answered survives another restart', () => {
    expect(loadBack(term({ restoredAgent: { agentName: 'codex', savedAt: 5 } })).restoredAgent).toEqual({ agentName: 'codex', savedAt: 5 });
  });

  it('the offer goes away once the agent runs again', () => {
    expect(exitBarModel(term({ restoredAgent: { agentName: 'claude', savedAt: 1 }, agent: live('claude') }))).toBeNull();
  });

  function deps(surface: TerminalSurface, phase?: 'prompt' | 'running') {
    const state = { surface: { ...surface, ...(phase ? { shell: { phase, changedAt: 0 } } : {}) } as TerminalSurface };
    const written: string[] = [];
    const d: RestartDeps = {
      mux: {
        getSurface: () => state.surface,
        getSettings: () => DEFAULT_SETTINGS,
        setSurfaceAgent: vi.fn(),
        updateSurface: (_id, patch) => {
          state.surface = { ...state.surface, ...patch };
        },
      },
      pty: {
        isRunning: () => true,
        kill: vi.fn(),
        write: (_id, data) => {
          written.push(data);
          return true;
        },
        waitForPrompt: vi.fn(async () => {}),
      },
      forgetState: vi.fn(),
      notifyReset: vi.fn(),
    };
    return { d, written, state };
  }

  it('Resume types the resume command into the new shell, only when asked, and clears the offer', async () => {
    const { d, written, state } = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }), 'prompt');
    expect(written).toEqual([]);
    await restartSurface(d, 'surf_a', 'resume');
    expect(written).toEqual(['claude --continue\r']);
    expect(state.surface.restoredAgent).toBeUndefined();
    expect(d.pty.kill).not.toHaveBeenCalled();
  });

  it('Start runs the agent by name; Dismiss only clears the offer', async () => {
    const a = deps(term({ restoredAgent: { agentName: 'gemini', savedAt: 1 } }), 'prompt');
    await restartSurface(a.d, 'surf_a', 'restart');
    expect(a.written).toEqual(['gemini\r']);
    const b = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }), 'prompt');
    await restartSurface(b.d, 'surf_a', 'dismiss');
    expect(b.written).toEqual([]);
    expect(b.state.surface.restoredAgent).toBeUndefined();
  });

  it('never types into a command that is running; the offer stays', async () => {
    const { d, written, state } = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }), 'running');
    await expect(restartSurface(d, 'surf_a', 'resume')).rejects.toThrow(/running/);
    expect(written).toEqual([]);
    expect(state.surface.restoredAgent).toEqual({ agentName: 'claude', savedAt: 1 });
  });

  it('a command started while waiting for the prompt also stops it', async () => {
    const { d, written, state } = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }));
    d.pty.waitForPrompt = vi.fn(async () => {
      state.surface = { ...state.surface, shell: { phase: 'running', changedAt: 1 } };
    });
    await expect(restartSurface(d, 'surf_a', 'restart')).rejects.toThrow(/running/);
    expect(written).toEqual([]);
    expect(state.surface.restoredAgent).toBeDefined();
  });

  it("keeps the offer and says so when the pane's shell isn't running", async () => {
    const { d, state } = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }), 'prompt');
    d.pty.write = () => false;
    await expect(restartSurface(d, 'surf_a', 'resume')).rejects.toThrow(/shell/);
    expect(state.surface.restoredAgent).toBeDefined();
  });

  it("waits for the new shell's prompt before typing", async () => {
    const { d, written } = deps(term({ restoredAgent: { agentName: 'claude', savedAt: 1 } }));
    await restartSurface(d, 'surf_a', 'resume');
    expect(d.pty.waitForPrompt).toHaveBeenCalled();
    expect(written).toEqual(['claude --continue\r']);
  });
});

describe('C2: restore after the host stops', () => {
  let core: HostCore | null = null;
  afterEach(async () => {
    await core?.shutdown();
    core = null;
  });

  async function start(dir: string): Promise<HostCore> {
    core = new HostCore({ userDataDir: dir, projectRoot, pollMetadata: false });
    await core.start();
    return core;
  }

  const terminalId = (c: HostCore) => Object.values(c.mux.getSnapshot().surfaces).find((s) => s.type === 'terminal')!.id;

  it('brings back layout, folders, titles and scrollback, with a new shell and nothing typed', async () => {
    const dir = tmp();
    const first = await start(dir);
    first.mux.renameWorkspace(first.mux.getActiveWorkspace().id, 'my repo');
    first.mux.splitWorkspacePane({ orientation: 'right' });
    const sid = terminalId(first);
    await waitFor(() => first.pty.getPid(sid), 10000, 'shell');
    const oldPid = first.pty.getPid(sid);
    await new Promise((r) => setTimeout(r, 1500));
    first.pty.write(sid, 'echo C2-MARKER-OLD\r');
    await waitFor(async () => /^C2-MARKER-OLD$/m.test(await first.pty.readScreen(sid, 50)), 15000, 'echo');
    const before = first.mux.getSnapshot();
    await first.shutdown();

    const second = await start(dir);
    const after = second.mux.getSnapshot();
    expect(after.workspaces.map((w) => w.title)).toEqual(before.workspaces.map((w) => w.title));
    expect(Object.keys(after.surfaces).sort()).toEqual(Object.keys(before.surfaces).sort());
    expect((after.surfaces[sid] as TerminalSurface).cwd).toBe((before.surfaces[sid] as TerminalSurface).cwd);

    await waitFor(() => second.pty.getPid(sid), 10000, 'new shell');
    expect(second.pty.getPid(sid)).not.toBe(oldPid);
    const { replay } = await second.pty.attach(sid);
    expect(replay).toContain('C2-MARKER-OLD');
    expect(replay).toMatch(/Restored from/);
    // Restored text comes before the new shell's output, and nothing was run for the user.
    await new Promise((r) => setTimeout(r, 1500));
    const screen = await second.pty.readScreen(sid, 200);
    expect(screen.indexOf('C2-MARKER-OLD')).toBeLessThan(screen.lastIndexOf('Restored from'));
  }, 60000);

  it('keeps no scrollback when the setting is off', async () => {
    const dir = tmp();
    const first = await start(dir);
    first.applySettings({ restoreScrollback: false });
    const sid = terminalId(first);
    await waitFor(() => first.pty.getPid(sid), 10000, 'shell');
    first.pty.write(sid, 'echo SECRET-OUTPUT\r');
    await new Promise((r) => setTimeout(r, 1500));
    await first.shutdown();
    expect(fs.existsSync(path.join(dir, 'scrollback', `${sid}.txt`))).toBe(false);
    const second = await start(dir);
    await waitFor(() => second.pty.getPid(sid), 10000, 'new shell');
    expect((await second.pty.attach(sid)).replay).not.toContain('SECRET-OUTPUT');
  }, 60000);
});
