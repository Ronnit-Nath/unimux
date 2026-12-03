import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-shortcuts-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { ShortcutRouter } from '../electron/main/shortcutRouter';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import {
  assignChord,
  buildShortcutMap,
  canAddChord,
  chordFromRecording,
  effectiveChords,
  findConflicts,
  isBindableChord,
  matchAppShortcut,
  removeChord,
  resetAction,
  sanitizeShortcutOverrides,
  shortcutHint,
  unbindableReason,
  type KeyInput,
} from '../src/shared/shortcuts';

const key = (k: string, code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  code,
  ctrl: false,
  shift: false,
  alt: false,
  ...mods,
});
const ctrlD = key('d', 'KeyD', { ctrl: true });
const altShiftD = key('D', 'KeyD', { alt: true, shift: true });
const ctrlAltQ = key('q', 'KeyQ', { ctrl: true, alt: true }); // AltGr+Q on Windows
const f6 = key('F6', 'F6');

describe('sanitizeShortcutOverrides', () => {
  it('keeps valid bindings in canonical form and drops everything else', () => {
    const raw = {
      'split-right': ['shift+ctrl+d', 'Ctrl+Shift+D', 'F6', 'K'], // dup after normalising; K invalid
      'close-surface': [], // explicitly unbound: kept
      // Every entry invalid: dropped, so the action falls back to its defaults
      // (a corrupt file must never silently unbind a key).
      'new-surface': ['K'], // no modifier: would break typing
      'toggle-zoom': ['Shift+Z'], // Shift alone is not enough
      'toggle-sidebar': ['Escape'], // reserved for closing dialogs
      'open-settings': ['Ctrl+Hyper+X', 42, null], // junk
      'not-an-action': ['Ctrl+Q'],
      'zoom-in': 'Ctrl+=', // not an array
    };
    expect(sanitizeShortcutOverrides(raw)).toEqual({
      'split-right': ['Ctrl+Shift+D', 'F6'],
      'close-surface': [],
    });
  });

  it('returns {} for garbage', () => {
    expect(sanitizeShortcutOverrides(undefined)).toEqual({});
    expect(sanitizeShortcutOverrides('nope')).toEqual({});
    expect(sanitizeShortcutOverrides([1, 2])).toEqual({});
  });

  it('isBindableChord needs Ctrl or Alt, or a function key', () => {
    expect(isBindableChord('ctrl+k')).toBe(true);
    expect(isBindableChord('alt+shift+arrowleft')).toBe(true);
    expect(isBindableChord('f5')).toBe(true);
    expect(isBindableChord('shift+f5')).toBe(true);
    expect(isBindableChord('k')).toBe(false);
    expect(isBindableChord('shift+k')).toBe(false);
    expect(isBindableChord('escape')).toBe(false);
    expect(isBindableChord('ctrl+control')).toBe(false);
  });
});

describe('editing bindings', () => {
  it('assignChord replaces a clash: the chord leaves the other action', () => {
    const next = assignChord({}, 'new-browser', 'ctrl+d');
    expect(next['new-browser']).toEqual(['Ctrl+Shift+B', 'Ctrl+D']);
    expect(next['split-right']).toEqual([]);
    expect(findConflicts(next)).toEqual([]);
    expect(matchAppShortcut(buildShortcutMap(next), ctrlD)?.action).toBe('new-browser');
  });

  it('removeChord and resetAction', () => {
    const removed = removeChord({}, 'command-palette', 'ctrl+k');
    expect(removed['command-palette']).toEqual(['Ctrl+Shift+P']);
    expect(resetAction(removed, 'command-palette')).toEqual({});
  });

  it('findConflicts reports clashes in hand-edited settings, and the map stays deterministic', () => {
    const overrides = { 'toggle-zoom': ['Ctrl+D'] };
    const conflicts = findConflicts(overrides);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].chord).toBe('ctrl+d');
    expect([...conflicts[0].actions].sort()).toEqual(['split-right', 'toggle-zoom']);
    // The user's own binding wins over a default (the clash is still shown in Settings).
    expect(matchAppShortcut(buildShortcutMap(overrides), ctrlD)?.action).toBe('toggle-zoom');
    // Between two of the user's own bindings, the first definition in SHORTCUT_DEFS order wins.
    const both = { 'split-right': ['Ctrl+D'], 'toggle-zoom': ['Ctrl+D'] };
    expect(matchAppShortcut(buildShortcutMap(both), ctrlD)?.action).toBe('split-right');
  });

  it('a default added in an update never takes a key the user already bound', () => {
    // Saved before D2 added Ctrl+Shift+A (fleet view) and D1 added Ctrl+Shift+N.
    const overrides = { 'toggle-zoom': ['Ctrl+Shift+A'], 'split-down': ['Ctrl+Shift+N'] };
    const map = buildShortcutMap(overrides);
    expect(matchAppShortcut(map, key('A', 'KeyA', { ctrl: true, shift: true }))?.action).toBe('toggle-zoom');
    expect(matchAppShortcut(map, key('N', 'KeyN', { ctrl: true, shift: true }))?.action).toBe('split-down');
    // Main's router agrees.
    const router = new ShortcutRouter();
    router.setOverrides(overrides);
    expect(router.route(key('A', 'KeyA', { ctrl: true, shift: true }))).toBe('toggle-zoom');
  });

  it('chordFromRecording ignores bare modifiers and cancels on Escape', () => {
    expect(chordFromRecording(key('Control', 'ControlLeft', { ctrl: true }))).toEqual({ kind: 'pending' });
    expect(chordFromRecording(key('Shift', 'ShiftLeft', { shift: true, ctrl: true }))).toEqual({ kind: 'pending' });
    expect(chordFromRecording(key('Escape', 'Escape'))).toEqual({ kind: 'cancel' });
    expect(chordFromRecording(key('k', 'KeyK'))).toEqual({ kind: 'invalid', chord: 'k' });
    expect(chordFromRecording(altShiftD)).toEqual({ kind: 'chord', chord: 'alt+shift+d' });
    expect(chordFromRecording(ctrlAltQ)).toEqual({ kind: 'invalid', chord: 'ctrl+alt+q' });
  });
});

