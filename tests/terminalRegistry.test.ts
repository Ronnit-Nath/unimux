import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildShortcutMap, matchAppShortcut, type KeyInput } from '../src/shared/shortcuts';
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
  keyHandler: ((ev: KeyboardEvent) => boolean) | null = null;
  loadAddon() {}
  attachCustomKeyEventHandler(handler: (ev: KeyboardEvent) => boolean) {
    this.keyHandler = handler;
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

describe('terminal key handler', () => {
  /** Every key/modifier combination worth checking: letters, digits, punctuation, Tab, arrows. */
  function allInputs(): KeyInput[] {
    const keys: Array<{ key: string; shiftedKey: string; code: string }> = [];
    for (const c of 'abcdefghijklmnopqrstuvwxyz') keys.push({ key: c, shiftedKey: c.toUpperCase(), code: `Key${c.toUpperCase()}` });
    const shiftedDigits = ')!@#$%^&*(';
    for (let d = 0; d <= 9; d++) keys.push({ key: String(d), shiftedKey: shiftedDigits[d], code: `Digit${d}` });
    const punct: Array<[string, string, string]> = [
      ['[', '{', 'BracketLeft'], [']', '}', 'BracketRight'], [',', '<', 'Comma'], ['.', '>', 'Period'],
      ['/', '?', 'Slash'], ['=', '+', 'Equal'], ['-', '_', 'Minus'], [';', ':', 'Semicolon'],
      ["'", '"', 'Quote'], ['`', '~', 'Backquote'], ['\\', '|', 'Backslash'],
    ];
    for (const [key, shiftedKey, code] of punct) keys.push({ key, shiftedKey, code });
    for (const k of ['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape']) {
      keys.push({ key: k, shiftedKey: k, code: k });
    }
    const mods = [
      { ctrl: true, shift: false, alt: false },
      { ctrl: true, shift: true, alt: false },
      { ctrl: false, shift: false, alt: true },
      { ctrl: false, shift: true, alt: true },
      { ctrl: true, shift: false, alt: true },
    ];
    return mods.flatMap((m) => keys.map((k) => ({ ...m, key: m.shift ? k.shiftedKey : k.key, code: k.code })));
  }

  function keydown(input: KeyInput): KeyboardEvent {
    return {
      type: 'keydown',
      key: input.key,
      code: input.code,
      ctrlKey: input.ctrl,
      shiftKey: input.shift,
      altKey: input.alt,
      metaKey: Boolean(input.meta),
    } as KeyboardEvent;
  }

  it('skips exactly the keys main intercepts as app shortcuts, so no key is half of each', () => {
    const surface: TerminalSurface = { id: 'surf_keys', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, 'ws_1', 'pane_1', {} as AppSettings, { terminal: {} } as ThemePalette);
    const handler = terminals.at(-1)!.keyHandler!;
    const map = buildShortcutMap();

    const mismatches: string[] = [];
    for (const input of allInputs()) {
      // Terminal-local copy/paste are handled by xterm itself, not main.
      if (input.ctrl && input.shift && !input.alt && (input.code === 'KeyC' || input.code === 'KeyV')) continue;
      const mainIntercepts = matchAppShortcut(map, input) !== null;
      const xtermSkips = handler(keydown(input)) === false;
      if (mainIntercepts !== xtermSkips) {
        mismatches.push(`${input.ctrl ? 'Ctrl+' : ''}${input.alt ? 'Alt+' : ''}${input.shift ? 'Shift+' : ''}${input.code}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('follows rebound keys from settings: the old key reaches the terminal, the new one does not', () => {
    const surface: TerminalSurface = { id: 'surf_rebind', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, 'ws_1', 'pane_1', {} as AppSettings, { terminal: {} } as ThemePalette);
    const handler = terminals.at(-1)!.keyHandler!;
    const ctrlD = keydown({ key: 'd', code: 'KeyD', ctrl: true, shift: false, alt: false });
    const altShiftD = keydown({ key: 'D', code: 'KeyD', ctrl: false, shift: true, alt: true });

    expect(handler(ctrlD)).toBe(false);
    registry.updateSettingsAndTheme(
      { shortcuts: { 'split-right': ['Alt+Shift+D'] } } as unknown as AppSettings,
      { terminal: {} } as ThemePalette,
    );
    expect(handler(ctrlD)).toBe(true);
    expect(handler(altShiftD)).toBe(false);

    registry.updateSettingsAndTheme({ shortcuts: {} } as unknown as AppSettings, { terminal: {} } as ThemePalette);
    expect(handler(ctrlD)).toBe(false);
  });
});
