import { collectPanes, collectSurfaceIds, findPaneBySurfaceId } from '@shared/splitTree';
import { closeFolderWork } from '@shared/folders';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { pinnedReason } from './paneActions';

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
  // E11: a pinned pane keeps its last tab.
  const pane = ws ? findPaneBySurfaceId(ws.root, surfaceId) : null;
  if (ws && pane && pane.surfaceIds.length === 1) {
    const why = pinnedReason(ws.id, pane.id);
    if (why) return void useMuxStore.getState().showNotice(why);
  }
  if (ws?.worktree && collectSurfaceIds(ws.root).length === 1) ask(ws.id);
  else void window.unimux.closeSurface(surfaceId);
}

export function requestClosePane(workspaceId: string, paneId: string): void {
  const why = pinnedReason(workspaceId, paneId);
  if (why) return void useMuxStore.getState().showNotice(why);
  const ws = useMuxStore.getState().snapshot?.workspaces.find((w) => w.id === workspaceId);
  if (ws?.worktree && collectPanes(ws.root).length === 1) ask(ws.id);
  else void window.unimux.closePane(workspaceId, paneId);
}

/**
 * E14: Close Folder closes the workspace, asking first when agents or commands run there
 * (CloseFolderDialog). A worktree workspace then still asks keep or remove.
 */
export function requestCloseFolder(workspaceId: string, opts: { confirmed?: boolean } = {}): void {
  const snap = useMuxStore.getState().snapshot;
  if (!snap) return;
  const work = closeFolderWork(snap, workspaceId);
  if (!opts.confirmed && work.agents + work.commands > 0) {
    useMuxStore.getState().setCloseFolderId(workspaceId);
    return;
  }
  requestCloseWorkspace(workspaceId);
}
