import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-attn-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  AttentionMonitor,
  desktopToastOptions,
  handleTerminalBell,
  handleTerminalNotify,
  planAlert,
  wireAgentStates,
  type AttentionWindow,
} from '../electron/main/attention';
import { PaneStateTracker } from '../electron/main/paneStates';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { nextSurfaceInState } from '../src/shared/paneStates';
import { buildShortcutMap, shortcutHint } from '../src/shared/shortcuts';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import { findPane } from '../src/shared/splitTree';
import type { AgentStatus, AppSettings } from '../src/shared/types';

const waiting = (since: number, message = 'Allow Bash?'): AgentStatus => ({ state: 'waiting', source: 'report', since, message });

describe('B3: alert policy', () => {
  const s = (patch: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...patch });

  it('unfocused window: drawer entry, toast and taskbar flash; sound only when turned on', () => {
    expect(planAlert(s(), { kind: 'waiting', windowFocused: false })).toEqual({ drawer: true, toast: true, flash: true, sound: false });
    expect(planAlert(s({ alertSound: true }), { kind: 'waiting', windowFocused: false }).sound).toBe(true);
  });

  it('focused window: only the drawer entry', () => {
    expect(planAlert(s({ alertSound: true }), { kind: 'waiting', windowFocused: true })).toEqual({
      drawer: true, toast: false, flash: false, sound: false,
    });
  });

  it('each alert type can be turned off', () => {
    const off = { kind: 'waiting' as const, windowFocused: false };
    expect(planAlert(s({ desktopNotifications: false }), off).toast).toBe(false);
    expect(planAlert(s({ alertFlashFrame: false }), off).flash).toBe(false);
    expect(planAlert(s({ alertOnWaiting: false }), off)).toEqual({ drawer: false, toast: false, flash: false, sound: false });
    expect(planAlert(s({ alertOnError: false }), { kind: 'error', windowFocused: false }).drawer).toBe(false);
    expect(planAlert(s({ alertEscalation: false }), { kind: 'escalation', windowFocused: false }).drawer).toBe(false);
  });

  it('toasts play the system sound unless the caller asks for silence; do-not-disturb shows none', () => {
    // unimux notify, OSC notifications and the test button: as before B3, with sound.
    expect(desktopToastOptions(s({ alertSound: false }), 'Build', 'done', undefined)).toEqual({ title: 'Build', body: 'done', silent: false });
    // B3 alerts pass silent = !alertSound.
    expect(desktopToastOptions(s(), 'x', 'y', true)?.silent).toBe(true);
    expect(desktopToastOptions(s({ alertSound: true }), 'x', 'y', false)?.silent).toBe(false);
    expect(desktopToastOptions(s({ doNotDisturb: true }), 'x', 'y', undefined)).toBeNull();
  });

  it('do-not-disturb keeps the drawer entry but nothing interrupts', () => {
    expect(planAlert(s({ doNotDisturb: true, alertSound: true }), { kind: 'waiting', windowFocused: false })).toEqual({
      drawer: true, toast: false, flash: false, sound: false,
    });
  });
});

function setup(settings: Partial<AppSettings> = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
  const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
  mux.updateSettings(settings);
  const ws = mux.getActiveWorkspace();
  const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
  // The user looks at another workspace.
  const other = mux.createWorkspace({ title: 'Other', activate: true });
  let now = 1_000_000;
  let focused = false;
  const win: AttentionWindow = { isFocused: () => focused, flashFrame: vi.fn() };
  const toast = vi.fn();
  const beep = vi.fn();
  const monitor = new AttentionMonitor({ mux, window: () => win, toast, beep, now: () => now });
  return {
    mux,
    sid,
    other,
    win,
    toast,
    beep,
    monitor,
    advance: (ms: number) => (now += ms),
    now: () => now,
    focus: (v: boolean) => (focused = v),
    change: (status: AgentStatus | undefined) => {
      const prev = (mux.getSurface(sid) as { agent?: AgentStatus }).agent;
      mux.setSurfaceAgent(sid, status);
      monitor.onAgentChange(sid, prev, status);
    },
  };
}

