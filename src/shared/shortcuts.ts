/**
 * The single source of truth for keyboard shortcuts.
 *
 * Main's `before-input-event` intercepts every `scope: 'app'` chord (and the page never sees it),
 * and the xterm key handler skips exactly the same chords, so a key is either an app shortcut or
 * reaches the terminal, never half of each. `scope: 'terminal'` chords (copy/paste) are not
 * intercepted by main; xterm handles them itself.
 *
 * A "chord" is a canonical lowercase string: modifiers in the order ctrl, alt, shift, then the key,
 * e.g. "ctrl+shift+]" or "alt+arrowleft". Accelerators are the human form, e.g. "Ctrl+Shift+]".
 */

export type ShortcutScope = 'app' | 'terminal';
export type ShortcutGroup = 'General' | 'Workspaces' | 'Panes & Tabs' | 'Terminal';

export interface ShortcutDef {
  action: string;
  label: string;
  group: ShortcutGroup;
  scope: ShortcutScope;
  defaults: string[];
  /**
   * Only bound while this mode is on (E7: Esc stops broadcast input, and is the terminal's
   * own Esc otherwise). Main and the renderer build the map with the same modes.
   */
  when?: ShortcutMode;
}

export type ShortcutMode = 'broadcast';
export type ShortcutModes = Partial<Record<ShortcutMode, boolean>>;

/** Per-action replacement key lists. An empty list unbinds the action. */
export type ShortcutOverrides = Record<string, string[]>;

export interface KeyInput {
  /** KeyboardEvent.key / Electron Input.key */
  key: string;
  /** KeyboardEvent.code / Electron Input.code (physical key) */
  code?: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** Cmd on macOS, Windows key elsewhere. Treated like Ctrl. */
  meta?: boolean;
}

const workspaceDefs: ShortcutDef[] = Array.from({ length: 9 }, (_, i) => ({
  action: `workspace-${i + 1}`,
  label: `Switch to Workspace ${i + 1}`,
  group: 'Workspaces' as const,
  scope: 'app' as const,
  defaults: [`Ctrl+${i + 1}`],
}));

