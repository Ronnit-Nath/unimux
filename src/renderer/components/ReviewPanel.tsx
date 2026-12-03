import React, { useCallback, useEffect, useState } from 'react';
import { GitCompare, RefreshCw } from 'lucide-react';
import { sideBySide, type FileDiff } from '@shared/diff';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';

type Review = Awaited<ReturnType<typeof window.unimux.reviewDiff>>;

const STATUS_LETTER: Record<FileDiff['status'], string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' };

/**
 * E1: review an agent's work. The workspace's changes since its branch left the base branch
 * (worktree workspaces) or against HEAD, as a file list and a side-by-side view, with Commit,
 * Push, Open PR (GitHub CLI) and Discard (asks first).
 */
export const ReviewPanel: React.FC = () => {
  const workspaceId = useMuxStore((s) => s.reviewWorkspaceId);
  if (!workspaceId) return null;
  return <Review key={workspaceId} workspaceId={workspaceId} />;
};

const Review: React.FC<{ workspaceId: string }> = ({ workspaceId }) => {
  const close = () => useMuxStore.getState().setReviewWorkspaceId(null);
  const title = useMuxStore((s) => {
    const ws = s.snapshot?.workspaces.find((w) => w.id === workspaceId);
    return ws ? (ws.customTitle ?? ws.title) : '';
  });
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await window.unimux.reviewDiff(workspaceId);
      setReview(r);
      setSelected((cur) => (cur && r.files.some((f) => f.path === cur) ? cur : (r.files[0]?.path ?? null)));
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (name: string, fn: () => Promise<string | void>) => {
    setBusy(name);
    setError(null);
    setInfo(null);
    try {
      const done = await fn();
      if (done) setInfo(done);
      await load();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const file = review?.files.find((f) => f.path === selected) ?? null;
  const totals = review?.files.reduce((t, f) => ({ add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 });

  return (
    <Modal title={`Review ${title}`} icon={<GitCompare size={16} style={{ color: 'var(--accent)' }} />} width={1180} busy={busy !== null} onClose={close}>
      <div className="review-bar">
        <span className="tabular">
          {review ? (
            <>
              <b>{review.branch}</b> vs <b>{review.baseLabel}</b> · {review.files.length} {review.files.length === 1 ? 'file' : 'files'} ·{' '}
              <span style={{ color: 'var(--success)' }}>+{totals?.add}</span> <span style={{ color: 'var(--danger)' }}>−{totals?.del}</span>
              {review.uncommitted > 0 && ` · ${review.uncommitted} uncommitted`}
              {review.truncated && ' · only the first 300 files are shown'}
            </>
          ) : (
            'Reading changes…'
          )}
        </span>
        <button type="button" className="icon-btn" aria-label="Refresh" title="Refresh" onClick={() => void load()}>
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="review-body">
        <div className="review-files" role="listbox" aria-label="Changed files">
          {review?.files.length === 0 && <div className="tree-note">No changes</div>}
          {review?.files.map((f) => (
            <button
              key={f.path}
              type="button"
              role="option"
              aria-selected={f.path === selected}
              className="review-file"
              data-review-file={f.path}
              data-status={f.status}
              title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
              onClick={() => setSelected(f.path)}
            >
              <span className="review-status">{STATUS_LETTER[f.status]}</span>
              <span className="review-path">{f.path}</span>
              <span className="tabular review-counts">
                {f.binary ? 'bin' : (
                  <>
                    <span style={{ color: 'var(--success)' }}>+{f.additions}</span> <span style={{ color: 'var(--danger)' }}>−{f.deletions}</span>
                  </>
                )}
              </span>
            </button>
          ))}
        </div>
        <div className="review-diff" aria-label={file ? `Changes in ${file.path}` : 'Changes'}>
          {file && <FileSideBySide file={file} />}
        </div>
      </div>

      <div className="review-actions">
        <textarea
          name="commit-message"
          className="dialog-input"
          rows={2}
          placeholder={review && review.uncommitted === 0 ? 'Nothing to commit' : 'Commit message'}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          style={{ flex: 1, resize: 'vertical', fontFamily: 'inherit' }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="dialog-btn dialog-btn-primary"
              disabled={busy !== null || !message.trim() || !review || review.uncommitted === 0}
              onClick={() =>
                void act('commit', async () => {
                  await window.unimux.reviewCommit(workspaceId, message);
                  setMessage('');
                  return 'Committed';
                })
              }
            >
              Commit
            </button>
            <button
              type="button"
              className="dialog-btn"
              disabled={busy !== null}
              onClick={() =>
                void act('push', async () => {
                  await window.unimux.reviewPush(workspaceId);
                  return `Pushed ${review?.branch ?? ''}`;
                })
              }
            >
              Push
            </button>
            <button
              type="button"
              className="dialog-btn"
              disabled={busy !== null || !review?.ghAvailable}
              title={review?.ghAvailable ? 'gh pr create --fill (push the branch first)' : "Needs the GitHub CLI (gh) on PATH: https://cli.github.com"}
              onClick={() =>
                void act('pr', async () => {
                  const { url } = await window.unimux.reviewOpenPr(workspaceId);
                  window.unimux.openExternalUrl(url);
                  return `Pull request: ${url}`;
                })
              }
            >
              Open PR
            </button>
            <button type="button" className="dialog-btn dialog-btn-danger" disabled={busy !== null || !review || review.uncommitted === 0} onClick={() => setConfirmDiscard(true)}>
              Discard…
            </button>
          </span>
          {busy && <span className="review-note">Working…</span>}
        </div>
      </div>
      {confirmDiscard && review && (
        <div className="review-confirm" data-discard-confirm role="alert">
          <span style={{ flex: 1 }}>
            Discard {review.uncommitted} uncommitted {review.uncommitted === 1 ? 'change' : 'changes'} (new files too)? Commits stay. This can't be undone.
          </span>
          <button type="button" className="dialog-btn" onClick={() => setConfirmDiscard(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="dialog-btn dialog-btn-danger"
            onClick={() => {
              setConfirmDiscard(false);
              void act('discard', async () => {
                await window.unimux.reviewDiscard(workspaceId);
                return 'Discarded the uncommitted changes';
              });
            }}
          >
            Discard changes
          </button>
        </div>
      )}
      {(error || info) && (
        <div className={error ? 'dialog-error review-message' : 'review-message'} role={error ? 'alert' : 'status'}>
          {error ?? info}
        </div>
      )}
    </Modal>
  );
};

const FileSideBySide: React.FC<{ file: FileDiff }> = ({ file }) => {
  if (file.binary) return <div className="tree-note">Binary file (or too large to show)</div>;
  if (file.hunks.length === 0) return <div className="tree-note">{file.status === 'renamed' ? `Renamed from ${file.oldPath}` : 'No line changes'}</div>;
  return (
    <table className="review-table">
      {/* Fixed layout takes widths from the first row, the full-width hunk header: set them here. */}
      <colgroup>
        <col style={{ width: 44 }} />
        <col />
        <col style={{ width: 44 }} />
        <col />
      </colgroup>
      <tbody>
        {file.hunks.map((hunk, h) => (
          <React.Fragment key={h}>
            <tr className="review-hunk">
              <td colSpan={4}>{hunk.header}</td>
            </tr>
            {sideBySide(hunk).map((row, i) => (
              <tr key={i}>
                <td className="review-no">{row.left?.oldNo ?? ''}</td>
                <td className="review-code" data-side="left" data-type={row.left?.type ?? 'empty'}>
                  {row.left?.text ?? ''}
                </td>
                <td className="review-no">{row.right?.newNo ?? ''}</td>
                <td className="review-code" data-side="right" data-type={row.right?.type ?? 'empty'}>
                  {row.right?.text ?? ''}
                </td>
              </tr>
            ))}
          </React.Fragment>
        ))}
      </tbody>
    </table>
  );
};
