import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-searchfix-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { lastContentRow, logicalLines, type BufferLike } from '../src/shared/bufferText';
import { searchLines } from '../src/shared/searchAll';
import { searchPanes } from '../electron/main/searchPanes';
import { ScreenModel } from '../electron/main/screenModel';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { collectPanes } from '../src/shared/splitTree';
import type { MuxStateSnapshot, TerminalSurface, Workspace } from '../src/shared/types';

/** A stand-in xterm buffer: rows of [text as shown in cells, wrapped onto from the row above]. */
function fakeBuffer(rows: Array<[string, boolean?]>, cols = 10): BufferLike {
  return {
    length: rows.length,
    getLine: (y) => {
      const r = rows[y];
      if (!r) return undefined;
      const cells = r[0].padEnd(cols, ' ');
      return { isWrapped: Boolean(r[1]), translateToString: (trim?: boolean) => (trim ? cells.replace(/\s+$/, '') : cells) };
    },
  };
}

describe('E5 review: logical lines are built the same way in the host and the renderer', () => {
  it('a row that wraps keeps its trailing spaces; only the last row of a line is trimmed', () => {
    const buf = fakeBuffer([['one'], ['abcdefgh  '], ['ij', true], ['', false], ['two']]);
    const lines = logicalLines(buf, lastContentRow(buf, 0));
    expect(lines.map((l) => l.text)).toEqual(['one', 'abcdefgh  ij', '', 'two']);
    // Where each row of a logical line starts in its text (for selecting a match).
    expect(lines[1].rows).toEqual([{ y: 1, start: 0 }, { y: 2, start: 10 }]);
  });

  it('the last row counted is the cursor row, or a later one with text', () => {
    const buf = fakeBuffer([['a'], [''], ['b'], [''], ['']]);
    expect(lastContentRow(buf, 0)).toBe(2);
    expect(lastContentRow(buf, 4)).toBe(4);
  });

  it("the host's screen model keeps spaces at a wrap (xterm's own search sees them too)", async () => {
    const m = new ScreenModel({ cols: 10, rows: 5, scrollback: 100 });
    m.write('abcdefgh  ij\r\nnext');
    expect(await m.readScreen(10)).toBe('abcdefgh  ij\nnext');
    m.dispose();
  });
});

describe('E5 review: matches say where they are from the bottom, and what they matched', () => {
  it('lineFromEnd and the matched text, for the renderer to find and check', () => {
    const r = searchLines(['an error here', 'ok', 'ERROR again'], 'error');
    expect(r.matches.map((m) => [m.lineFromEnd, m.col, m.matchText])).toEqual([
      [0, 0, 'ERROR'],
      [2, 3, 'error'],
    ]);
  });
});

describe('E5 review: a slow regex never blocks the host', () => {
  const term = (id: string): TerminalSurface => ({ id, type: 'terminal', title: id, cwd: '', createdAt: 0 });
  const ws: Workspace = {
    id: 'w', title: 'w', color: '#fff', cwd: '',
    root: { kind: 'pane', id: 'p', surfaceIds: ['a'], activeSurfaceId: 'a' }, focusedPaneId: 'p', zoomedPaneId: null,
    statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  const snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'> = { workspaces: [ws], surfaces: { a: term('a') } };

  it('catastrophic backtracking is stopped after the time limit, while the event loop keeps running', async () => {
    const evil = `${'a'.repeat(40)}!`;
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    const started = Date.now();
    await expect(searchPanes(snapshot, async () => evil, '(a+)+$', { regex: true }, { timeoutMs: 600 })).rejects.toThrow(/too long/i);
    clearInterval(timer);
    expect(Date.now() - started).toBeLessThan(5000);
    // The host's event loop wasn't blocked meanwhile.
    expect(ticks).toBeGreaterThan(10);
  });

  it('regex results are the same as in-process ones; an invalid regex says so', async () => {
    const res = await searchPanes(snapshot, async () => 'error 1\nfine\nerror 22', 'error \\d+', { regex: true });
    expect(res[0].matches.map((m) => [m.matchText, m.lineFromEnd])).toEqual([
      ['error 22', 0],
      ['error 1', 2],
    ]);
    await expect(searchPanes(snapshot, async () => 'x', 'foo(', { regex: true })).rejects.toThrow(/regular expression/i);
  });

  it('a newer search cancels one still running', async () => {
    const evil = `${'a'.repeat(40)}!`;
    const slow = searchPanes(snapshot, async () => evil, '(a+)+$', { regex: true }, { timeoutMs: 10000 });
    const fast = searchPanes(snapshot, async () => 'hit', 'hit', { regex: true });
    await expect(slow).rejects.toThrow(/cancel|newer/i);
    expect((await fast)[0].total).toBe(1);
  });
});

describe('E5 review: jumping to a pane hidden by a zoomed one', () => {
  it('selecting a surface in another pane of a zoomed workspace un-zooms it', () => {
    const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
    const ws = mux.getActiveWorkspace();
    const first = collectPanes(ws.root)[0];
    const split = mux.splitWorkspacePane({ orientation: 'right' })!;
    mux.toggleZoomPane(ws.id, first.id);
    expect(mux.getWorkspace(ws.id)!.zoomedPaneId).toBe(first.id);
    // The zoomed pane's own tab: stays zoomed.
    mux.selectSurface(first.activeSurfaceId);
    expect(mux.getWorkspace(ws.id)!.zoomedPaneId).toBe(first.id);
    mux.selectSurface(split.surface.id);
    expect(mux.getWorkspace(ws.id)!.zoomedPaneId).toBeNull();
  });
});
