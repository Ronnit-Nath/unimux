import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Windows: the PATH stored in the registry (machine, then user), merged into a process's PATH.
 *
 * A process inherits its PATH from whatever started it, and that can be stale or broken:
 * Explorer restarted by an installer may run with a stub PATH (seen: Opera's installer left
 * Explorer with only `Opera;system32;Bitdefender`), so a Unimux started from the Start menu,
 * its host and every shell had no npm/Node/Git and `claude` was "not recognized". The host
 * also lives for days, so a CLI installed after it started would stay invisible. Windows
 * Terminal rebuilds each new tab's environment from the registry for the same reasons; we
 * add the registry's entries that are missing and keep what the process already has (first,
 * in its order), so a PATH set by the shell that launched a dev build still wins.
 */

type Env = Record<string, string | undefined>;

const USER_KEY = 'HKCU\\Environment';
const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
/** Registry reads are cached this long (several shells start together when a session restores). */
const CACHE_MS = 2000;

function envKey(env: Env, name: string): string {
  return Object.keys(env).find((k) => k.toUpperCase() === name) ?? name;
}

/** The value of `Path` in `reg query <key> /v Path` output, or null. */
export function parseRegPathValue(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/i.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** Expands `%NAME%` references from `env` (case-insensitive); unknown names stay as they are. */
export function expandEnvRefs(value: string, env: Env): string {
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => {
    const v = env[envKey(env, name.toUpperCase())];
    return typeof v === 'string' ? v : whole;
  });
}

/** How two PATH entries compare: case, quotes and a trailing backslash don't matter. */
function entryId(entry: string): string {
  return entry.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '').toLowerCase();
}

/** `current` with the entries of `extra` it lacks appended, in `extra`'s order. */
export function mergePathEntries(current: string, extra: readonly string[]): string {
  const parts = current.split(';').filter((p) => p.trim() !== '');
  const seen = new Set(parts.map(entryId));
  for (const raw of extra) {
    const entry = raw.trim();
    const id = entryId(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    parts.push(entry);
  }
  return parts.join(';');
}

function readRegPath(key: string, env: Env): string | null {
  const systemRoot = env[envKey(env, 'SYSTEMROOT')] || 'C:\\Windows';
  try {
    const out = execFileSync(path.win32.join(systemRoot, 'System32', 'reg.exe'), ['query', key, '/v', 'Path'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseRegPathValue(out);
  } catch {
    return null; // no user Path value, or reg.exe failed: nothing to add
  }
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

let cache: { at: number; entries: string[] } | null = null;

/** The registry's PATH entries (machine, then user), expanded, existing folders only. */
export function registryPathEntries(env: Env = process.env, now = Date.now()): string[] {
  if (cache && now - cache.at < CACHE_MS) return cache.entries;
  const entries: string[] = [];
  for (const key of [MACHINE_KEY, USER_KEY]) {
    const value = readRegPath(key, env);
    if (!value) continue;
    for (const raw of value.split(';')) {
      const entry = expandEnvRefs(raw.trim(), env).replace(/^"(.*)"$/, '$1');
      // A folder that doesn't exist adds nothing (and reg.exe's code page can garble a name).
      if (entry && isDirectory(entry)) entries.push(entry);
    }
  }
  cache = { at: now, entries };
  return entries;
}

/**
 * Adds the registry's PATH entries that `env`'s PATH lacks (Windows only; `process.env` by
 * default, so later child processes of this process see them too). Returns whether it changed.
 */
export function refreshPathFromRegistry(env: Env = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false;
  const key = envKey(env, 'PATH');
  const current = env[key] ?? '';
  const merged = mergePathEntries(current, registryPathEntries(env));
  if (merged === current) return false;
  env[key] = merged;
  return true;
}
