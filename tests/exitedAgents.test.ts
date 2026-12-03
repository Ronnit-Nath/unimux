import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-exit-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { MuxStateManager } from '../electron/main/muxState';
import { restartSurface, type RestartDeps } from '../electron/main/restartSurface';
import { SessionStore } from '../electron/main/sessionStore';
import { exitBarModel, resumeCommandFor } from '../src/shared/exitBar';
import { findPane } from '../src/shared/splitTree';
import type { TerminalSurface } from '../src/shared/types';

const term = (patch: Partial<TerminalSurface> = {}): TerminalSurface => ({
  id: 's', type: 'terminal', title: 't', cwd: '', createdAt: 0, ...patch,
});

describe('B4: exit bar', () => {
  it('knows resume commands only for agents that have one', () => {
    expect(resumeCommandFor('claude')).toBe('claude --continue');
    expect(resumeCommandFor('codex')).toBe('codex resume --last');
    expect(resumeCommandFor('aider')).toBe('aider --restore-chat-history');
    expect(resumeCommandFor('gemini')).toBe('gemini --resume latest');
    expect(resumeCommandFor('myagent')).toBeUndefined();
    expect(resumeCommandFor(undefined)).toBeUndefined();
  });

  it('hidden while nothing has exited', () => {
    expect(exitBarModel(term())).toBeNull();
    expect(exitBarModel(term({ agent: { state: 'running', source: 'process', since: 0, agentName: 'claude' } }))).toBeNull();
  });

  it("the pane's process exited: its code, Restart (a new shell), Resume when the agent has a command, Close", () => {
    expect(exitBarModel(term({ lastExitCode: 1 }))).toEqual({
      kind: 'process', code: 1, label: 'Process exited with code 1', canRestart: true, resumeCommand: undefined,
    });
    const withAgent = exitBarModel(term({
      lastExitCode: 0,
      agent: { state: 'idle', source: 'process', since: 0, agentName: 'claude', exit: { at: 0 } },
    }));
    expect(withAgent).toMatchObject({ kind: 'process', code: 0, resumeCommand: 'claude --continue' });
  });

  it('an agent exited in a live shell: Restart runs it again, Resume continues it', () => {
    expect(exitBarModel(term({
      agent: { state: 'error', source: 'process', since: 0, agentName: 'codex', exit: { code: 2, at: 0 } },
    }))).toEqual({
      kind: 'agent', code: 2, label: 'Codex exited with code 2', canRestart: true, resumeCommand: 'codex resume --last',
    });
    // An agent known only from `unimux status` (no name): nothing to run again.
    expect(exitBarModel(term({ agent: { state: 'idle', source: 'process', since: 0, exit: { at: 0 } } }))).toMatchObject({
      kind: 'agent', label: 'Agent exited', canRestart: false, resumeCommand: undefined,
    });
  });
});

function setup(opts: { exited: boolean; agentName?: string }) {
  const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
  const ws = mux.getActiveWorkspace();
  const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
  if (opts.exited) mux.updateSurface(sid, { lastExitCode: 1 });
  if (opts.agentName) {
    mux.setSurfaceAgent(sid, { state: 'error', source: 'process', since: 0, agentName: opts.agentName, exit: { code: 1, at: 0 } });
  }
  const calls: string[] = [];
  let running = !opts.exited;
  const deps: RestartDeps = {
    mux,
    pty: {
      isRunning: () => running,
      kill: (id) => {
        calls.push(`kill ${id}`);
        running = false;
      },
      write: (id, data) => {
        calls.push(`write ${id} ${JSON.stringify(data)}`);
        return true;
      },
      // Main respawns the shell when the surface changes (wireSurfacesToPtys); this fake does too.
      waitForPrompt: async (id) => {
        calls.push(`wait ${id}`);
      },
    },
    forgetState: (id) => calls.push(`forget ${id}`),
    notifyReset: (id) => calls.push(`reset ${id}`),
  };
  mux.on('changed', () => {
    const s = mux.getSurface(sid) as TerminalSurface;
    if (!running && s.lastExitCode === undefined) {
      running = true;
      calls.push(`spawn ${sid}`);
    }
  });
  return { mux, sid, calls, deps };
}

describe('B4: restart and resume', () => {
  it('Restart after the pane exited starts a new shell in the same pane and resets the view', async () => {
    const t = setup({ exited: true });
    await restartSurface(t.deps, t.sid, 'restart');
    expect(t.calls).toEqual([`kill ${t.sid}`, `forget ${t.sid}`, `spawn ${t.sid}`, `reset ${t.sid}`]);
    expect((t.mux.getSurface(t.sid) as TerminalSurface).lastExitCode).toBeUndefined();
    expect((t.mux.getSurface(t.sid) as TerminalSurface).agent).toBeUndefined();
  });

  it('Resume after the pane exited also runs the resume command once the shell is at its prompt', async () => {
    const t = setup({ exited: true, agentName: 'claude' });
    await restartSurface(t.deps, t.sid, 'resume');
    expect(t.calls.slice(-3)).toEqual([`reset ${t.sid}`, `wait ${t.sid}`, `write ${t.sid} "claude --continue\\r"`]);
  });

  it('an agent that exited in a live shell is run again (or resumed) in that shell, without a new one', async () => {
    const t = setup({ exited: false, agentName: 'claude' });
    await restartSurface(t.deps, t.sid, 'restart');
    expect(t.calls).toEqual([`write ${t.sid} "claude\\r"`]);
    t.calls.length = 0;
    await restartSurface(t.deps, t.sid, 'resume');
    expect(t.calls).toEqual([`write ${t.sid} "claude --continue\\r"`]);
  });

  it('refuses Resume when there is no resume command, and does nothing for live panes with no exited agent', async () => {
    const t = setup({ exited: true, agentName: 'myagent' });
    await expect(restartSurface(t.deps, t.sid, 'resume')).rejects.toThrow(/resume/i);
    expect(t.calls).toEqual([]);
    const live = setup({ exited: false });
    await restartSurface(live.deps, live.sid, 'restart');
    expect(live.calls).toEqual([]);
  });
});

describe('B4: restored sessions', () => {
  it('a restored pane starts a new shell, so it shows no old exit bar', () => {
    const store = new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'r-')));
    const mux = new MuxStateManager(store, [], 'sock');
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    mux.updateSurface(sid, { lastExitCode: 1 });
    mux.flushSave();
    const restored = new MuxStateManager(store, [], 'sock').getSurface(sid) as TerminalSurface;
    expect(restored.lastExitCode).toBeUndefined();
    expect(exitBarModel(restored)).toBeNull();
  });
});
