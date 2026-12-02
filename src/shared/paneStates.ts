import { collectPanes } from './splitTree';
import type { MuxStateSnapshot, PaneState, TerminalSurface, Workspace } from './types';

export const PANE_STATES: readonly PaneState[] = ['waiting', 'running', 'error', 'idle'];

/** Text glyph per state. The UI draws running as an animated spinner (StateGlyph); ◐ is its text form. */
export const STATE_GLYPHS: Record<PaneState, string> = {
  waiting: '●',
  running: '◐',
  error: '✕',
  idle: '○',
};

/** CSS colour per state (theme tokens wait / run / err / dim). */
export const STATE_COLORS: Record<PaneState, string> = {
  waiting: 'var(--warning)',
  running: 'var(--success)',
  error: 'var(--danger)',
  idle: 'var(--text-secondary)',
};

export const MESSAGE_MAX = 160;

/** The first non-empty line, trimmed and capped: messages never carry more than one line. */
export function oneLine(text: string | undefined, max = MESSAGE_MAX): string | undefined {
  if (!text) return undefined;
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export interface AgentEntry {
  surface: TerminalSurface;
  workspace: Workspace;
  paneId: string;
}

/** Every agent pane (terminal surface with a state), in layout order. */
export function agentEntries(snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>, workspaceId?: string): AgentEntry[] {
  const out: AgentEntry[] = [];
  for (const workspace of snapshot.workspaces) {
    if (workspaceId && workspace.id !== workspaceId) continue;
    for (const pane of collectPanes(workspace.root)) {
      for (const sid of pane.surfaceIds) {
        const surface = snapshot.surfaces[sid];
        if (surface?.type === 'terminal' && surface.agent) out.push({ surface, workspace, paneId: pane.id });
      }
    }
  }
  return out;
}

export function paneStateCounts(snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>): Record<PaneState, number> {
  const counts: Record<PaneState, number> = { waiting: 0, running: 0, error: 0, idle: 0 };
  for (const { surface } of agentEntries(snapshot)) counts[surface.agent!.state]++;
  return counts;
}

/**
 * The pane to focus next among those in `state`, oldest in that state first (B3): the one
 * after `currentSurfaceId` in that order, wrapping, or the oldest when the current pane isn't
 * in that state. Null when no pane is.
 */
export function nextSurfaceInState(
  snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>,
  state: PaneState,
  currentSurfaceId: string | undefined,
): string | null {
  const ordered = agentEntries(snapshot)
    .map((e, layoutIndex) => ({ id: e.surface.id, since: e.surface.agent!.since, state: e.surface.agent!.state, layoutIndex }))
    .filter((e) => e.state === state)
    .sort((a, b) => a.since - b.since || a.layoutIndex - b.layoutIndex);
  if (ordered.length === 0) return null;
  const idx = ordered.findIndex((e) => e.id === currentSurfaceId);
  return ordered[(idx + 1) % ordered.length].id;
}

/** "45s", "3m", "2h". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}
