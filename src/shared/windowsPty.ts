/**
 * xterm.js's `windowsPty` option for terminals fed by ConPTY. With it, xterm behaves like ConPTY
 * when the screen grows taller (it adds empty rows at the bottom instead of pulling lines down
 * from scrollback), so ConPTY's repaint after a resize lands where it should and no output is
 * overwritten. Both the host's screen model and the renderer's terminals need it.
 */
export interface WindowsPty {
  backend: 'conpty';
  buildNumber?: number;
}

/** The option for this platform, from `os.release()` ("10.0.26200"); undefined off Windows. */
export function windowsPtyFor(platform: string, osRelease: string): WindowsPty | undefined {
  if (platform !== 'win32') return undefined;
  const build = Number.parseInt(osRelease.split('.')[2] ?? '', 10);
  return Number.isFinite(build) ? { backend: 'conpty', buildNumber: build } : { backend: 'conpty' };
}
