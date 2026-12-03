import path from 'node:path';

/**
 * E9/E11: the file name Export suggests: in Downloads, else the home folder (app.getPath throws
 * "Failed to get 'downloads' path" when Windows has no Downloads folder for the user, e.g. a
 * redirected or unusual profile), else just the name. Never a path the renderer chose.
 */
export function defaultSavePath(getPath: (name: 'downloads' | 'home') => string, name: string): string {
  const file = path.basename(name.replace(/\\/g, '/'));
  for (const where of ['downloads', 'home'] as const) {
    try {
      return path.join(getPath(where), file);
    } catch {
      // try the next folder
    }
  }
  return file;
}
