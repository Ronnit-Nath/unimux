import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Which build of the code a background host runs (C1 + the version check on attach).
 *
 * The host outlives the app: after an update or a rebuild the window may attach to a host still
 * running the old code (the Explorer then said "Unknown app method: fs:list"). At startup the
 * host hashes the compiled files it loaded (`require.cache` under dist-electron) and reports
 * them in `subscribe`/`host.info`. The window hashes the same files on disk: a difference means
 * the host's code changed since it started. Only files the host loaded count, so rebuilding
 * Electron-only code (the window, the tray) doesn't ask for a host restart. Plain Node: the host
 * uses it and must never import Electron.
 */
export interface HostBuild {
  /** sha256 over the files' paths and contents. */
  id: string;
  /** The files it covers, relative to dist-electron, with '/' separators. */
  files: string[];
}

/** The loaded modules that are part of the build, relative to `distRoot`, sorted. */
export function loadedBuildFiles(distRoot: string, loaded: readonly string[]): string[] {
  const out: string[] = [];
  for (const file of loaded) {
    const rel = path.relative(distRoot, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    out.push(rel.split(path.sep).join('/'));
  }
  return [...new Set(out)].sort();
}

/** Hash of these files as they are on disk now; null when one is missing or outside `distRoot`. */
function hashFiles(distRoot: string, files: readonly string[]): string | null {
  const hash = crypto.createHash('sha256');
  const root = path.resolve(distRoot);
  for (const rel of files) {
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) return null;
    let content: Buffer;
    try {
      content = fs.readFileSync(abs);
    } catch {
      return null;
    }
    hash.update(rel).update('\0').update(content).update('\0');
  }
  return hash.digest('hex').slice(0, 32);
}

/** The host's build, from the modules it loaded (`Object.keys(require.cache)`). */
export function hostBuild(distRoot: string, loaded: readonly string[]): HostBuild | null {
  const files = loadedBuildFiles(distRoot, loaded);
  const id = hashFiles(distRoot, files);
  return id ? { id, files } : null;
}

/**
 * Why the host the window attached to doesn't run the code on disk, or null when it does.
 * `info` is the host's `subscribe`/`host.info` result.
 */
export function hostBuildMismatch(info: unknown, distRoot: string): string | null {
  const build = (info as { build?: unknown } | null)?.build as Partial<HostBuild> | undefined;
  if (!build || typeof build.id !== 'string' || !Array.isArray(build.files) || !build.files.every((f) => typeof f === 'string')) {
    return 'The background host was started by an older version of Unimux.';
  }
  return hashFiles(distRoot, build.files) === build.id ? null : "The background host's code has changed since it started.";
}
