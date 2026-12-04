import type { AppSettings } from '@shared/types';

/** E12: reduced motion: Windows' "Animation effects" off (prefers-reduced-motion), or the setting. */
export function reducedMotion(systemPrefers: boolean, setting: boolean): boolean {
  return systemPrefers || setting;
}

/** A blinking cursor is motion too. */
export function effectiveCursorBlink(settings: AppSettings, reduced: boolean): boolean {
  return settings.cursorBlink && !reduced;
}

export function systemPrefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}
