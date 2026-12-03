import { beforeAll, describe, expect, it, vi } from 'vitest';
import { editorLabel, findFileLinks, resolveLinkPath } from '../src/shared/fileLinks';
import { ELECTRON_LOCAL_CHANNELS } from '../electron/main/hostBridge';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import type { AppSettings, TerminalSurface, ThemePalette } from '../src/shared/types';

const paths = (text: string) => findFileLinks(text).map((l) => [l.path, l.line, l.col ?? null, text.slice(l.start, l.end)]);

describe('E6: file paths with line numbers', () => {
  it('relative, absolute (both slashes) and ./ paths with :line[:col]', () => {
    expect(paths('src/a.ts:42:7 - error')).toEqual([['src/a.ts', 42, 7, 'src/a.ts:42:7']]);
    expect(paths('  at D:\\code\\app\\src\\b.ts:10')).toEqual([['D:\\code\\app\\src\\b.ts', 10, null, 'D:\\code\\app\\src\\b.ts:10']]);
    expect(paths('C:/x/y.js:3:1 and ./lib/x.py:12')).toEqual([
      ['C:/x/y.js', 3, 1, 'C:/x/y.js:3:1'],
      ['./lib/x.py', 12, null, './lib/x.py:12'],
    ]);
  });

  it("TypeScript's file(line,col) and stack traces in parentheses", () => {
    expect(paths('src/a.ts(12,5): error TS2322')).toEqual([['src/a.ts', 12, 5, 'src/a.ts(12,5)']]);
    expect(paths('    at Object.<anonymous> (D:\\a\\b.js:5:10)')).toEqual([['D:\\a\\b.js', 5, 10, 'D:\\a\\b.js:5:10']]);
  });

  it('not URLs, times, versions or paths without a line number', () => {
    expect(paths('Local: http://localhost:5173/ ready')).toEqual([]);
    expect(paths('at 12:30:45 v1.2.3:4 see README.md')).toEqual([]);
    expect(paths('https://github.com/o/r/blob/main/src/a.ts:12')).toEqual([]);
  });

  it("relative paths resolve against the pane's folder", () => {
    expect(resolveLinkPath('src/a.ts', 'D:\\code\\app')).toBe('D:\\code\\app\\src\\a.ts');
    expect(resolveLinkPath('./lib/../x.py', 'D:\\code\\app\\')).toBe('D:\\code\\app\\x.py');
    expect(resolveLinkPath('D:\\abs\\b.ts', 'C:\\elsewhere')).toBe('D:\\abs\\b.ts');
    expect(resolveLinkPath('C:/x/y.js', 'D:\\a')).toBe('C:\\x\\y.js');
  });

  it("the pane menu names the editor from Settings", () => {
    expect(editorLabel('code')).toBe('VS Code');
    expect(editorLabel('"C:\\Program Files\\Cursor\\cursor.exe"')).toBe('Cursor');
    expect(editorLabel('notepad++')).toBe('notepad++');
  });

  it('Open Folder in File Explorer is an Electron channel with a checked argument', () => {
    expect(ELECTRON_LOCAL_CHANNELS).toContain('sys:open-path' as never);
    expect(IPC_SCHEMAS['sys:open-path']).toBeDefined();
    expect(validateIpcArgs('sys:open-path', ['D:\\code'])).toBe(true);
  });
});

// The registry with a stand-in xterm that records its link provider.
interface Provider {
  provideLinks(y: number, cb: (links: Array<{ text: string; range: { start: { x: number }; end: { x: number } }; activate: (e: { ctrlKey: boolean; metaKey: boolean }, text: string) => void }> | undefined) => void): void;
}
let provider: Provider | null = null;
let lineText = '';
class FakeTerminal {
  options: Record<string, unknown> = {};
  unicode = { activeVersion: '' };
  buffer = { active: { getLine: () => ({ translateToString: () => lineText }) } };
  loadAddon() {}
  attachCustomKeyEventHandler() {}
  registerLinkProvider(p: Provider) {
    provider = p;
    return { dispose() {} };
  }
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

describe('E6: Ctrl+click in a terminal', () => {
  let registry: typeof import('../src/renderer/services/terminalRegistry').terminalRegistry;
  beforeAll(async () => {
    vi.stubGlobal('window', { unimux: { onPtyData: vi.fn(), onPtyExit: vi.fn(), onPtyReset: vi.fn() } });
    vi.stubGlobal('document', { createElement: () => ({ className: '', remove() {} }) });
    ({ terminalRegistry: registry } = await import('../src/renderer/services/terminalRegistry'));
  });

  it('underlines file:line links and opens them only with Ctrl held', () => {
    const opened: Array<[string, string, number, number | undefined]> = [];
    registry.setFileLinkHandler((surfaceId, link) => opened.push([surfaceId, link.path, link.line, link.col]));
    const surface: TerminalSurface = { id: 'surf_links', type: 'terminal', title: 't', cwd: 'D:\\app', createdAt: 0 };
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    lineText = 'error in src/a.ts:42:7 here';
    let links: Parameters<Parameters<Provider['provideLinks']>[1]>[0];
    provider!.provideLinks(1, (l) => (links = l));
    expect(links!.map((l) => [l.text, l.range.start.x, l.range.end.x])).toEqual([['src/a.ts:42:7', 10, 22]]);
    links![0].activate({ ctrlKey: false, metaKey: false }, links![0].text);
    expect(opened).toEqual([]);
    links![0].activate({ ctrlKey: true, metaKey: false }, links![0].text);
    expect(opened).toEqual([['surf_links', 'src/a.ts', 42, 7]]);
  });
});