describe('B3: alerts on state changes', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('a pane starting to wait adds a drawer entry for that pane, toasts and flashes once', () => {
    t.change({ state: 'running', source: 'process', since: t.now() });
    expect(t.mux.getSnapshot().notifications).toHaveLength(0);
    t.change(waiting(t.now()));
    const [item] = t.mux.getSnapshot().notifications;
    expect(item).toMatchObject({ surfaceId: t.sid, body: 'Allow Bash?', read: false });
    expect(t.toast).toHaveBeenCalledTimes(1);
    expect(t.toast.mock.calls[0][2]).toBe(t.sid); // clicking it focuses that pane
    expect(t.win.flashFrame).toHaveBeenCalledWith(true);
    // Still waiting (a new message): no second alert.
    t.change(waiting(t.now(), 'Allow Edit?'));
    expect(t.mux.getSnapshot().notifications).toHaveLength(1);
    expect(t.toast).toHaveBeenCalledTimes(1);
  });

  it('errors alert too; running and idle do not', () => {
    t.change({ state: 'idle', source: 'process', since: t.now() });
    t.change({ state: 'running', source: 'process', since: t.now() });
    expect(t.mux.getSnapshot().notifications).toHaveLength(0);
    t.change({ state: 'error', source: 'process', since: t.now(), message: 'Exited with code 1' });
    expect(t.mux.getSnapshot().notifications[0]).toMatchObject({ level: 'error', surfaceId: t.sid });
  });

  it('does not double up with a unimux notify that already added an entry and toasted', () => {
    t.mux.addNotification({ surfaceId: t.sid, title: 'Claude', body: 'Needs you' });
    t.change(waiting(t.now(), 'Needs you'));
    expect(t.mux.getSnapshot().notifications).toHaveLength(1);
    expect(t.toast).not.toHaveBeenCalled();
    expect(t.win.flashFrame).toHaveBeenCalledWith(true);
  });

  it('with sound on, a pane a notification already covered does not beep on top of that toast', () => {
    t.mux.updateSettings({ alertSound: true });
    t.mux.addNotification({ surfaceId: t.sid, title: 'Claude', body: 'Needs you' });
    t.change(waiting(t.now(), 'Needs you'));
    expect(t.toast).not.toHaveBeenCalled();
    expect(t.beep).not.toHaveBeenCalled();
  });

  it('escalation: still waiting after N minutes notifies again, once', () => {
    t.mux.updateSettings({ escalationMinutes: 5 });
    t.change(waiting(t.now()));
    t.advance(4 * 60_000);
    t.monitor.checkEscalations();
    expect(t.mux.getSnapshot().notifications).toHaveLength(1);
    t.advance(61_000);
    t.monitor.checkEscalations();
    expect(t.mux.getSnapshot().notifications).toHaveLength(2);
    expect(t.mux.getSnapshot().notifications[0].body).toMatch(/still waiting/i);
    expect(t.toast).toHaveBeenCalledTimes(2);
    t.advance(10 * 60_000);
    t.monitor.checkEscalations();
    expect(t.mux.getSnapshot().notifications).toHaveLength(2);
    // A new waiting episode can escalate again.
    t.change({ state: 'running', source: 'process', since: t.now() });
    t.change(waiting(t.now()));
    t.advance(6 * 60_000);
    t.monitor.checkEscalations();
    expect(t.mux.getSnapshot().notifications).toHaveLength(4);
  });
});

