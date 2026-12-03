import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useMuxStore } from '../store/useMuxStore';
import { ipcErrorMessage } from '../services/ipcError';
import { Modal } from './Modal';

/**
 * The window attached to a background host started by an older build (after an update or a
 * rebuild): newer features answer "unknown method" until it restarts. Asks once per attach;
 * "Restart background host" in the palette asks the same for a current host.
 *
 * Restart stops the host, which saves the layout and scrollback (C2), and starts a new one:
 * the shells start again, agents that were running get Resume on the exit bar.
 */
export const HostUpdateDialog: React.FC = () => {
  const prompt = useMuxStore((s) => s.hostRestartPrompt);
  const setPrompt = useMuxStore((s) => s.setHostRestartPrompt);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const apply = (status: { outdated: string | null }) => {
      setReason(status.outdated);
      const current = useMuxStore.getState().hostRestartPrompt;
      if (status.outdated) {
        if (current === null) useMuxStore.getState().setHostRestartPrompt('updated');
      } else if (current === 'updated') {
        useMuxStore.getState().setHostRestartPrompt(null);
      }
    };
    let alive = true;
    void window.unimux
      .hostStatus()
      .then((s) => alive && apply(s))
      .catch(() => {});
    const off = window.unimux.onHostStatus(apply);
    return () => {
      alive = false;
      off();
    };
  }, []);

  if (!prompt) return null;
  const close = () => {
    setError(null);
    setPrompt(null);
  };
  const restart = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.unimux.restartHost();
      setPrompt(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const updated = prompt === 'updated';
  return (
    <Modal
      title={updated ? 'Unimux was updated' : 'Restart background host'}
      icon={<RefreshCw size={16} style={{ color: 'var(--accent)' }} />}
      busy={busy}
      onClose={close}
    >
      <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
        <div style={{ fontWeight: 600 }}>
          {updated ? 'Unimux was updated, restart the background host?' : 'Restart the background host?'}
        </div>
        {updated && reason && <div style={{ color: 'var(--text-secondary)' }}>{reason} Until it restarts, newer features won't work.</div>}
        <div style={{ color: 'var(--text-secondary)' }}>
          The layout and scrollback are kept. Shells start again; agents that were running get a Resume button.
        </div>
        {error && (
          <div role="alert" style={{ color: 'var(--danger)' }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={busy} onClick={close}>
            {updated ? 'Later' : 'Cancel'}
          </button>
          <button type="button" className="dialog-btn dialog-btn-primary" data-autofocus disabled={busy} onClick={() => void restart()}>
            {busy ? 'Restarting…' : 'Restart'}
          </button>
        </div>
      </div>
    </Modal>
  );
};
