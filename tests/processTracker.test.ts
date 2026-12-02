import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-proc-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import {
  ProcessSnapshotter,
  pickForeground,
  shouldPollProcessTree,
  type ProcessEntry,
} from '../electron/main/workspaceTracker';

const table: ProcessEntry[] = [
  { pid: 100, ppid: 1, name: 'pwsh.exe' },
  { pid: 101, ppid: 100, name: 'conhost.exe' },
  { pid: 102, ppid: 100, name: 'node.exe' },
  { pid: 103, ppid: 102, name: 'claude.exe' },
  { pid: 200, ppid: 1, name: 'bash.exe' },
];

describe('A4: foreground process', () => {
  it('is the deepest descendant of the shell, ignoring conhost', () => {
    expect(pickForeground(100, table)).toBe('claude');
  });
  it('is undefined while the shell itself is in front', () => {
    expect(pickForeground(200, table)).toBeUndefined();
    expect(pickForeground(999, table)).toBeUndefined();
  });
});

describe('A4: process-tree polling cadence', () => {
  it('polls every tick while any shell is running a command or has no integration', () => {
    expect(shouldPollProcessTree(['prompt', 'running'], 1)).toBe(true);
    expect(shouldPollProcessTree(['prompt', 'unknown'], 3)).toBe(true);
  });
  it('polls only occasionally while every shell sits at its prompt', () => {
    const ticks = Array.from({ length: 8 }, (_, i) => shouldPollProcessTree(['prompt', 'prompt'], i));
    expect(ticks.filter(Boolean).length).toBe(2);
    expect(shouldPollProcessTree(['prompt'], 0)).toBe(true);
  });
  it('does not poll when there are no terminals', () => {
    expect(shouldPollProcessTree([], 0)).toBe(false);
  });
});

describe('A4: metadata broadcasts', () => {
  it('only emits a state change when the metadata actually changed', () => {
    const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'test');
    const onChange = vi.fn();
    mux.on('changed', onChange);
    const meta = { ws_1: { ports: [3000], activeProcess: 'node' } };
    mux.setMetadata(meta);
    mux.setMetadata({ ws_1: { ports: [3000], activeProcess: 'node' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    mux.setMetadata({ ws_1: { ports: [3000, 5173], activeProcess: 'node' } });
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe.skipIf(process.platform !== 'win32')('A4: Windows process snapshotter', () => {
  const snap = new ProcessSnapshotter();
  afterAll(() => snap.dispose());

  it('lists processes with parent ids from one long-lived helper', async () => {
    const first = await snap.snapshot();
    const self = first.find((p) => p.pid === process.pid);
    expect(self).toBeDefined();
    expect(self!.ppid).toBe(process.ppid);
    expect(self!.name.toLowerCase()).toMatch(/node|vitest/);
    const helper = snap.helperPid;
    expect(helper).toBeGreaterThan(0);

    const second = await snap.snapshot();
    expect(second.length).toBeGreaterThan(10);
    expect(snap.helperPid).toBe(helper); // no new powershell.exe per poll
  }, 30000);
});
