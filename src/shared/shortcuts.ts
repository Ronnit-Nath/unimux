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
}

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

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  // General
  { action: 'command-palette', label: 'Command Palette', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+P', 'Ctrl+K'] },
  { action: 'toggle-sidebar', label: 'Toggle Sidebar', group: 'General', scope: 'app', defaults: ['Ctrl+B'] },
  { action: 'toggle-notifications', label: 'Notification Center', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+I'] },
  { action: 'jump-unread', label: 'Jump to Latest Unread', group: 'General', scope: 'app', defaults: ['Ctrl+Shift+U'] },
  { action: 'open-settings', label: 'Settings', group: 'General', scope: 'app', defaults: ['Ctrl+,'] },
  { action: 'open-shortcuts', label: 'Keyboard Shortcuts', group: 'General', scope: 'app', defaults: ['Ctrl+/'] },
  { action: 'zoom-in', label: 'Font Size Up', group: 'General', scope: 'app', defaults: ['Ctrl+='] },
  { action: 'zoom-out', label: 'Font Size Down', group: 'General', scope: 'app', defaults: ['Ctrl+-'] },
  { action: 'zoom-reset', label: 'Reset Font Size', group: 'General', scope: 'app', defaults: ['Ctrl+0'] },

  // Workspaces
  { action: 'new-workspace', label: 'New Workspace', group: 'Workspaces', scope: 'app', defaults: ['Ctrl+N'] },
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
  { action: 'focus-left', label: 'Focus Pane Left', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowLeft'] },
  { action: 'focus-right', label: 'Focus Pane Right', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowRight'] },
  { action: 'focus-up', label: 'Focus Pane Up', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowUp'] },
  { action: 'focus-down', label: 'Focus Pane Down', group: 'Panes & Tabs', scope: 'app', defaults: ['Alt+ArrowDown'] },

  // Terminal
  { action: 'find-in-terminal', label: 'Find in Terminal', group: 'Terminal', scope: 'app', defaults: ['Ctrl+Shift+F'] },
  { action: 'clear-scrollback', label: 'Clear Scrollback', group: 'Terminal', scope: 'app', defaults: ['Ctrl+Shift+K'] },
  { action: 'copy', label: 'Copy Selection', group: 'Terminal', scope: 'terminal', defaults: ['Ctrl+Shift+C'] },
  { action: 'paste', label: 'Paste', group: 'Terminal', scope: 'terminal', defaults: ['Ctrl+Shift+V'] },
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

/** chord -> action. If two actions share a chord, the first in SHORTCUT_DEFS order wins. */
export function buildShortcutMap(overrides: ShortcutOverrides = {}): ShortcutMap {
  const map: ShortcutMap = new Map();
  const chords = effectiveChords(overrides);
  for (const def of SHORTCUT_DEFS) {
    for (const chord of chords.get(def.action) ?? []) {
      if (!map.has(chord)) map.set(chord, def);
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
