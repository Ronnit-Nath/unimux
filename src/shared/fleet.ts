import { agentEntries } from './paneStates';
import type { GitStatusInfo, MuxStateSnapshot, PaneState, TerminalSurface, Workspace } from './types';

/** D2: the fleet view (Ctrl+Shift+A), a grid of every agent across workspaces. */

export type FleetFilter = 'all' | PaneState;

export const FLEET_FILTERS: readonly FleetFilter[] = ['all', 'waiting', 'running', 'error', 'idle'];

/** Waiting agents first (they need you), then errors, then running, then idle. */
const STATE_ORDER: Record<PaneState, number> = { waiting: 0, error: 1, running: 2, idle: 3 };

export interface FleetEntry {
  surface: TerminalSurface;
  workspace: Workspace;
  paneId: string;
  state: PaneState;
  /** When the agent entered `state`. */
  since: number;
  message?: string;
  agentName?: string;
  /** The agent's workspace's git status (branch, dirty, ahead). */
  git?: GitStatusInfo;
}

type FleetSnapshot = Pick<MuxStateSnapshot, 'workspaces' | 'surfaces' | 'metadata'>;

function allEntries(snapshot: FleetSnapshot): FleetEntry[] {
  return agentEntries(snapshot)
    .map(({ surface, workspace, paneId }, layoutIndex) => ({
      entry: {
        surface,
        workspace,
        paneId,
        state: surface.agent!.state,
        since: surface.agent!.since,
        message: surface.agent!.message,
        agentName: surface.agent!.agentName,
        git: snapshot.metadata[workspace.id]?.git,
      } satisfies FleetEntry,
      layoutIndex,
    }))
    .sort(
      (a, b) =>
        STATE_ORDER[a.entry.state] - STATE_ORDER[b.entry.state] ||
        a.entry.since - b.entry.since ||
        a.layoutIndex - b.layoutIndex,
    )
    .map((x) => x.entry);
}

/** Every agent pane, waiting first and oldest first within a state, optionally one state only. */
export function fleetEntries(snapshot: FleetSnapshot, filter: FleetFilter = 'all'): FleetEntry[] {
  const entries = allEntries(snapshot);
  return filter === 'all' ? entries : entries.filter((e) => e.state === filter);
}

export function fleetCounts(snapshot: FleetSnapshot): Record<FleetFilter, number> {
  const counts: Record<FleetFilter, number> = { all: 0, waiting: 0, running: 0, error: 0, idle: 0 };
  for (const e of allEntries(snapshot)) {
    counts.all++;
    counts[e.state]++;
  }
  return counts;
}

export interface GitBadge {
  kind: 'branch' | 'dirty' | 'ahead' | 'base';
  text: string;
}

/**
 * Branch, uncommitted changes, ahead/behind its upstream, and (for a worktree branch, which
 * usually has no upstream yet) commits its base branch doesn't have.
 */
export function gitBadges(git: GitStatusInfo | undefined, baseBranch?: string): GitBadge[] {
  if (!git) return [];
  const out: GitBadge[] = [{ kind: 'branch', text: git.branch }];
  if (git.dirty) out.push({ kind: 'dirty', text: 'dirty' });
  if (git.ahead > 0 || git.behind > 0) {
    out.push({ kind: 'ahead', text: [git.ahead > 0 ? `↑${git.ahead}` : '', git.behind > 0 ? `↓${git.behind}` : ''].filter(Boolean).join(' ') });
  }
  if (git.aheadOfBase && git.aheadOfBase > 0) {
    out.push({ kind: 'base', text: `+${git.aheadOfBase} vs ${baseBranch ?? 'base'}` });
  }
  return out;
}