describe('a rebound key moves in both places', () => {
  const overrides = { 'split-right': ['Alt+Shift+D'] };

  it('main stops intercepting the old key and intercepts the new one', () => {
    const router = new ShortcutRouter();
    expect(router.route({ ...ctrlD, type: 'keyDown' })).toBe('split-right');

    router.setOverrides(overrides);
    expect(router.route({ ...ctrlD, type: 'keyDown' })).toBeNull();
    expect(router.route({ ...altShiftD, type: 'keyDown' })).toBe('split-right');
  });

  it('an unbound action frees its key for the terminal', () => {
    const router = new ShortcutRouter({ 'split-right': [] });
    expect(router.route({ ...ctrlD, type: 'keyDown' })).toBeNull();
  });

  it('only keyDown is routed, and nothing is routed while a key is being recorded', () => {
    const router = new ShortcutRouter({ 'split-right': ['F6'] });
    expect(router.route({ ...f6, type: 'keyUp' })).toBeNull();
    router.setRecording(true);
    expect(router.route({ ...f6, type: 'keyDown' })).toBeNull();
    router.setRecording(false);
    expect(router.route({ ...f6, type: 'keyDown' })).toBe('split-right');
  });

  it('the router sanitizes what it is given', () => {
    const router = new ShortcutRouter({ 'split-right': ['D'] } as Record<string, string[]>);
    expect(router.route({ ...key('d', 'KeyD'), type: 'keyDown' })).toBeNull();
  });
});

describe('settings persistence', () => {
  it('loadSettings sanitizes a hand-edited settings.json', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ shortcuts: { 'split-right': ['Alt+Shift+D', 'X'], bogus: ['Ctrl+Q'] } }),
    );
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({ 'split-right': ['Alt+Shift+D'] });
  });

  it('defaults to no overrides', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({});
  });

  it('updateSettings sanitizes shortcut patches from the renderer', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
    const updated = mux.updateSettings({ shortcuts: { 'split-right': ['alt+shift+d', 'Q'] } });
    expect(updated.shortcuts).toEqual({ 'split-right': ['Alt+Shift+D'] });
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({ 'split-right': ['Alt+Shift+D'] });
  });
});

describe('review fixes', () => {
  // Finding 2: Windows reports AltGr as Ctrl+Alt, so Ctrl+Alt+<printable key> would block typing
  // characters such as "@" (German AltGr+Q) or "ą" (Polish AltGr+A).
  it('rejects Ctrl+Alt with letters, digits and punctuation, with or without Shift', () => {
    for (const chord of ['ctrl+alt+q', 'ctrl+alt+a', 'ctrl+alt+2', 'ctrl+alt+]', 'ctrl+alt+shift+q', 'ctrl+alt+7']) {
      expect(isBindableChord(chord), chord).toBe(false);
      expect(unbindableReason(chord), chord).toMatch(/AltGr/);
    }
    for (const chord of ['ctrl+alt+arrowleft', 'ctrl+alt+f5', 'ctrl+alt+tab', 'ctrl+alt+delete', 'alt+shift+d', 'ctrl+shift+q']) {
      expect(isBindableChord(chord), chord).toBe(true);
      expect(unbindableReason(chord), chord).toBeNull();
    }
    expect(unbindableReason('k')).toMatch(/Ctrl or Alt/);
    expect(sanitizeShortcutOverrides({ 'split-right': ['Ctrl+Alt+Q', 'Alt+Shift+D'] })).toEqual({
      'split-right': ['Alt+Shift+D'],
    });
  });

  // Finding 5: removing a default key and adding it back must count as "no change", and the
  // hint must show the default primary key again.
  it('re-adding a removed default key restores the defaults, not a reordered override', () => {
    const removed = removeChord({}, 'command-palette', 'ctrl+shift+p');
    expect(shortcutHint('command-palette', removed)).toBe('Ctrl+K');
    const readded = assignChord(removed, 'command-palette', 'ctrl+shift+p');
    expect(readded).toEqual({});
    expect(shortcutHint('command-palette', readded)).toBe('Ctrl+Shift+P');
  });

  // Finding 6: a fifth key is refused instead of silently dropping the first, and settings
  // loaded from disk keep the first four (the same rule).
  it('refuses a fifth key and keeps the first four when sanitizing', () => {
    let o = {};
    for (const chord of ['f1', 'f2', 'f3']) o = assignChord(o, 'split-right', chord);
    expect(effectiveChords(o).get('split-right')).toEqual(['ctrl+d', 'f1', 'f2', 'f3']);
    expect(canAddChord(o, 'split-right')).toBe(false);
    expect(() => assignChord(o, 'split-right', 'f4')).toThrow(/at most 4/);
    expect(canAddChord({}, 'split-right')).toBe(true);
    expect(sanitizeShortcutOverrides({ 'split-right': ['F1', 'F2', 'F3', 'F4', 'F5'] })).toEqual({
      'split-right': ['F1', 'F2', 'F3', 'F4'],
    });
  });
});
