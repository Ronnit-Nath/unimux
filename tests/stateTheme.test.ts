import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, THEMES, getThemeById, hexToRgba } from '../src/shared/themes';
import { terminalFontFamily, JETBRAINS_MONO_STACK } from '../src/shared/typography';
import type { AppSettings } from '../src/shared/types';

/** The state UI's tokens (ROADMAP B1) and the theme field each one reads. */
const TOKEN_FIELDS = [
  'bgBase', 'bgSidebar', 'bgSurface', 'border', 'borderStrong', 'bgActive', 'textPrimary',
  'textSecondary', 'textMuted', 'accent', 'warning', 'success', 'danger', 'onState', 'waitTint', 'waitLine',
] as const;

describe('B1: theme tokens', () => {
  it('every theme provides every token', () => {
    for (const theme of THEMES) {
      for (const field of TOKEN_FIELDS) {
        expect(theme.ui[field], `${theme.id}.${field}`).toMatch(/^(#[0-9a-fA-F]{6}|rgba\(\d+,\d+,\d+,[\d.]+\))$/);
      }
    }
  });

  it('existing themes keep their colours and derive the three new ones', () => {
    const ghostty = getThemeById('ghostty-dark');
    expect(ghostty.ui.bgBase).toBe('#0d0f14');
    expect(ghostty.ui.warning).toBe('#f5b942');
    expect(ghostty.ui.onState).toBe(ghostty.ui.bgBase);
    expect(ghostty.ui.waitTint).toBe('rgba(245,185,66,0.07)');
    expect(ghostty.ui.waitLine).toBe('rgba(245,185,66,0.35)');
    for (const theme of THEMES.filter((t) => t.id !== 'clay')) {
      expect(theme.ui.onState).toBe(theme.ui.bgBase);
      expect(theme.ui.waitTint).toBe(hexToRgba(theme.ui.warning, 0.07));
      expect(theme.ui.waitLine).toBe(hexToRgba(theme.ui.warning, 0.35));
    }
  });

  it('Clay is one more theme (not the default) with the table values, also used by the terminal', () => {
    expect(DEFAULT_SETTINGS.themeId).not.toBe('clay');
    const clay = getThemeById('clay');
    expect(clay.id).toBe('clay');
    expect(clay.ui).toMatchObject({
      bgBase: '#141413',
      bgSidebar: '#191917',
      bgSurface: '#1F1E1C',
      border: '#2B2A27',
      borderStrong: '#393833',
      bgActive: '#2A2420',
      textPrimary: '#ECEAE2',
      textSecondary: '#9C9A92',
      textMuted: '#5E5D58',
      accent: '#D97757',
      warning: '#EBCB8B',
      success: '#8DB89A',
      danger: '#E86A9A',
      onState: '#141413',
      waitTint: 'rgba(235,203,139,0.07)',
      waitLine: 'rgba(235,203,139,0.35)',
    });
    expect(clay.terminal.background).toBe('#141413');
    expect(clay.terminal.foreground).toBe('#ECEAE2');
  });
});

describe('B1: typography option', () => {
  it('the current font stays the default', () => {
    expect(DEFAULT_SETTINGS.uiFont).toBe('default');
    expect(terminalFontFamily(DEFAULT_SETTINGS)).toBe(DEFAULT_SETTINGS.fontFamily);
  });

  it('JetBrains Mono sets the terminal font, with the fallbacks, and nothing else', () => {
    expect(JETBRAINS_MONO_STACK).toBe('"JetBrains Mono", ui-monospace, Consolas, monospace');
    const settings: AppSettings = { ...DEFAULT_SETTINGS, uiFont: 'jetbrains-mono', fontSize: 15, lineHeight: 1.2 };
    expect(terminalFontFamily(settings)).toBe(JETBRAINS_MONO_STACK);
    // The terminal keeps its own size and line height (Ctrl+= / Ctrl+- / Ctrl+0 keep working).
    expect(settings.fontSize).toBe(15);
    expect(settings.lineHeight).toBe(1.2);
  });
});
