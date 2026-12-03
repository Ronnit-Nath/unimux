import { collectPanes, findPaneBySurfaceId } from '@shared/splitTree';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from './ipcError';

/** E11: pane actions shared by the pane menu, the palette and the shortcuts. */

export const reportPaneError = (err: unknown) => useMuxStore.getState().showNotice(ipcErrorMessage(err));

/** Workspace and pane names for a file name ("api-server"). */
function nameFor(surfaceId: string): string {
  const snap = useMuxStore.getState().snapshot;
  const ws = snap?.workspaces.find((w) => collectPanes(w.root).some((p) => p.surfaceIds.includes(surfaceId)));
  const pane = ws ? findPaneBySurfaceId(ws.root, surfaceId) : null;
  const s = snap?.surfaces[surfaceId];
  const parts = [ws ? (ws.customTitle ?? ws.title) : '', pane?.customTitle ?? s?.customTitle ?? ''].filter(Boolean);
  return parts.join('-').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'pane';
}

/** Export Scrollback…: the host's copy of the terminal (up to 5000 lines) into a .txt file. */
export async function exportScrollback(surfaceId: string): Promise<void> {
  try {
    const text = await window.unimux.paneScrollback(surfaceId);
    const file = await window.unimux.saveText(`${nameFor(surfaceId)}-scrollback.txt`, text);
    if (file) useMuxStore.getState().showNotice(`Saved ${file}`);
  } catch (err) {
    reportPaneError(err);
  }
}

/** Why a pane can't close right now (it's pinned), or null. */
export function pinnedReason(workspaceId: string, paneId: string): string | null {
  const ws = useMuxStore.getState().snapshot?.workspaces.find((w) => w.id === workspaceId);
  const pane = ws ? collectPanes(ws.root).find((p) => p.id === paneId) : undefined;
  return pane?.pinned ? `${pane.customTitle ?? 'This pane'} is pinned: unpin it (pane menu) to close it.` : null;
}
