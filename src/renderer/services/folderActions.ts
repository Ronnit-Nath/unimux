import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from './ipcError';

/** E14: the File menu's and palette's folder actions. Errors show as a notice. */

function activeFolder(): string | undefined {
  const snap = useMuxStore.getState().snapshot;
  return snap?.workspaces.find((w) => w.id === snap.activeWorkspaceId)?.cwd;
}

function report(err: unknown): void {
  useMuxStore.getState().showNotice(ipcErrorMessage(err));
}

/** Open Folder (Ctrl+O): pick a folder, then switch to its workspace or create one there. */
export async function openFolderPicker(): Promise<void> {
  try {
    const picked = await window.unimux.pickFolder(activeFolder(), 'Open Folder');
    if (picked) await window.unimux.openFolder(picked);
  } catch (err) {
    report(err);
  }
}

/** Open Recent: a folder from the list (it may have been moved or deleted since). */
export async function openFolderPath(folder: string): Promise<void> {
  try {
    await window.unimux.openFolder(folder);
  } catch (err) {
    report(err);
  }
}

/** Add Folder to Workspace: a shell in another folder, next to the focused pane. */
export async function addFolderPicker(): Promise<void> {
  try {
    const picked = await window.unimux.pickFolder(activeFolder(), 'Add Folder to Workspace');
    if (picked) await window.unimux.addFolderToWorkspace(picked);
  } catch (err) {
    report(err);
  }
}
