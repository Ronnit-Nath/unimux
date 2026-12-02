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
  reset = vi.fn();
  ctorOptions: Record<string, unknown>;
  constructor(opts: Record<string, unknown> = {}) {
    this.ctorOptions = opts;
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
  onPtyReset: vi.fn(),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  ptyAttach: vi.fn(async () => ({ replay: '', seq: 0, exited: false })),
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
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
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
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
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
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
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

describe('attaching to a PTY main already runs (A4)', () => {
  it('never spawns; writes the replay once, then only chunks newer than it, in order', async () => {
    let resolveAttach!: (v: { replay: string; seq: number; exited: boolean }) => void;
    unimux.ptyAttach.mockImplementationOnce(
      () => new Promise((resolve) => (resolveAttach = resolve)) as never,
    );
    const surface: TerminalSurface = { id: 'surf_attach', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    const term = terminals.at(-1)!;
    expect(unimux.ptyAttach).toHaveBeenLastCalledWith('surf_attach');
    expect(unimux).not.toHaveProperty('ptySpawn');

    const onData = unimux.onPtyData.mock.calls[0][0] as (sid: string, data: string, seq: number) => void;
    // Chunks that arrive while the replay is on its way: 4 and 5 are already in it, 6 isn't.
    onData('surf_attach', 'four', 4);
    onData('surf_attach', 'five', 5);
    onData('surf_attach', 'six', 6);
    expect(term.write).not.toHaveBeenCalled();

    resolveAttach({ replay: 'SCREEN', seq: 5, exited: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(term.write.mock.calls.map((c) => c[0])).toEqual(['SCREEN', 'six']);

    onData('surf_attach', 'five-again', 5); // late duplicate
    onData('surf_attach', 'seven', 7);
    expect(term.write.mock.calls.map((c) => c[0])).toEqual(['SCREEN', 'six', 'seven']);
  });
});

describe('the replay is written at the size the host laid it out at', () => {
  it('a fitted terminal takes the replay at the host size, then returns to its own', async () => {
    let resolveAttach!: (v: { replay: string; seq: number; exited: boolean; cols: number; rows: number }) => void;
    unimux.ptyAttach.mockImplementationOnce(() => new Promise((resolve) => (resolveAttach = resolve)) as never);
    const surface: TerminalSurface = { id: 'surf_sizes', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    const entry = registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    // Fitted to its pane before the replay came back; the host's screen is still 24 rows (C2
    // restore: the new shell started at 24 rows). Written at 35 rows, the viewport would start
    // 11 lines above ConPTY's, and its repaint for the new size would overwrite them.
    Object.assign(entry, { fitted: true });
    const term = terminals.at(-1)! as FakeTerminal & { cols: number; rows: number; resize: (c: number, r: number) => void };
    term.cols = 196;
    term.rows = 35;
    const log: string[] = [];
    term.write = vi.fn((d: string, cb?: () => void) => {
      log.push(`write ${d}`);
      cb?.();
    });
    term.resize = (c: number, r: number) => {
      log.push(`resize ${c}x${r}`);
      term.cols = c;
      term.rows = r;
    };
    resolveAttach({ replay: 'SCREEN', seq: 3, exited: false, cols: 196, rows: 24 });
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['resize 196x24', 'write SCREEN', 'resize 196x35']);
  });
});

describe('B4: a restarted pane starts over in the same terminal', () => {
  it('resets the terminal and re-attaches, so output from the new shell (seq from 1) shows', async () => {
    unimux.ptyAttach.mockImplementationOnce(async () => ({ replay: 'OLD', seq: 900, exited: true }));
    const surface: TerminalSurface = { id: 'surf_restart', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    const term = terminals.at(-1)!;
    await new Promise((r) => setTimeout(r, 0));
    expect(term.write.mock.calls.map((c) => c[0])).toEqual(['OLD']);

    const onReset = unimux.onPtyReset.mock.calls[0][0] as (sid: string) => void;
    const onData = unimux.onPtyData.mock.calls[0][0] as (sid: string, data: string, seq: number) => void;
    unimux.ptyAttach.mockImplementationOnce(async () => ({ replay: 'NEW', seq: 1, exited: false }));
    onReset('surf_restart');
    expect(term.reset).toHaveBeenCalled();
    onData('surf_restart', 'prompt', 2);
    await new Promise((r) => setTimeout(r, 0));
    expect(term.write.mock.calls.map((c) => c[0])).toEqual(['OLD', 'NEW', 'prompt']);
  });

  it('tells the new shell the size of the terminal it shows in (main starts it at 80x24)', () => {
    const surface: TerminalSurface = { id: 'surf_sized', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    const entry = registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    const term = terminals.at(-1)! as FakeTerminal & { cols: number; rows: number };
    term.cols = 160;
    term.rows = 45;
    // Fitted earlier: the old PTY already had this size, so fit() alone wouldn't send it again.
    Object.assign(entry, { opened: true, lastCols: 160, lastRows: 45 });
    unimux.ptyResize.mockClear();
    const onReset = unimux.onPtyReset.mock.calls[0][0] as (sid: string) => void;
    onReset('surf_sized');
    expect(unimux.ptyResize).toHaveBeenCalledWith('surf_sized', 160, 45);
  });
});

describe('ConPTY terminals', () => {
  it('create xterm with the ConPTY option the host reports, so a resize never loses lines', () => {
    registry.setWindowsPty({ backend: 'conpty', buildNumber: 26200 });
    const surface: TerminalSurface = { id: 'surf_conpty', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    registry.getOrCreate(surface, {} as AppSettings, { terminal: {} } as ThemePalette);
    expect(terminals.at(-1)!.ctorOptions.windowsPty).toEqual({ backend: 'conpty', buildNumber: 26200 });
  });
});
