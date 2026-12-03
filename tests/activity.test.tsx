// @vitest-environment happy-dom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }));

import { ActivityLog, formatActivityText, activityRows, formatDuration, type ActivityEntry } from '../src/shared/activity';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { wireActivity } from '../electron/main/activityLog';
import { ActivityPanel } from '../src/renderer/components/ActivityPanel';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { DEFAULT_SETTINGS } from '../src/shared/themes';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-activity-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const T0 = new Date(2026, 11, 4, 9, 0, 0).getTime();

describe('E9: the activity log', () => {
  it('keeps state changes (not repeats), exits and notifications per pane, newest last, capped', () => {
    const log = new ActivityLog(5);
    log.state('s', { state: 'running', agentName: 'claude' }, T0);
    log.state('s', { state: 'running', agentName: 'claude' }, T0 + 1000);
    log.state('s', { state: 'waiting', message: 'apply edit?' }, T0 + 120_000);
    log.notification('s', { title: 'Claude Code', body: 'Needs your input', level: 'info' }, T0 + 121_000);
    log.state('s', { state: 'error', message: 'npm test failed' }, T0 + 200_000);
    log.exit('s', 1, T0 + 210_000);
    expect(log.get('s').map((e) => e.kind)).toEqual(['state', 'state', 'notification', 'state', 'exit']);
    log.state('s', { state: 'idle' }, T0 + 220_000);
    expect(log.get('s')).toHaveLength(5);
    expect(log.get('other')).toEqual([]);
    log.forget('s');
    expect(log.get('s')).toEqual([]);
  });

  it('is fed by the host: agent states, exits and notifications from the mux', () => {
    const m = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 's-'))), [], 'sock');
    const ws = m.getActiveWorkspace();
    const sid = (ws.root as { activeSurfaceId: string }).activeSurfaceId;
    const log = new ActivityLog();
    const off = wireActivity(m, log, () => T0);
    m.setSurfaceAgent(sid, { state: 'running', source: 'process', agentName: 'claude', since: T0 });
    m.setSurfaceAgent(sid, { state: 'running', source: 'quiet', agentName: 'claude', since: T0 });
    m.setSurfaceAgent(sid, { state: 'waiting', source: 'prompt', message: 'apply edit?', agentName: 'claude', since: T0 });
    m.addNotification({ workspaceId: ws.id, surfaceId: sid, title: 'Build', body: 'done', level: 'success' });
    m.setSurfaceAgent(sid, { state: 'idle', source: 'process', agentName: 'claude', since: T0, exit: { code: 0, at: T0 } });
    expect(log.get(sid).map((e) => (e.kind === 'state' ? e.state : e.kind))).toEqual(['running', 'waiting', 'notification', 'exit']);
    off();
  });
});

describe('E9: showing and exporting it', () => {
  const entries: ActivityEntry[] = [
    { kind: 'state', at: T0, state: 'running', agentName: 'claude' },
    { kind: 'state', at: T0 + 125_000, state: 'waiting', message: 'apply edit?' },
    { kind: 'notification', at: T0 + 126_000, title: 'Claude Code', body: 'Needs your input', level: 'info' },
    { kind: 'state', at: T0 + 245_000, state: 'error', message: 'npm test failed' },
  ];

  it('gives each state how long it lasted (the last one until now)', () => {
    expect(formatDuration(5_000)).toBe('5s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_725_000)).toBe('1h 2m');
    const rows = activityRows(entries, T0 + 305_000);
    expect(rows.map((r) => r.text)).toEqual(['running · 2m 5s', 'waiting · 2m: apply edit?', 'Claude Code: Needs your input', 'error · 1m: npm test failed']);
  });

  it('exports as text with times', () => {
    const text = formatActivityText('api-refactor (claude)', entries, T0 + 305_000);
    expect(text.split('\n')[0]).toBe('Activity: api-refactor (claude)');
    expect(text).toContain('09:00:00  running · 2m 5s');
    expect(text).toContain('09:02:05  waiting · 2m: apply edit?');
    expect(text).toContain('09:04:05  error · 1m: npm test failed');
  });
});

const api = {
  activityGet: vi.fn(async (): Promise<ActivityEntry[]> => [
    { kind: 'state', at: Date.now() - 130_000, state: 'running', agentName: 'claude' },
    { kind: 'state', at: Date.now() - 10_000, state: 'waiting', message: 'apply edit?' },
  ]),
  saveText: vi.fn(async (): Promise<string | null> => 'D:\\out\\activity.txt'),
};
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});
let root: Root | null = null;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('E9: the activity panel', () => {
  it('lists the pane activity and exports it to a text file', async () => {
    useMuxStore.setState({
      activitySurfaceId: 's1',
      notice: null,
      snapshot: {
        workspaces: [{ id: 'w', title: 'api-refactor', color: '#fff', cwd: 'D:\\x', root: { kind: 'pane', id: 'p', surfaceIds: ['s1'], activeSurfaceId: 's1' }, focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 }],
        surfaces: { s1: { id: 's1', type: 'terminal', title: 'x · pwsh', cwd: 'D:\\x', createdAt: 0, agent: { state: 'waiting', source: 'prompt', agentName: 'claude', since: 0 } } },
        activeWorkspaceId: 'w', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
      },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<ActivityPanel />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(api.activityGet).toHaveBeenCalledWith('s1');
    expect(host.textContent).toContain('api-refactor');
    expect(host.textContent).toContain('running · 2m');
    expect(host.textContent).toContain('apply edit?');
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Export'))!.click());
    expect(api.saveText).toHaveBeenCalledWith(expect.stringMatching(/activity.*\.txt$/), expect.stringContaining('Activity: api-refactor'));
    expect(useMuxStore.getState().notice?.text).toContain('D:\\out\\activity.txt');
  });
});

import { defaultSavePath } from '../electron/main/saveText';

describe('E9: where Export suggests saving', () => {
  it('Downloads, or the home folder when Windows has no Downloads folder for this user, else just the name', () => {
    const paths: Record<string, string> = { downloads: 'C:\\Users\\a\\Downloads', home: 'C:\\Users\\a' };
    const getPath = (name: string) => {
      if (!(name in paths)) throw new Error(`Failed to get '${name}' path`);
      return paths[name];
    };
    expect(defaultSavePath(getPath, 'x-activity.txt')).toBe(path.join('C:\\Users\\a\\Downloads', 'x-activity.txt'));
    delete paths.downloads;
    expect(defaultSavePath(getPath, '..\\..\\evil.txt')).toBe(path.join('C:\\Users\\a', 'evil.txt'));
    delete paths.home;
    expect(defaultSavePath(getPath, 'x.txt')).toBe('x.txt');
  });
});
