import { explorerRoot } from '@shared/fileTree';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from './ipcError';

/** E3: the File menu's and palette's recipe actions. */

function activeWorkspace() {
  const snap = useMuxStore.getState().snapshot;
  return snap?.workspaces.find((w) => w.id === snap.activeWorkspaceId);
}

/** Open Recipe…: pick the folder with unimux.json (the active workspace's folder first), then preview it. */
export async function openRecipePicker(): Promise<void> {
  const ws = activeWorkspace();
  try {
    const folder = await window.unimux.pickFolder(ws ? explorerRoot(ws) : undefined, 'Open Recipe');
    if (folder) useMuxStore.getState().setRecipeDialog({ mode: 'open', folder });
  } catch (err) {
    useMuxStore.getState().showNotice(ipcErrorMessage(err));
  }
}

/** Save Workspace as Recipe: unimux.json in the workspace's folder; asks before replacing one. */
export async function saveWorkspaceRecipe(workspaceId = activeWorkspace()?.id, overwrite = false): Promise<void> {
  if (!workspaceId) return;
  const store = useMuxStore.getState();
  try {
    const file = await window.unimux.saveRecipe(workspaceId, overwrite);
    store.setRecipeDialog(null);
    store.showNotice(`Saved the workspace as ${file}`);
  } catch (err) {
    const message = ipcErrorMessage(err);
    if (!overwrite && /already has a unimux\.json/.test(message)) store.setRecipeDialog({ mode: 'replace', workspaceId, message });
    else store.showNotice(message);
  }
}
