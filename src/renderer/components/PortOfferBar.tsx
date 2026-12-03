import React from 'react';
import { Globe, X } from 'lucide-react';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E4: a dev server started listening in this workspace: offer (once per port) to open it in a
 * browser split. Shown over the workspace's bottom-right corner until opened or dismissed.
 */
export const PortOfferBar: React.FC<{ workspaceId: string; ports: readonly number[] }> = ({ workspaceId, ports }) => {
  if (ports.length === 0) return null;
  const report = (err: unknown) => useMuxStore.getState().showNotice(ipcErrorMessage(err));
  return (
    <div className="port-offers" role="region" aria-label="New dev servers">
      {ports.map((port) => (
        <div key={port} className="port-offer" role="status">
          <Globe size={14} aria-hidden="true" style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span className="port-offer-text">
            A dev server is listening on <code>localhost:{port}</code>
          </span>
          <button type="button" className="dialog-btn dialog-btn-primary" onClick={() => window.unimux.openPortOffer(workspaceId, port).catch(report)}>
            Open in browser split
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Dismiss localhost:${port}`}
            title="Dismiss"
            onClick={() => window.unimux.dismissPortOffer(workspaceId, port).catch(report)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
};
