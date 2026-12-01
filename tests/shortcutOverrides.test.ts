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
  chordFromRecording,
  findConflicts,
  isBindableChord,
  matchAppShortcut,
  removeChord,
  resetAction,
  sanitizeShortcutOverrides,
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
const ctrlAltD = key('d', 'KeyD', { ctrl: true, alt: true });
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
    // First definition in SHORTCUT_DEFS order wins (split-right is defined before toggle-zoom).
    expect(matchAppShortcut(buildShortcutMap(overrides), ctrlD)?.action).toBe('split-right');
  });

  it('chordFromRecording ignores bare modifiers and cancels on Escape', () => {
    expect(chordFromRecording(key('Control', 'ControlLeft', { ctrl: true }))).toEqual({ kind: 'pending' });
    expect(chordFromRecording(key('Shift', 'ShiftLeft', { shift: true, ctrl: true }))).toEqual({ kind: 'pending' });
    expect(chordFromRecording(key('Escape', 'Escape'))).toEqual({ kind: 'cancel' });
    expect(chordFromRecording(key('k', 'KeyK'))).toEqual({ kind: 'invalid', chord: 'k' });
    expect(chordFromRecording(ctrlAltD)).toEqual({ kind: 'chord', chord: 'ctrl+alt+d' });
  });
});

describe('a rebound key moves in both places', () => {
  const overrides = { 'split-right': ['Ctrl+Alt+D'] };

  it('main stops intercepting the old key and intercepts the new one', () => {
    const router = new ShortcutRouter();
    expect(router.route({ ...ctrlD, type: 'keyDown' })).toBe('split-right');

    router.setOverrides(overrides);
    expect(router.route({ ...ctrlD, type: 'keyDown' })).toBeNull();
    expect(router.route({ ...ctrlAltD, type: 'keyDown' })).toBe('split-right');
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
      JSON.stringify({ shortcuts: { 'split-right': ['Ctrl+Alt+D', 'X'], bogus: ['Ctrl+Q'] } }),
    );
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({ 'split-right': ['Ctrl+Alt+D'] });
  });

  it('defaults to no overrides', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({});
  });

  it('updateSettings sanitizes shortcut patches from the renderer', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
    const updated = mux.updateSettings({ shortcuts: { 'split-right': ['ctrl+alt+d', 'Q'] } });
    expect(updated.shortcuts).toEqual({ 'split-right': ['Ctrl+Alt+D'] });
    expect(new SessionStore(dir).loadSettings().shortcuts).toEqual({ 'split-right': ['Ctrl+Alt+D'] });
  });
});
