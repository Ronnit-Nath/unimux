import React, { useEffect, useState } from 'react';
import { AlertTriangle, GitBranch } from 'lucide-react';
import { worktreeCloseWarnings, type WorktreeStatus } from '@shared/worktrees';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';

type Status = WorktreeStatus & { path: string; branch: string };

/**
 * D1: closing a worktree workspace. Keep leaves the worktree folder for later; Remove runs
 * `git worktree remove` (forced only after the dirty/unpushed warning was shown). The branch
 * is kept either way.
 */
export const WorktreeCloseDialog: React.FC = () => {
  const workspaceId = useMuxStore((s) => s.closeWorktreeId);
  if (!workspaceId) return null;
  return <CloseForm key={workspaceId} workspaceId={workspaceId} />;
};

const CloseForm: React.FC<{ workspaceId: string }> = ({ workspaceId }) => {
  const setCloseId = useMuxStore((s) => s.setCloseWorktreeId);
  const workspace = useMuxStore((s) => s.snapshot?.workspaces.find((w) => w.id === workspaceId));
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  // Remembered: the workspace leaves the snapshot once it's closed.
  const [info] = useState(() => workspace?.worktree);

  useEffect(() => {
    let live = true;
    window.unimux
      .worktreeStatus(workspaceId)
      .then((s) => live && setStatus(s))
      .catch((err) => live && setStatusError(ipcErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const close = () => setCloseId(null);
  const warnings = status ? worktreeCloseWarnings(status) : [];
  const branch = status?.branch ?? info?.branch ?? '';
  const folder = status?.path ?? info?.path ?? '';

  const finish = async (remove: boolean) => {
    setBusy(true);
    try {
      // Forced only for the work the user was just warned about.
      const res = await window.unimux.closeWorktreeWorkspace(workspaceId, { remove, force: remove && warnings.length > 0 });
      if (res.error) {
        setResult(`The workspace was closed, but the worktree wasn't removed: ${res.error}`);
        setBusy(false);
        return;
      }
      close();
    } catch (err) {
      setResult(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Close ${branch || 'worktree workspace'}`}
      icon={<GitBranch size={16} style={{ color: 'var(--accent)' }} />}
      busy={busy}
      onClose={close}
    >
      <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
        {result ? (
          <>
            <div role="alert" className="dialog-error" style={{ wordBreak: 'break-word' }}>
              {result}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="dialog-btn" onClick={close}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Keep the worktree at <span style={{ color: 'var(--text-primary)', wordBreak: 'break-all' }}>{folder}</span> for later,
              or remove it. The branch <b style={{ color: 'var(--text-primary)' }}>{branch}</b> is kept either way.
            </div>
            {warnings.length > 0 && (
              <div
                data-worktree-warnings
                style={{
                  display: 'flex',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--wait-tint)',
                  border: '1px solid var(--wait-line)',
                }}
              >
                <AlertTriangle size={14} style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div style={{ fontWeight: 600 }}>This worktree has {warnings.join(' and ')}.</div>
                  {status && status.dirty > 0 && (
                    <div style={{ color: 'var(--text-secondary)' }}>Removing it deletes the uncommitted changes.</div>
                  )}
                </div>
              </div>
            )}
            {statusError && <div className="dialog-error">Couldn't read the worktree's status: {statusError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dialog-btn" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className={`dialog-btn${warnings.length > 0 ? ' dialog-btn-danger' : ''}`}
                disabled={busy || (!status && !statusError)}
                onClick={() => void finish(true)}
              >
                Remove worktree
              </button>
              <button type="button" className="dialog-btn dialog-btn-primary" data-autofocus disabled={busy} onClick={() => void finish(false)}>
                Keep worktree
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
