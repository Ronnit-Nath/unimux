import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppSettings, TerminalSurface, ThemePalette } from '../src/shared/types';

// Minimal xterm stand-ins: the registry runs in the renderer, but these tests run in Node.
const terminals: FakeTerminal[] = [];
class FakeTerminal {
  options: Record<string, unknown> = {};
  unicode = { activeVersion: '' };
  paste = vi.fn();
  write = vi.fn();
  writeln = vi.fn();
  constructor() {
    terminals.push(this);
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

const unimux = {
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  ptyWrite: vi.fn(),
  ptySpawn: vi.fn(async () => ({ pid: 1, cwd: '', shellName: 'sh', history: '' })),
};
const clipboardText = 'echo one\r\necho two\n';

let registry: typeof import('../src/renderer/services/terminalRegistry').terminalRegistry;

beforeAll(async () => {
  vi.stubGlobal('window', { unimux });
  vi.stubGlobal('document', { createElement: () => ({ className: '', remove() {} }) });
  vi.stubGlobal('navigator', { clipboard: { readText: async () => clipboardText, writeText: async () => {} } });
  ({ terminalRegistry: registry } = await import('../src/renderer/services/terminalRegistry'));
});

describe('terminal paste', () => {
  it('goes through xterm paste() so bracketed paste mode and newline handling apply', async () => {
    const surface: TerminalSurface = { id: 'surf_1', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, 'ws_1', 'pane_1', {} as AppSettings, { terminal: {} } as ThemePalette);
    const term = terminals.at(-1)!;

    await registry.pasteFromClipboard('surf_1');

    expect(term.paste).toHaveBeenCalledWith(clipboardText);
    // Raw clipboard text must never be written straight to the PTY: that skips the
    // \e[200~ ... \e[201~ wrapping, so each pasted line would run immediately.
    expect(unimux.ptyWrite).not.toHaveBeenCalledWith('surf_1', clipboardText);
  });

  it('ignores unknown surfaces', async () => {
    await expect(registry.pasteFromClipboard('surf_missing')).resolves.toBeUndefined();
    expect(unimux.ptyWrite).not.toHaveBeenCalled();
  });
});
