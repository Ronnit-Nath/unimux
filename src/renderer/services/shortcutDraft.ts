import type { ShortcutOverrides } from '@shared/shortcuts';

function sameOverrides(a: ShortcutOverrides, b: ShortcutOverrides): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Local copy of the shortcut overrides being edited in Settings.
 *
 * Every edit sends the whole overrides object to main, and the `settings.shortcuts` prop only
 * catches up when main's next snapshot arrives. Building a second quick edit from that prop would
 * overwrite the first, so edits build on this draft instead. Snapshots that arrive while edits are
 * in flight are held back; once everything has settled, main's (sanitized) value wins.
 */
export class ShortcutDraft {
  private value: ShortcutOverrides;
  private inFlight = 0;
  private latestFromMain: ShortcutOverrides | null = null;

  constructor(
    initial: ShortcutOverrides,
    private readonly send: (next: ShortcutOverrides) => Promise<unknown> | void,
    private readonly onUpdate: (current: ShortcutOverrides) => void = () => {},
  ) {
    this.value = initial;
  }

  get current(): ShortcutOverrides {
    return this.value;
  }

  /** Apply an edit to the current draft and send the result. If `edit` throws, nothing is sent. */
  apply(edit: (current: ShortcutOverrides) => ShortcutOverrides): void {
    const next = edit(this.value);
    this.value = next;
    this.onUpdate(next);
    this.inFlight++;
    Promise.resolve(this.send(next))
      .catch(() => {
        // Main rejected the update; fall back to whatever it last reported.
      })
      .finally(() => {
        this.inFlight--;
        if (this.inFlight === 0 && this.latestFromMain) this.adopt(this.latestFromMain);
      });
  }

  /** A snapshot from main. Ignored while our own edits are in flight (it may be stale). */
  receive(fromMain: ShortcutOverrides): void {
    this.latestFromMain = fromMain;
    if (this.inFlight === 0) this.adopt(fromMain);
  }

  private adopt(fromMain: ShortcutOverrides): void {
    this.latestFromMain = null;
    if (sameOverrides(fromMain, this.value)) return;
    this.value = fromMain;
    this.onUpdate(fromMain);
  }
}
