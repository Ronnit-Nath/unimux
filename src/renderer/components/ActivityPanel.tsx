import React, { useEffect, useState } from 'react';
import { Download, History } from 'lucide-react';
import { activityClock, activityRows, formatActivityText, type ActivityEntry } from '@shared/activity';
import { collectPanes } from '@shared/splitTree';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';

/**
 * E9: an agent pane's activity: state changes with how long each lasted, notifications and
 * exits, newest at the bottom. Refreshes every 5 s while open; Export writes a .txt file.
 */
export const ActivityPanel: React.FC = () => {
  const surfaceId = useMuxStore((s) => s.activitySurfaceId);
  const snapshot = useMuxStore((s) => s.snapshot);
  const setSurfaceId = useMuxStore((s) => s.setActivitySurfaceId);
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    setEntries(null);
    setError(null);
    if (!surfaceId) return;
    let alive = true;
    const load = () =>
      window.unimux
        .activityGet(surfaceId)
        .then((e) => {
          if (!alive) return;
          setEntries(e);
          setNow(Date.now());
        })
        .catch((err: unknown) => alive && setError(ipcErrorMessage(err)));
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [surfaceId]);

  if (!surfaceId || !snapshot) return null;
  const surface = snapshot.surfaces[surfaceId];
  const ws = snapshot.workspaces.find((w) => collectPanes(w.root).some((p) => p.surfaceIds.includes(surfaceId)));
  const agent = surface?.type === 'terminal' ? (surface.agent?.agentName ?? surface.restoredAgent?.agentName) : undefined;
  const title = [ws ? (ws.customTitle ?? ws.title) : (surface?.title ?? 'pane'), agent ? `(${agent})` : ''].filter(Boolean).join(' ');
  const close = () => setSurfaceId(null);
  const rows = entries ? activityRows(entries, now) : [];

  const exportText = async () => {
    try {
      const safe = title.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'pane';
      const file = await window.unimux.saveText(`${safe}-activity.txt`, formatActivityText(title, entries ?? [], Date.now()));
      if (file) useMuxStore.getState().showNotice(`Saved ${file}`);
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  };

  return (
    <Modal title={`Activity: ${title}`} icon={<History size={16} style={{ color: 'var(--accent)' }} />} width={620} onClose={close}>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5, minHeight: 0 }}>
        {error && (
          <div role="alert" style={{ color: 'var(--danger)' }}>
            {error}
          </div>
        )}
        {entries && rows.length === 0 && <div style={{ color: 'var(--text-secondary)' }}>Nothing yet: state changes and notifications for this pane show here.</div>}
        {rows.length > 0 && (
          <ol className="activity-list" aria-label="Activity, oldest first">
            {rows.map((r, i) => (
              <li key={i} data-kind={r.kind} data-state={r.state} data-level={r.level}>
                <time dateTime={new Date(r.at).toISOString()}>{activityClock(r.at)}</time>
                <span className="activity-text">{r.text}</span>
              </li>
            ))}
          </ol>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={!entries} onClick={() => void exportText()}>
            <Download size={12} /> Export as text…
          </button>
          <button type="button" className="dialog-btn" onClick={close}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
};
