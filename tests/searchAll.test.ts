import { beforeAll, describe, expect, it, vi } from 'vitest';
import { searchLines } from '../src/shared/searchAll';
import { searchPanes } from '../electron/main/searchPanes';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import { getShortcutDef } from '../src/shared/shortcuts';
import type { AppSettings, MuxStateSnapshot, Surface, TerminalSurface, ThemePalette, Workspace } from '../src/shared/types';

describe('E5: matching lines', () => {
  const lines = ['npm test', 'FAIL src/a.test.ts', '  expected 2, got 3', 'Tests: 1 failed', 'npm test', 'PASS src/a.test.ts'];

  it('ignores case by default; newest first, each with its place counted from the bottom', () => {
    const r = searchLines(lines, 'a.test');
    expect(r.total).toBe(2);
    expect(r.matches.map((m) => [m.line, m.col, m.fromEnd, m.text])).toEqual([
      [5, 9, 0, 'PASS src/a.test.ts'],
      [1, 9, 1, 'FAIL src/a.test.ts'],
    ]);
    expect(searchLines(lines, 'fail').total).toBe(2);
    // Only "failed" has a lowercase "fail".
    expect(searchLines(lines, 'fail', { caseSensitive: true }).total).toBe(1);
    expect(searchLines(lines, 'Fail', { caseSensitive: true }).total).toBe(0);
  });

  it('every match on a line counts, and regexes work (an invalid one says so)', () => {
    expect(searchLines(['a b a', 'b'], 'a').matches.map((m) => [m.line, m.col, m.fromEnd])).toEqual([
      [0, 4, 0],
      [0, 0, 1],
    ]);
    expect(searchLines(lines, 'expected \\d+', { regex: true }).matches[0]).toMatchObject({ line: 2, col: 2, length: 10 });
    expect(() => searchLines(lines, '(', { regex: true })).toThrow(/regular expression/i);
    expect(searchLines(lines, '').total).toBe(0);
  });

  it('keeps at most `max` (the newest) and long lines show an excerpt around the match', () => {
    const many = Array.from({ length: 100 }, (_, i) => `line ${i} hit`);
    const r = searchLines(many, 'hit', {}, 10);
    expect(r.total).toBe(100);
    expect(r.matches).toHaveLength(10);
    expect(r.matches[0].line).toBe(99);
    const long = `${'x'.repeat(500)}NEEDLE${'y'.repeat(500)}`;
    const m = searchLines([long], 'needle').matches[0];
    expect(m.text.length).toBeLessThanOrEqual(102);
    expect(m.text.slice(m.excerptCol, m.excerptCol + 6)).toBe('NEEDLE');
    // Near the start, even for a match close to the end of a long line.
    expect(m.excerptCol).toBeLessThanOrEqual(25);
    const nearEnd = searchLines([`${'x'.repeat(190)}NEEDLE${'y'.repeat(4)}`], 'needle').matches[0];
    expect(nearEnd.excerptCol).toBeLessThanOrEqual(25);
    expect(nearEnd.text.slice(nearEnd.excerptCol, nearEnd.excerptCol + 6)).toBe('NEEDLE');
  });
});

describe('E5: every pane in every workspace', () => {
  const term = (id: string, title: string): TerminalSurface => ({ id, type: 'terminal', title, cwd: '', createdAt: 0 });
  const ws = (id: string, surfaceIds: string[]): Workspace => ({
    id, title: id, color: '#fff', cwd: '',
    root: { kind: 'split', id: `sp_${id}`, direction: 'horizontal', ratio: 0.5,
      first: { kind: 'pane', id: `p1_${id}`, surfaceIds: [surfaceIds[0]], activeSurfaceId: surfaceIds[0] },
      second: { kind: 'pane', id: `p2_${id}`, surfaceIds: surfaceIds.slice(1), activeSurfaceId: surfaceIds[1] } },
    focusedPaneId: `p1_${id}`, zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  });
  const snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'> = {
    workspaces: [ws('w1', ['a', 'b']), ws('w2', ['c', 'web'])],
    surfaces: {
      a: term('a', 'api'),
      b: term('b', 'tests'),
      c: term('c', 'agent'),
      web: { id: 'web', type: 'browser', title: 'web', url: 'http://x', createdAt: 0 } as Surface,
    },
  };
  const screens: Record<string, string> = { a: 'listening on 3000\nerror: EADDRINUSE', b: 'all good', c: 'Error: boom\nerror again' };

  it('searches every terminal (not browsers), grouped by pane in layout order', async () => {
    const read = vi.fn(async (sid: string) => screens[sid] ?? '');
    const res = await searchPanes(snapshot, read, 'error', {});
    expect(read.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
    expect(res.map((r) => [r.workspaceId, r.paneId, r.surfaceId, r.total])).toEqual([
      ['w1', 'p1_w1', 'a', 1],
      ['w2', 'p1_w2', 'c', 2],
    ]);
  });

  it('is a host method, and Ctrl+Shift+G opens it', () => {
    expect(HOST_METHOD_NAMES).toContain('search:all');
    expect(IPC_SCHEMAS['search:all']).toBeDefined();
    expect(validateIpcArgs('search:all', ['err', { caseSensitive: true, regex: false }])).toBe(true);
    expect(validateIpcArgs('search:all', ['err', { evil: 1 }])).toBe(false);
    expect(getShortcutDef('search-all')).toMatchObject({ defaults: ['Ctrl+Shift+G'], scope: 'app' });
  });
});

