import {
  buildShortcutMap,
  matchAppShortcut,
  sanitizeShortcutOverrides,
  type KeyInput,
  type ShortcutMap,
  type ShortcutOverrides,
} from '../../src/shared/shortcuts';

/**
 * Main-process side of the shared shortcut map: decides which key events `before-input-event`
 * intercepts. Kept free of Electron imports so it can be unit tested.
 */
export class ShortcutRouter {
  private map: ShortcutMap;
  private recording = false;

  constructor(overrides: ShortcutOverrides = {}) {
    this.map = buildShortcutMap(sanitizeShortcutOverrides(overrides));
  }

  setOverrides(overrides: ShortcutOverrides): void {
    this.map = buildShortcutMap(sanitizeShortcutOverrides(overrides));
  }

  /** While Settings records a new key, every key must reach the page instead of firing actions. */
  setRecording(recording: boolean): void {
    this.recording = recording;
  }

  isRecording(): boolean {
    return this.recording;
  }

  /** The action to run for this key event, or null to let it through. */
  route(input: KeyInput & { type?: string }): string | null {
    if (this.recording) return null;
    if (input.type !== undefined && input.type !== 'keyDown') return null;
    return matchAppShortcut(this.map, input)?.action ?? null;
  }
}
