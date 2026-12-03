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

// Jumping: the renderer's own xterm search, going back from the bottom.
const findPrevious = vi.fn(() => true);
class FakeTerminal {
  options: Record<string, unknown> = {};
  unicode = { activeVersion: '' };
  scrollToBottom = vi.fn();
  clearSelection = vi.fn();
  loadAddon() {}
  attachCustomKeyEventHandler() {}
  onSelectionChange() {}
  onData() {}
}
class FakeSearch {
  findPrevious = findPrevious;
  findNext = vi.fn();
  clearDecorations = vi.fn();
}
class FakeAddon {}
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: FakeAddon }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: FakeSearch }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: FakeAddon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: FakeAddon }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: FakeAddon }));

describe('E5: Enter jumps to the line', () => {
  let registry: typeof import('../src/renderer/services/terminalRegistry').terminalRegistry;
  beforeAll(async () => {
    vi.stubGlobal('window', { unimux: { onPtyData: vi.fn(), onPtyExit: vi.fn(), onPtyReset: vi.fn() } });
    vi.stubGlobal('document', { createElement: () => ({ className: '', remove() {} }) });
    ({ terminalRegistry: registry } = await import('../src/renderer/services/terminalRegistry'));
  });

  it('starts at the bottom and goes back to the match with the same count from the bottom', () => {
    registry.getOrCreate({ id: 's1', type: 'terminal', title: 't', cwd: '', createdAt: 0 }, {} as AppSettings, { terminal: {} } as ThemePalette);
    expect(registry.revealMatch('s1', 'error', { caseSensitive: false, regex: false }, 2)).toBe(true);
    expect(findPrevious).toHaveBeenCalledTimes(3);
    expect(findPrevious).toHaveBeenLastCalledWith('error', expect.objectContaining({ caseSensitive: false, regex: false }));
    expect(registry.revealMatch('missing', 'error', {}, 0)).toBe(false);
  });
});