describe('B3: jump to waiting (and to any state), oldest first', () => {
  function snap() {
    const t = setup();
    // Panes in the agent's (background) workspace.
    const ws = t.mux.getWorkspaceForSurface(t.sid)!;
    const a = t.mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' })!.surface.id;
    const b = t.mux.splitWorkspacePane({ workspaceId: ws.id, orientation: 'down' })!.surface.id;
    t.mux.setSurfaceAgent(t.sid, waiting(300));
    t.mux.setSurfaceAgent(a, waiting(100));
    t.mux.setSurfaceAgent(b, { state: 'running', source: 'process', since: 50 });
    return { ...t, a, b };
  }

  it('cycles waiting panes from the one that has waited longest', () => {
    const t = snap();
    const s = t.mux.getSnapshot();
    expect(nextSurfaceInState(s, 'waiting', undefined)).toBe(t.a);
    expect(nextSurfaceInState(s, 'waiting', t.a)).toBe(t.sid);
    expect(nextSurfaceInState(s, 'waiting', t.sid)).toBe(t.a);
    expect(nextSurfaceInState(s, 'running', t.a)).toBe(t.b);
    expect(nextSurfaceInState(s, 'error', t.a)).toBeNull();
  });

  it('focusNextInState selects the pane, switching workspace', () => {
    const t = snap();
    expect(t.mux.getSnapshot().activeWorkspaceId).not.toBe(t.mux.getWorkspaceForSurface(t.a)!.id);
    expect(t.mux.focusNextInState('waiting')).toBe(t.a);
    expect(t.mux.getSnapshot().activeWorkspaceId).toBe(t.mux.getWorkspaceForSurface(t.a)!.id);
    expect(t.mux.focusNextInState('waiting')).toBe(t.sid);
  });

  it('Ctrl+Shift+J is Jump to Waiting, and Ctrl+Shift+U stays Jump to Unread', () => {
    const map = buildShortcutMap();
    expect(map.get('ctrl+shift+j')?.action).toBe('jump-waiting');
    expect(map.get('ctrl+shift+u')?.action).toBe('jump-unread');
    expect(shortcutHint('jump-waiting')).toBe('Ctrl+Shift+J');
  });
});

describe('B3: an OSC notification or BEL from an agent pane alerts once', () => {
  function wired() {
    const t = setup();
    const tracker = new PaneStateTracker({ readScreen: async () => '', now: t.now });
    wireAgentStates(t.mux, tracker, t.monitor);
    const osc = vi.fn();
    const deps = {
      mux: t.mux,
      tracker,
      windowFocused: () => false,
      toast: (title: string, body: string, surfaceId: string) => osc(title, body, surfaceId),
    };
    // An agent runs in the pane (found by its command name), with no report of its own.
    tracker.shell(t.sid, { phase: 'running', command: 'claude' });
    const ws = t.mux.getSnapshot().workspaces.find((w) => w.id !== t.other.id)!;
    return { ...t, tracker, deps, osc, wsId: ws.id };
  }

  it('OSC 9 while unfocused: one drawer entry and one toast, and the pane waits', () => {
    const t = wired();
    handleTerminalNotify(t.deps, t.sid, t.wsId, { title: 'Claude', body: 'Claude needs your permission' });
    const items = t.mux.getSnapshot().notifications.filter((n) => n.surfaceId === t.sid);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'Claude', body: 'Claude needs your permission' });
    expect(t.osc.mock.calls.length + t.toast.mock.calls.length).toBe(1);
    expect((t.mux.getSurface(t.sid) as { agent?: AgentStatus }).agent?.state).toBe('waiting');
    expect(t.win.flashFrame).toHaveBeenCalledWith(true);
  });

  it('BEL that adds a bell notification is not alerted a second time', () => {
    const t = wired();
    t.mux.updateSettings({ bellTriggersNotification: true });
    handleTerminalBell(t.deps, t.sid, t.wsId);
    expect(t.mux.getSnapshot().notifications.filter((n) => n.surfaceId === t.sid)).toHaveLength(1);
    expect((t.mux.getSurface(t.sid) as { agent?: AgentStatus }).agent?.state).toBe('waiting');
  });
});