// Jumping: the renderer finds the host's line in its own buffer by its place from the bottom
// and its exact text, then selects the match. xterm's search isn't used (its regex rules and
// wrap-around differ from the host's).
let rows: string[] = [];
const select = vi.fn();
const scrollToLine = vi.fn();
class FakeTerminal {
  options: Record<string, unknown> = {};
  unicode = { activeVersion: '' };
  rows = 5;
  cols = 40;
  select = select;
  scrollToLine = scrollToLine;
  clearSelection = vi.fn();
  write = (_d: string, cb?: () => void) => cb?.();
  get buffer() {
    return {
      active: {
        length: rows.length,
        baseY: Math.max(0, rows.length - 5),
        cursorY: Math.min(rows.length, 5) - 1,
        getLine: (y: number) =>
          rows[y] === undefined ? undefined : { isWrapped: false, translateToString: () => rows[y] },
      },
    };
  }
  loadAddon() {}
  attachCustomKeyEventHandler() {}
  onSelectionChange() {}
  onData() {}
}
class FakeAddon {}
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: FakeAddon }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: FakeAddon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: FakeAddon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: FakeAddon }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: FakeAddon }));

describe('E5: Enter jumps to the line', () => {
  let registry: typeof import('../src/renderer/services/terminalRegistry').terminalRegistry;
  beforeAll(async () => {
    vi.stubGlobal('window', {
      unimux: { onPtyData: vi.fn(), onPtyExit: vi.fn(), onPtyReset: vi.fn(), ptyAttach: vi.fn(async () => ({ replay: '', seq: 0, exited: false })) },
    });
    vi.stubGlobal('document', { createElement: () => ({ className: '', remove() {} }) });
    ({ terminalRegistry: registry } = await import('../src/renderer/services/terminalRegistry'));
    registry.getOrCreate({ id: 's1', type: 'terminal', title: 't', cwd: '', createdAt: 0 }, {} as AppSettings, { terminal: {} } as ThemePalette);
  });

  const target = { lineFromEnd: 3, col: 6, matchText: 'error', lineText: 'build error one' };

  it('selects the match on the line with the same place from the bottom', () => {
    rows = ['$ build', 'build error one', 'filler', 'error two', '$'];
    select.mockClear();
    expect(registry.revealMatch('s1', target)).toBe(true);
    expect(select).toHaveBeenCalledWith(6, 1, 5);
    expect(scrollToLine).toHaveBeenCalled();
  });

  it('still finds it after new output pushed it up', () => {
    rows = ['$ build', 'build error one', 'filler', 'error two', '$ npm test', 'ok', '$'];
    select.mockClear();
    expect(registry.revealMatch('s1', target)).toBe(true);
    expect(select).toHaveBeenCalledWith(6, 1, 5);
  });

  it('says no when the line is gone (Clear Scrollback, a shorter scrollback), instead of picking another match', () => {
    rows = ['error two', '$'];
    select.mockClear();
    expect(registry.revealMatch('s1', target)).toBe(false);
    expect(select).not.toHaveBeenCalled();
    expect(registry.revealMatch('missing', target)).toBe(false);
  });

  it('waits until a terminal has attached and replayed before a jump', async () => {
    expect(await registry.whenReady('s1', 500)).toBe(true);
    expect(await registry.whenReady('never-mounted', 100)).toBe(false);
  });
});
