import React from 'react';
import { FolderX } from 'lucide-react';
import { closeFolderWork } from '@shared/folders';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { requestCloseFolder } from '@renderer/services/closeActions';
import { Modal } from './Modal';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** E14: Close Folder while agents or commands run in the workspace: closing stops them. */
export const CloseFolderDialog: React.FC = () => {
  const workspaceId = useMuxStore((s) => s.closeFolderId);
  const snapshot = useMuxStore((s) => s.snapshot);
  const setId = useMuxStore((s) => s.setCloseFolderId);
  if (!workspaceId || !snapshot) return null;
  const ws = snapshot.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return null;
  const { agents, commands } = closeFolderWork(snapshot, workspaceId);
  const what = [agents > 0 ? plural(agents, 'agent') : '', commands > 0 ? plural(commands, 'command') : '']
    .filter(Boolean)
    .join(' and ');
  const close = () => setId(null);
  return (
    <Modal title={`Close ${ws.customTitle ?? ws.title}?`} icon={<FolderX size={16} style={{ color: 'var(--warning)' }} />} onClose={close}>
      <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
        <div>
          {what} {agents + commands === 1 ? 'is' : 'are'} running in this workspace. Closing the folder stops{' '}
          {agents + commands === 1 ? 'it' : 'them'}.
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="dialog-btn dialog-btn-danger"
            onClick={() => {
              close();
              requestCloseFolder(workspaceId, { confirmed: true });
            }}
          >
            Close Folder
          </button>
        </div>
      </div>
    </Modal>
  );
};
