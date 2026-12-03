import fs from 'node:fs';
import path from 'node:path';
import type { AgentDef } from '../../src/shared/agents';

/**
 * E0: is an agent's command installed? Looks its program up on PATH the way the shell would
 * (PATHEXT on Windows), so the New Agent dialog can dim a missing agent and show its install
 * command instead of typing a command the shell can't find. Runs in the host: its PATH is
 * the one new shells get.
 */

type Env = Record<string, string | undefined>;

function envValue(env: Env, name: string): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name) ?? name;
  return env[key] ?? '';
}

function firstWord(command: string): string {
  const m = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  return m ? (m[1] ?? m[2] ?? m[3]) : '';
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The file a command's first word runs, or null when it isn't found. */
export function findOnPath(command: string, env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const program = firstWord(command);
  if (!program) return null;
  const win = platform === 'win32';
  const pathExt = envValue(env, 'PATHEXT').split(';').filter(Boolean).map((e) => e.toLowerCase());
  const exts = win ? ['', ...(pathExt.length > 0 ? pathExt : ['.com', '.exe', '.bat', '.cmd'])] : [''];
  const candidates = (base: string) => exts.map((e) => base + e);
  const hasDir = /[\\/]/.test(program);
  if (hasDir) {
    return candidates(program).find(isFile) ?? null;
  }
  const sep = win ? ';' : path.delimiter;
  for (const raw of envValue(env, 'PATH').split(sep)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    const found = candidates(path.join(dir, program)).find(isFile);
    if (found) return found;
  }
  return null;
}

/** Agent id -> whether its command is on PATH. */
export function installedAgents(
  agents: readonly AgentDef[],
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const a of agents) out[a.id] = findOnPath(a.command, env, platform) !== null;
  return out;
}
