import path from 'node:path';
import type { WorktreeAgent } from '../../src/shared/types';
import { findAgentById, SHELL_AGENT_ID } from '../../src/shared/agents';
import { isWorktreeAgent, type WorktreeStatus } from '../../src/shared/worktrees';
import type { MuxStateManager } from '../main/muxState';
import { createWorktree, removeWorktree, worktreeStatus } from '../main/worktreeManager';

/**
 * D1: New Agent + Worktree (Ctrl+Shift+N) and closing such a workspace. Runs in the host:
 * the renderer asks through `worktree:*` app methods.
 */

export interface WorktreeActionDeps {
  mux: Pick<MuxStateManager, 'createWorkspace' | 'getWorkspace' | 'closeWorkspace' | 'getSettings'>;
  killSurface(surfaceId: string): void;
  /** Types `command` + Enter into the surface's shell once it's at its prompt (never into a running command). */
  typeAtPrompt(surfaceId: string, command: string): Promise<void>;
  log?(message: string): void;
}

/**
 * Types `command` and Enter (CR: PowerShell's PSReadLine takes LF as "add a line") into a
 * shell once it's at its prompt, never into a command running there. Without shell integration
 * the phase stays unknown and the command is typed after the wait.
 */
export async function typeCommandAtPrompt(
  shell: { phase(): 'prompt' | 'running' | undefined; waitForPrompt(): Promise<void>; write(data: string): boolean },
  command: string,
): Promise<void> {
  if (shell.phase() !== 'prompt') await shell.waitForPrompt();
  if (shell.phase() === 'running') throw new Error('a command is already running in the new pane');
  if (!shell.write(`${command}\r`)) throw new Error("the pane's shell isn't running");
}

/**
 * `git worktree add`, then a new workspace whose folder is the worktree, then the agent typed
 * into its first shell. Nothing is created when git refuses.
 */
export async function createWorktreeAgent(
  deps: WorktreeActionDeps,
  opts: { repoPath: string; branch: string; agent: WorktreeAgent },
): Promise<{ workspaceId: string; surfaceId: string; path: string }> {
  if (!isWorktreeAgent(opts.agent)) throw new Error(`Unknown agent: ${String(opts.agent)}`);
  // E0: any agent in the list (Settings -> Agents); checked before git creates anything.
  const def = opts.agent === SHELL_AGENT_ID ? undefined : findAgentById(deps.mux.getSettings().agents, opts.agent);
  if (opts.agent !== SHELL_AGENT_ID && !def) throw new Error(`Unknown agent: ${opts.agent} (not in Settings -> Agents)`);
  if (typeof opts.repoPath !== 'string' || !path.isAbsolute(opts.repoPath)) {
    throw new Error('Pick the repo folder (a full path)');
  }
  const wt = await createWorktree({ repoPath: opts.repoPath, branch: opts.branch });
  const { workspace, surface } = deps.mux.createWorkspace({
    cwd: wt.path,
    title: wt.branch,
    worktree: {
      repoRoot: wt.repoRoot,
      path: wt.path,
      branch: wt.branch,
      ...(wt.baseBranch ? { baseBranch: wt.baseBranch } : {}),
      agent: opts.agent,
    },
  });
  const command = def?.command;
  if (command && surface.type === 'terminal') {
    deps.typeAtPrompt(surface.id, command).catch((err) => deps.log?.(`couldn't start ${command}: ${String(err)}`));
  }
  return { workspaceId: workspace.id, surfaceId: surface.id, path: wt.path };
}

/** The close dialog's warnings: the worktree's state, or null for a workspace without one. */
export async function worktreeWorkspaceStatus(
  deps: Pick<WorktreeActionDeps, 'mux'>,
  workspaceId: string,
): Promise<(WorktreeStatus & { path: string; branch: string }) | null> {
  const wt = deps.mux.getWorkspace(workspaceId)?.worktree;
  if (!wt) return null;
  const status = await worktreeStatus(wt.path, wt.baseBranch);
  return { ...status, path: wt.path, branch: wt.branch };
}

/**
 * Closes the workspace (its shells first, which on Windows hold the folder), then removes the
 * worktree when asked. The branch is kept. A removal git refuses leaves the folder and says why.
 */
export async function closeWorktreeWorkspace(
  deps: WorktreeActionDeps,
  workspaceId: string,
  opts: { remove: boolean; force: boolean },
): Promise<{ closed: boolean; removed: boolean; error?: string }> {
  const ws = deps.mux.getWorkspace(workspaceId);
  if (!ws || ws.id !== workspaceId) return { closed: false, removed: false, error: 'Workspace not found' };
  const wt = ws.worktree;
  for (const sid of deps.mux.closeWorkspace(workspaceId)) deps.killSurface(sid);
  if (!opts.remove || !wt) return { closed: true, removed: false };
  try {
    await removeWorktree(wt.repoRoot, wt.path, { force: opts.force });
    return { closed: true, removed: true };
  } catch (err) {
    return { closed: true, removed: false, error: err instanceof Error ? err.message : String(err) };
  }
}
