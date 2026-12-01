import { useCallback } from 'react';
import { shortcutHint, type ShortcutOverrides } from '@shared/shortcuts';
import { useMuxStore } from '@renderer/store/useMuxStore';

const NO_OVERRIDES: ShortcutOverrides = {};

/**
 * The user's shortcut overrides from settings. The reference only changes when the bindings do:
 * useMuxStore.setSnapshot reuses the previous object when a new snapshot has the same content.
 */
export function useShortcutOverrides(): ShortcutOverrides {
  return useMuxStore((s) => s.snapshot?.settings.shortcuts ?? NO_OVERRIDES);
}

/**
 * Returns `hint(action)` -> the action's current key ("Ctrl+D"), or '' when unbound, and
 * `withHint(label, action)` -> "Split Right (Ctrl+D)" for tooltips.
 */
export function useShortcutHint(): {
  hint: (action: string) => string;
  withHint: (label: string, action: string) => string;
} {
  const overrides = useShortcutOverrides();
  const hint = useCallback((action: string) => shortcutHint(action, overrides), [overrides]);
  const withHint = useCallback(
    (label: string, action: string) => {
      const key = shortcutHint(action, overrides);
      return key ? `${label} (${key})` : label;
    },
    [overrides],
  );
  return { hint, withHint };
}
