import { collectPanes, collectSurfaceIds } from '@shared/splitTree';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * D1: closing a worktree workspace asks whether to keep or remove its worktree. Every close the
 * user starts in the UI goes through these; closes from the CLI keep the worktree.
 */

function workspaceOf(predicate: (ids: string[]) => boolean) {
  const snap = useMuxStore.getState().snapshot;
  return snap?.workspaces.find((w) => predicate(collectSurfaceIds(w.root)));
}

function ask(workspaceId: string): void {
  useMuxStore.getState().setCloseWorktreeId(workspaceId);
}

export function requestCloseWorkspace(workspaceId: string): void {
  const ws = useMuxStore.getState().snapshot?.workspaces.find((w) => w.id === workspaceId);
  if (ws?.worktree) ask(ws.id);
  else void window.unimux.closeWorkspace(workspaceId);
}

/** Closing a workspace's last tab closes the workspace, so a worktree workspace asks first. */
export function requestCloseSurface(surfaceId: string): void {
  const ws = workspaceOf((ids) => ids.includes(surfaceId));
  if (ws?.worktree && collectSurfaceIds(ws.root).length === 1) ask(ws.id);
  else void window.unimux.closeSurface(surfaceId);
}

export function requestClosePane(workspaceId: string, paneId: string): void {
  const ws = useMuxStore.getState().snapshot?.workspaces.find((w) => w.id === workspaceId);
  if (ws?.worktree && collectPanes(ws.root).length === 1) ask(ws.id);
  else void window.unimux.closePane(workspaceId, paneId);
}
