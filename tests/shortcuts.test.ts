import { describe, expect, it } from 'vitest';
import {
  SHORTCUT_DEFS,
  buildShortcutMap,
  findConflicts,
  formatChord,
  matchAppShortcut,
  matchShortcut,
  parseAccelerator,
  type KeyInput,
} from '../src/shared/shortcuts';

/** Build the key event a US keyboard produces for a chord like "Ctrl+Shift+]". */
function press(accel: string): KeyInput {
  const parts = accel.split('+');
  const rawKey = parts.pop()!;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const shift = mods.has('shift');
  const shifted: Record<string, string> = {
    ']': '}', '[': '{', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%',
    '6': '^', '7': '&', '8': '*', '9': '(', '0': ')', '=': '+', '-': '_', ',': '<', '/': '?',
  };
  const codes: Record<string, string> = {
    ']': 'BracketRight', '[': 'BracketLeft', '=': 'Equal', '-': 'Minus', ',': 'Comma', '/': 'Slash',
    Tab: 'Tab', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
  };
  let key = rawKey;
  let code = codes[rawKey];
  if (/^[A-Z]$/i.test(rawKey)) {
    key = shift ? rawKey.toUpperCase() : rawKey.toLowerCase();
    code = `Key${rawKey.toUpperCase()}`;
  } else if (/^\d$/.test(rawKey)) {
    code = `Digit${rawKey}`;
    if (shift) key = shifted[rawKey];
  } else if (shift && shifted[rawKey]) {
    key = shifted[rawKey];
  }
  return { key, code, ctrl: mods.has('ctrl'), shift, alt: mods.has('alt') };
}

// The app's current bindings. These must not change (decision: keep current shortcuts).
const CURRENT: Array<[string, string]> = [
  ['Ctrl+B', 'toggle-sidebar'],
  ['Ctrl+Shift+P', 'command-palette'],
  ['Ctrl+K', 'command-palette'],
  ['Ctrl+Shift+U', 'jump-unread'],
  ['Ctrl+Shift+I', 'toggle-notifications'],
  ['Ctrl+Shift+Z', 'toggle-zoom'],
  ['Ctrl+Shift+F', 'find-in-terminal'],
  ['Ctrl+D', 'split-right'],
  ['Ctrl+Shift+D', 'split-down'],
  ['Ctrl+N', 'new-workspace'],
  ['Ctrl+T', 'new-surface'],
  ['Ctrl+Shift+B', 'new-browser'],
  ['Ctrl+W', 'close-surface'],
  ['Ctrl+,', 'open-settings'],
  ['Ctrl+/', 'open-shortcuts'],
  ['Ctrl+Tab', 'next-surface'],
  ['Ctrl+Shift+Tab', 'prev-surface'],
  ['Ctrl+Shift+]', 'next-workspace'],
  ['Ctrl+Shift+[', 'prev-workspace'],
  ['Ctrl+=', 'zoom-in'],
  ['Ctrl+-', 'zoom-out'],
  ['Ctrl+0', 'zoom-reset'],
  ...Array.from({ length: 9 }, (_, i): [string, string] => [`Ctrl+${i + 1}`, `workspace-${i + 1}`]),
  ['Alt+ArrowLeft', 'focus-left'],
  ['Alt+ArrowRight', 'focus-right'],
  ['Alt+ArrowUp', 'focus-up'],
  ['Alt+ArrowDown', 'focus-down'],
];

describe('shared shortcut map', () => {
  const map = buildShortcutMap();

  it.each(CURRENT)('%s still triggers %s', (accel, action) => {
    expect(matchAppShortcut(map, press(accel))?.action).toBe(action);
  });

  it('Ctrl+Shift+] / [ match even though Shift turns the key into } / {', () => {
    expect(press('Ctrl+Shift+]').key).toBe('}');
    expect(matchAppShortcut(map, press('Ctrl+Shift+]'))?.action).toBe('next-workspace');
    expect(matchAppShortcut(map, press('Ctrl+Shift+['))?.action).toBe('prev-workspace');
  });

  it('Ctrl+Shift+K clears scrollback (it used to be swallowed with no action)', () => {
    expect(matchAppShortcut(map, press('Ctrl+Shift+K'))?.action).toBe('clear-scrollback');
  });

  it('copy and paste are terminal-local: main does not intercept them', () => {
    expect(matchAppShortcut(map, press('Ctrl+Shift+C'))).toBeNull();
    expect(matchAppShortcut(map, press('Ctrl+Shift+V'))).toBeNull();
    expect(matchShortcut(map, press('Ctrl+Shift+C'))?.action).toBe('copy');
    expect(matchShortcut(map, press('Ctrl+Shift+V'))?.action).toBe('paste');
  });

  it('leaves ordinary terminal keys alone', () => {
    for (const accel of ['Ctrl+C', 'Ctrl+V', 'Ctrl+A', 'Ctrl+E', 'Ctrl+R', 'Ctrl+L', 'Ctrl+Z', 'Ctrl+Shift+X', 'Alt+B', 'Alt+F']) {
      expect(matchShortcut(map, press(accel)), accel).toBeNull();
    }
    expect(matchShortcut(map, { key: 'd', code: 'KeyD', ctrl: false, shift: false, alt: false })).toBeNull();
  });

  it('treats Cmd/Meta like Ctrl', () => {
    const input = { ...press('Ctrl+D'), ctrl: false, meta: true };
    expect(matchAppShortcut(map, input)?.action).toBe('split-right');
  });

  it('matches letters by the typed key (layout aware) and falls back to the physical key', () => {
    // AZERTY: the physical Q key types "a".
    expect(matchShortcut(map, { key: 'a', code: 'KeyQ', ctrl: true, shift: false, alt: false })).toBeNull();
    expect(matchShortcut(map, { key: 'w', code: 'KeyZ', ctrl: true, shift: false, alt: false })?.action).toBe(
      'close-surface',
    );
    // Non-Latin layout: Cyrillic "в" on the physical D key.
    expect(matchShortcut(map, { key: 'в', code: 'KeyD', ctrl: true, shift: false, alt: false })?.action).toBe(
      'split-right',
    );
  });

  it('has no clashes in the default map', () => {
    expect(findConflicts()).toEqual([]);
  });

  it('every default accelerator parses, and every action has a label and group', () => {
    for (const def of SHORTCUT_DEFS) {
      expect(def.label, def.action).toBeTruthy();
      expect(def.group, def.action).toBeTruthy();
      for (const accel of def.defaults) {
        expect(parseAccelerator(accel), `${def.action}: ${accel}`).not.toBeNull();
      }
    }
  });

  it('parses and formats accelerators', () => {
    expect(parseAccelerator('ctrl+shift+]')).toBe('ctrl+shift+]');
    expect(parseAccelerator('Shift+Ctrl+K')).toBe('ctrl+shift+k');
    expect(parseAccelerator('Cmd+D')).toBe('ctrl+d');
    expect(parseAccelerator('Alt+Left')).toBe('alt+arrowleft');
    expect(parseAccelerator('Ctrl+-')).toBe('ctrl+-');
    expect(parseAccelerator('')).toBeNull();
    expect(parseAccelerator('Ctrl+')).toBeNull();
    expect(parseAccelerator('Ctrl+Hyper+K')).toBeNull();
    expect(formatChord('ctrl+shift+]')).toBe('Ctrl+Shift+]');
    expect(formatChord('alt+arrowleft')).toBe('Alt+Left');
    expect(formatChord('ctrl+tab')).toBe('Ctrl+Tab');
  });
});