/** E11: Alt+1..9 jumps to pane 1..9 of the workspace (layout order). */
const paneDefs: ShortcutDef[] = Array.from({ length: 9 }, (_, i) => ({
  action: `focus-pane-${i + 1}`,
  label: `Go to Pane ${i + 1}`,
  group: 'Panes & Tabs' as const,
  scope: 'app' as const,
  defaults: [`Alt+${i + 1}`],
}));

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  // General
  { action: 'command-palette', label: 'Command Palette', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+P', 'Ctrl+K'] },
  { action: 'toggle-sidebar', label: 'Toggle Sidebar', group: 'General', scope: 'app', defaults: ['Ctrl+B'] },
  { action: 'toggle-notifications', label: 'Notification Center', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+I'] },
  { action: 'jump-unread', label: 'Jump to Latest Unread', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+U'] },
  { action: 'jump-waiting', label: 'Jump to Waiting Agent', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+J'] },
  { action: 'fleet-view', label: 'Fleet View (All Agents)', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+A'] },
  { action: 'toggle-explorer', label: 'Toggle File Explorer', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+E'] },
  { action: 'search-all', label: 'Search All Panes', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+G'] },
  { action: 'open-settings', label: 'Settings', group: 'General', scope: 'app', defaults: ['Ctrl+,'] },
  { action: 'open-shortcuts', label: 'Keyboard Shortcuts', group: 'General', scope: 'app', defaults: ['Ctrl+/'] },
  { action: 'zoom-in', label: 'Font Size Up', group: 'General', scope: 'app', defaults: ['Ctrl+='] },
  { action: 'zoom-out', label: 'Font Size Down', group: 'General', scope: 'app', defaults: ['Ctrl+-'] },
  { action: 'zoom-reset', label: 'Reset Font Size', group: 'General', scope: 'app', defaults: ['Ctrl+0'] },
  // E12: Tab inside a terminal is the shell's, so F6 moves between the window's regions.
  { action: 'focus-next-region', label: 'Next Region (title bar, sidebar, panes, status bar)', group: 'General', scope: 'app', defaults: ['F6'] },
  { action: 'focus-prev-region', label: 'Previous Region', group: 'General', scope: 'app', defaults: ['Shift+F6'] },

  // Workspaces
  { action: 'new-workspace', label: 'New Workspace', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+N'] },
  { action: 'new-agent-worktree', label: 'New Agent + Worktree', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+Shift+N'] },
  { action: 'open-folder', label: 'Open Folder…', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+O'] },
  { action: 'next-workspace', label: 'Next Workspace', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+Shift+]'] },
  { action: 'prev-workspace', label: 'Previous Workspace', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+Shift+['] },
  ...workspaceDefs,

  // Panes & tabs
  { action: 'split-right', label: 'Split Right', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+D'] },
  { action: 'split-down', label: 'Split Down', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Shift+D'] },
  { action: 'new-browser', label: 'Browser Split', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Shift+B'] },
  { action: 'new-surface', label: 'New Terminal Tab', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+T'] },
  { action: 'close-surface', label: 'Close Tab', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+W'] },
  { action: 'next-surface', label: 'Next Tab', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Tab'] },
  { action: 'prev-surface', label: 'Previous Tab', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Shift+Tab'] },
  { action: 'toggle-zoom', label: 'Zoom / Restore Pane', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Shift+Z'] },
  { action: 'close-pane', label: 'Close Pane (all its tabs)', group: 'Panes & Tabs', scope: 'app', defaults: ['Ctrl+Shift+W'] },
  { action: 'resize-pane-left', label: 'Resize Pane: Divider Left', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+Shift+ArrowLeft'] },
  { action: 'resize-pane-right', label: 'Resize Pane: Divider Right', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+Shift+ArrowRight'] },
  { action: 'resize-pane-up', label: 'Resize Pane: Divider Up', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+Shift+ArrowUp'] },
  { action: 'resize-pane-down', label: 'Resize Pane: Divider Down', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+Shift+ArrowDown'] },
  { action: 'focus-left', label: 'Focus Pane Left', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowLeft'] },
  { action: 'focus-right', label: 'Focus Pane Right', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowRight'] },
  { action: 'focus-up', label: 'Focus Pane Up', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowUp'] },
  { action: 'focus-down', label: 'Focus Pane Down', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowDown'] },

  ...paneDefs,

  // Terminal
  { action: 'find-in-terminal', label: 'Find in Terminal', group: 'Terminal', scope: 'app', defaults: ['Ctrl+Shift+F'] },
  { action: 'clear-scrollback', label: 'Clear Scrollback', group: 'Terminal', scope: 'app', defaults: ['Ctrl+Shift+K'] },
  { action: 'copy', label: 'Copy Selection', group: 'Terminal', scope: 'terminal', defaults: ['Ctrl+Shift+C'] },
  { action: 'paste', label: 'Paste', group: 'Terminal', scope: 'terminal', defaults: ['Ctrl+Shift+V'] },
  { action: 'stop-broadcast', label: 'Stop Broadcast Input (while on)', group: 'Terminal', scope: 'app', defaults: ['Escape'], when: 'broadcast' },
];

const DEF_BY_ACTION = new Map(SHORTCUT_DEFS.map((d) => [d.action, d]));

export function getShortcutDef(action: string): ShortcutDef | undefined {
  return DEF_BY_ACTION.get(action);
}

// ---------------------------------------------------------------------------
// Keys

/** Punctuation and digits are matched by physical key, because Shift changes `key` ("]" -> "}"). */
const CODE_TO_KEY: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Minus: '-',
  Equal: '=',
};

const KEY_ALIASES: Record<string, string> = {
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  esc: 'escape',
  return: 'enter',
  del: 'delete',
  ' ': 'space',
  spacebar: 'space',
  plus: '+',
};

/** Canonical key name for a key event, independent of Shift. */
export function normalizeKey(key: string, code?: string): string {
  const lower = key.toLowerCase();
  // Letters: prefer the typed letter so AZERTY/Dvorak users get the key printed on the cap.
  if (/^[a-z]$/.test(lower)) return lower;
  if (code) {
    const letter = /^Key([A-Z])$/.exec(code);
    if (letter) return letter[1].toLowerCase(); // non-Latin layouts
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(code);
    if (digit) return digit[1];
    if (CODE_TO_KEY[code]) return CODE_TO_KEY[code];
  }
  return KEY_ALIASES[lower] ?? lower;
}

function makeChord(ctrl: boolean, alt: boolean, shift: boolean, key: string): string {
  return `${ctrl ? 'ctrl+' : ''}${alt ? 'alt+' : ''}${shift ? 'shift+' : ''}${key}`;
}

export function chordFromInput(input: KeyInput): string {
  return makeChord(input.ctrl || Boolean(input.meta), input.alt, input.shift, normalizeKey(input.key, input.code));
}

const MODIFIER_NAMES: Record<string, 'ctrl' | 'alt' | 'shift'> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  cmd: 'ctrl',
  command: 'ctrl',
  meta: 'ctrl',
  cmdorctrl: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
};

/** "Ctrl+Shift+]" -> "ctrl+shift+]". Returns null when the accelerator is not valid. */
export function parseAccelerator(accel: string): string | null {
  const trimmed = accel.trim();
  if (!trimmed) return null;
  let parts = trimmed.split('+');
  // "Ctrl++" means the plus key.
  if (trimmed.endsWith('++')) parts = [...parts.slice(0, -2), '+'];
  const keyPart = parts.pop();
  if (!keyPart) return null;
  const mods = { ctrl: false, alt: false, shift: false };
  for (const raw of parts) {
    const mod = MODIFIER_NAMES[raw.trim().toLowerCase()];
    if (!mod) return null;
    mods[mod] = true;
  }
  const lower = keyPart.trim().toLowerCase();
  if (!lower) return null;
  const key = KEY_ALIASES[lower] ?? lower;
  return makeChord(mods.ctrl, mods.alt, mods.shift, key);
}

const KEY_LABELS: Record<string, string> = {
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  escape: 'Esc',
  enter: 'Enter',
  tab: 'Tab',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
};

/** "ctrl+shift+]" -> "Ctrl+Shift+]" for display. */
export function formatChord(chord: string): string {
  const parts = chord.split('+');
  let key = parts.pop() ?? '';
  if (key === '' && chord.endsWith('++')) key = '+';
  const label = KEY_LABELS[key] ?? (/^f\d{1,2}$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
  const mods = parts.filter(Boolean).map((m) => (m === 'ctrl' ? 'Ctrl' : m === 'alt' ? 'Alt' : 'Shift'));
  return [...mods, label].join('+');
}

// ---------------------------------------------------------------------------
// Maps

export type ShortcutMap = Map<string, ShortcutDef>;

/** Effective chords per action: overrides replace an action's defaults entirely. */
export function effectiveChords(overrides: ShortcutOverrides = {}): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const def of SHORTCUT_DEFS) {
    const accels = Object.prototype.hasOwnProperty.call(overrides, def.action) ? overrides[def.action] : def.defaults;
    const chords = accels.map(parseAccelerator).filter((c): c is string => c !== null);
    result.set(def.action, Array.from(new Set(chords)));
  }
  return result;
}

/**
 * chord -> action. If two actions share a chord, one the user bound wins over a default (so a
 * default added in an update never takes a key the user already uses); otherwise the first in
 * SHORTCUT_DEFS order wins. Settings still shows the clash (findConflicts).
 */
export function buildShortcutMap(overrides: ShortcutOverrides = {}, modes: ShortcutModes = {}): ShortcutMap {
  const map: ShortcutMap = new Map();
  const chords = effectiveChords(overrides);
  const isOverridden = (def: ShortcutDef) => Object.prototype.hasOwnProperty.call(overrides, def.action);
  for (const userBound of [true, false]) {
    for (const def of SHORTCUT_DEFS) {
      if (isOverridden(def) !== userBound) continue;
      if (def.when && !modes[def.when]) continue;
      for (const chord of chords.get(def.action) ?? []) {
        if (!map.has(chord)) map.set(chord, def);
      }
    }
  }
  return map;
}

export function matchShortcut(map: ShortcutMap, input: KeyInput): ShortcutDef | null {
  return map.get(chordFromInput(input)) ?? null;
}

/** The decision main's before-input-event makes: intercept, and never let the page see the key. */
export function matchAppShortcut(map: ShortcutMap, input: KeyInput): ShortcutDef | null {
  const def = matchShortcut(map, input);
  return def && def.scope === 'app' ? def : null;
}

// ---------------------------------------------------------------------------
// Rebinding

const NON_BINDABLE_KEYS = new Set([
  'control', 'shift', 'alt', 'meta', 'os', 'altgraph', 'capslock', 'numlock', 'scrolllock',
  'fn', 'dead', 'process', 'unidentified', 'compose',
]);

function splitChord(chord: string): { ctrl: boolean; alt: boolean; shift: boolean; key: string } {
  const parts = chord.split('+');
  let key = parts.pop() ?? '';
  if (key === '' && chord.endsWith('++')) key = '+';
  return { ctrl: parts.includes('ctrl'), alt: parts.includes('alt'), shift: parts.includes('shift'), key };
}

const FUNCTION_KEY = /^f([1-9]|1\d|2[0-4])$/;

/**
 * Why a chord can't be bound, or null when it can. Rules:
 * - it needs Ctrl or Alt, so it can't break typing (function keys are fine on their own;
 *   bare Escape stays reserved for closing dialogs);
 * - not Ctrl+Alt with a character key: Windows reports AltGr as Ctrl+Alt, so binding e.g.
 *   Ctrl+Alt+Q would stop German users typing "@" (AltGr+Q).
 */
export function unbindableReason(chord: string): string | null {
  const { ctrl, alt, key } = splitChord(chord);
  const label = formatChord(chord);
  if (!key || NON_BINDABLE_KEYS.has(key)) return `${label} isn't a complete shortcut.`;
  if (FUNCTION_KEY.test(key)) return null;
  if (ctrl && alt && key.length === 1) {
    return `${label} can't be a shortcut: on many keyboards it's AltGr+${formatChord(key)}, used to type characters.`;
  }
  if (!ctrl && !alt) return `${label} can't be a shortcut: add Ctrl or Alt, or use an F-key.`;
  return null;
}

export function isBindableChord(chord: string): boolean {
  return unbindableReason(chord) === null;
}

export const MAX_KEYS_PER_ACTION = 4;

/**
 * Validate overrides from settings.json or the renderer. Unknown actions and invalid or unbindable
 * keys are dropped; accelerators are normalised ("shift+ctrl+d" -> "Ctrl+Shift+D"). An explicit
 * empty list (unbound) is kept, but a list whose entries are all invalid is dropped so the action
 * falls back to its defaults: a corrupt file must never silently unbind a key.
 */
export function sanitizeShortcutOverrides(raw: unknown): ShortcutOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: ShortcutOverrides = {};
  for (const [action, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!DEF_BY_ACTION.has(action) || !Array.isArray(value)) continue;
    if (value.length === 0) {
      result[action] = [];
      continue;
    }
    const chords: string[] = [];
    for (const entry of value) {
      if (typeof entry !== 'string') continue;
      const chord = parseAccelerator(entry);
      if (chord && isBindableChord(chord) && !chords.includes(chord)) chords.push(chord);
    }
    if (chords.length > 0) result[action] = chords.slice(0, MAX_KEYS_PER_ACTION).map(formatChord);
  }
  return result;
}

function currentAccelerators(overrides: ShortcutOverrides, action: string): string[] {
  if (Object.prototype.hasOwnProperty.call(overrides, action)) return overrides[action];
  return DEF_BY_ACTION.get(action)?.defaults ?? [];
}

/**
 * Drop overrides that hold the same keys as the defaults (in any order), so settings.json only
 * records real changes and hints show the default primary key again.
 */
function compact(overrides: ShortcutOverrides): ShortcutOverrides {
  const result: ShortcutOverrides = {};
  for (const [action, accels] of Object.entries(overrides)) {
    const defaults = new Set((DEF_BY_ACTION.get(action)?.defaults ?? []).map(parseAccelerator));
    const chords = new Set(accels.map(parseAccelerator));
    const same = chords.size === defaults.size && [...chords].every((c) => defaults.has(c));
    if (!same) result[action] = accels;
  }
  return result;
}

/** Whether `action` has room for another key (at most MAX_KEYS_PER_ACTION). */
export function canAddChord(overrides: ShortcutOverrides, action: string): boolean {
  return (effectiveChords(overrides).get(action)?.length ?? 0) < MAX_KEYS_PER_ACTION;
}

/**
 * Bind `chord` to `action` (in addition to its other keys). Any other action using the chord
 * loses it, so the result never has a clash on that chord. Throws if the action already has
 * MAX_KEYS_PER_ACTION keys: the caller must ask the user to remove one first.
 */
export function assignChord(overrides: ShortcutOverrides, action: string, chord: string): ShortcutOverrides {
  const already = effectiveChords(overrides).get(action) ?? [];
  if (!already.includes(chord) && already.length >= MAX_KEYS_PER_ACTION) {
    throw new Error(`An action can have at most ${MAX_KEYS_PER_ACTION} keys. Remove one first.`);
  }
  const next: ShortcutOverrides = { ...overrides };
  for (const [other, chords] of effectiveChords(overrides)) {
    if (other !== action && chords.includes(chord)) {
      next[other] = currentAccelerators(overrides, other).filter((a) => parseAccelerator(a) !== chord);
    }
  }
  const own = currentAccelerators(overrides, action).filter((a) => parseAccelerator(a) !== chord);
  next[action] = [...own, formatChord(chord)];
  return compact(next);
}

export function removeChord(overrides: ShortcutOverrides, action: string, chord: string): ShortcutOverrides {
  const next = { ...overrides };
  next[action] = currentAccelerators(overrides, action).filter((a) => parseAccelerator(a) !== chord);
  return compact(next);
}

export function resetAction(overrides: ShortcutOverrides, action: string): ShortcutOverrides {
  const next = { ...overrides };
  delete next[action];
  return next;
}

export type RecordingResult =
  | { kind: 'pending' } // only modifiers so far
  | { kind: 'cancel' } // bare Escape
  | { kind: 'invalid'; chord: string }
  | { kind: 'chord'; chord: string };

/** Interpret a keydown while the settings UI is recording a new binding. */
export function chordFromRecording(input: KeyInput): RecordingResult {
  const key = normalizeKey(input.key, input.code);
  if (NON_BINDABLE_KEYS.has(key)) return { kind: 'pending' };
  const chord = chordFromInput(input);
  if (chord === 'escape') return { kind: 'cancel' };
  return isBindableChord(chord) ? { kind: 'chord', chord } : { kind: 'invalid', chord };
}

/** Display string for an action's first key, or '' when unbound. */
export function shortcutHint(action: string, overrides: ShortcutOverrides = {}): string {
  const first = effectiveChords(overrides).get(action)?.[0];
  return first ? formatChord(first) : '';
}

export interface ShortcutConflict {
  chord: string;
  actions: string[];
}

export function findConflicts(overrides: ShortcutOverrides = {}): ShortcutConflict[] {
  const byChord = new Map<string, string[]>();
  for (const [action, chords] of effectiveChords(overrides)) {
    for (const chord of chords) {
      byChord.set(chord, [...(byChord.get(chord) ?? []), action]);
    }
  }
  return Array.from(byChord.entries())
    .filter(([, actions]) => actions.length > 1)
    .map(([chord, actions]) => ({ chord, actions }));
}
