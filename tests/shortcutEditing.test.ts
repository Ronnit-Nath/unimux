import { describe, expect, it, vi } from 'vitest';
import { appMenuTemplate } from '../electron/main/appMenu';
import { ShortcutDraft } from '../src/renderer/services/shortcutDraft';
import { useMuxStore } from '../src/renderer/store/useMuxStore';
import { removeChord, type ShortcutOverrides } from '../src/shared/shortcuts';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot } from '../src/shared/types';

function deferredSend() {
  const sent: ShortcutOverrides[] = [];
  const resolvers: Array<() => void> = [];
  const send = vi.fn((next: ShortcutOverrides) => {
    sent.push(next);
    return new Promise<void>((resolve) => resolvers.push(resolve));
  });
  const flush = async () => {
    for (const r of resolvers.splice(0)) r();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { sent, send, flush };
}

// Finding 3: edits made before main's snapshot round-trip must build on each other.
describe('ShortcutDraft', () => {
  it('a second quick edit keeps the first one', async () => {
    const { sent, send, flush } = deferredSend();
    const draft = new ShortcutDraft({}, send);

    draft.apply((cur) => removeChord(cur, 'split-right', 'ctrl+d'));
    draft.apply((cur) => removeChord(cur, 'new-surface', 'ctrl+t'));

    expect(sent.at(-1)).toEqual({ 'split-right': [], 'new-surface': [] });
    await flush();
  });

  it('ignores stale snapshots while edits are in flight, then adopts what main stored', async () => {
    const { send, flush } = deferredSend();
    const onUpdate = vi.fn();
    const draft = new ShortcutDraft({}, send, onUpdate);

    draft.apply((cur) => removeChord(cur, 'split-right', 'ctrl+d'));
    draft.apply((cur) => removeChord(cur, 'new-surface', 'ctrl+t'));

    // Snapshot from the first round-trip arrives while the second is still in flight.
    draft.receive({ 'split-right': [] });
    expect(draft.current).toEqual({ 'split-right': [], 'new-surface': [] });

    // Main's final (sanitized) value wins once nothing is in flight.
    await flush();
    draft.receive({ 'split-right': [], 'new-surface': [] });
    expect(draft.current).toEqual({ 'split-right': [], 'new-surface': [] });

    draft.receive({ 'zoom-in': ['F5'] }); // changed elsewhere (e.g. Reset Defaults)
    expect(draft.current).toEqual({ 'zoom-in': ['F5'] });
    expect(onUpdate).toHaveBeenLastCalledWith({ 'zoom-in': ['F5'] });
  });

  it('applies a snapshot that arrived during an edit once the edit settles', async () => {
    const { send, flush } = deferredSend();
    const draft = new ShortcutDraft({}, send);
    draft.apply((cur) => removeChord(cur, 'split-right', 'ctrl+d'));
    draft.receive({ 'split-right': [], 'zoom-in': ['F5'] });
    expect(draft.current).toEqual({ 'split-right': [] });
    await flush();
    expect(draft.current).toEqual({ 'split-right': [], 'zoom-in': ['F5'] });
  });

  it('sends nothing when an edit throws', () => {
    const { send } = deferredSend();
    const draft = new ShortcutDraft({}, send);
    expect(() =>
      draft.apply(() => {
        throw new Error('nope');
      }),
    ).toThrow('nope');
    expect(send).not.toHaveBeenCalled();
  });
});

// Finding 1: Electron's default menu has accelerators (Ctrl+W closes the window, Ctrl+R reloads)
// that fire for any key the app doesn't intercept, e.g. after the user unbinds Ctrl+W.
describe('application menu', () => {
  it('has no menu (and so no accelerators) on Windows and Linux', () => {
    expect(appMenuTemplate('win32')).toBeNull();
    expect(appMenuTemplate('linux')).toBeNull();
  });

  it('keeps only the app and edit menus on macOS, where copy/paste need them', () => {
    const roles = (appMenuTemplate('darwin') ?? []).map((item) => item.role);
    expect(roles).toEqual(['appMenu', 'editMenu']);
  });
});

// Finding 7: settings.shortcuts must keep its identity across snapshots when its content is the
// same, so hint consumers and the terminal's shortcut map don't rebuild every 4.5 s.
describe('snapshot shortcut identity', () => {
  const snap = (shortcuts: ShortcutOverrides) =>
    ({ settings: { ...DEFAULT_SETTINGS, shortcuts } }) as unknown as MuxStateSnapshot;

  it('reuses the previous shortcuts object when the content is unchanged', () => {
    const { setSnapshot } = useMuxStore.getState();
    setSnapshot(snap({ 'split-right': ['F6'] }));
    const first = useMuxStore.getState().snapshot!.settings.shortcuts;

    setSnapshot(snap({ 'split-right': ['F6'] }));
    expect(useMuxStore.getState().snapshot!.settings.shortcuts).toBe(first);

    setSnapshot(snap({ 'split-right': ['F7'] }));
    expect(useMuxStore.getState().snapshot!.settings.shortcuts).not.toBe(first);
    expect(useMuxStore.getState().snapshot!.settings.shortcuts).toEqual({ 'split-right': ['F7'] });
  });
});
