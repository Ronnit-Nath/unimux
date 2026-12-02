import type { AppSettings } from './types';

/** The bundled font (@fontsource/jetbrains-mono, weights 400/600/700) with its fallbacks. */
export const JETBRAINS_MONO_STACK = '"JetBrains Mono", ui-monospace, Consolas, monospace';

/**
 * The terminal's font family. The JetBrains Mono option sets the font of the whole app,
 * terminal included; the terminal keeps its own `fontSize` and `lineHeight`.
 */
export function terminalFontFamily(settings: Pick<AppSettings, 'fontFamily' | 'uiFont'>): string {
  return settings.uiFont === 'jetbrains-mono' ? JETBRAINS_MONO_STACK : settings.fontFamily;
}
