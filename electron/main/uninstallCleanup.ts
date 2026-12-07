import fs from 'node:fs';
import { AgentHookInstaller, HOOK_AGENTS, type HookAgent } from './agentHooks';
import { appIdentity } from './appPaths';
import { applyExplorerMenu, readExplorerMenuCommand } from './explorerMenu';

/**
 * G1: what the NSIS uninstaller asks Unimux.exe to undo (`--unimux-uninstall`; never during an
 * update, which keeps them). Only what points into this install is removed, so a dev checkout's
 * hooks or another copy's Explorer entry stay:
 *   - agent hooks (B2/E0) that run this install's Unimux.exe or bin/unimux.js; a hook left behind
 *     would fail on every prompt once the exe is gone. Each change keeps the usual backup.
 *   - the Explorer "Open in Unimux" entry (E14) when it starts this install's exe.
 * User data (%APPDATA%\Unimux: settings, sessions, scrollback) is kept, as installers usually do.
 */

function escapedForms(p: string): string[] {
  return [p, JSON.stringify(p).slice(1, -1)].map((s) => s.toLowerCase());
}

/** Whether an agent's config file holds hooks that run this install. */
export function hooksPointInto(agent: HookAgent, text: string, install: { execPath: string; cliScript: string }): boolean {
  const lower = text.toLowerCase();
  const forms = [...escapedForms(install.execPath), ...escapedForms(install.cliScript)];
  if (forms.some((f) => lower.includes(f))) return true;
  // A packaged build's Gemini hooks run `unimux hook gemini <event>` from PATH (see geminiCommand).
  return agent === 'gemini' && /(^|[\s"])unimux hook gemini\b/i.test(text);
}

export async function runUninstallCleanup(opts: {
  home: string;
  execPath: string;
  cliScript: string;
  env: Record<string, string | undefined>;
}): Promise<string[]> {
  const done: string[] = [];
  const installer = new AgentHookInstaller({ home: opts.home, cli: null, env: opts.env });
  for (const agent of HOOK_AGENTS) {
    let text: string;
    try {
      text = fs.readFileSync(installer.pathFor(agent), 'utf8');
    } catch {
      continue;
    }
    if (!hooksPointInto(agent, text, opts)) continue;
    try {
      const result = installer.apply(agent, 'uninstall');
      if (result.ok) done.push(`hooks:${agent}`);
    } catch {
      // keep going: the other agents and the Explorer entry
    }
  }
  const { explorerKey } = appIdentity(true);
  const command = await readExplorerMenuCommand(explorerKey);
  if (command && command.toLowerCase().includes(opts.execPath.toLowerCase())) {
    await applyExplorerMenu(false, { exe: opts.execPath, appArgs: [], key: explorerKey });
    done.push('explorer-menu');
  }
  return done;
}
