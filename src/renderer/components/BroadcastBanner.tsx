import React from 'react';
import { Radio } from 'lucide-react';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { startBroadcast, stopBroadcast, toggleBroadcastSurface } from '@renderer/services/broadcast';

const panes = (n: number) => `${n} pane${n === 1 ? '' : 's'}`;

/** E7: the banner above the panes while choosing panes for broadcast input, and while it's on. */
export const BroadcastBanner: React.FC = () => {
  const bc = useMuxStore((s) => s.broadcast);
  const { hint } = useShortcutHint();
  const stopKey = hint('stop-broadcast') || 'Esc';
  if (!bc) return null;
  if (bc.phase === 'choosing') {
    return (
      <div className="broadcast-banner choosing" role="status">
        <Radio size={14} aria-hidden="true" />
        <span className="broadcast-text">
          Broadcast input: tick the panes to type into ({panes(bc.surfaceIds.length)} chosen).
        </span>
        <button type="button" className="dialog-btn dialog-btn-primary" disabled={bc.surfaceIds.length < 2} onClick={() => startBroadcast()}>
          Start
        </button>
        <button type="button" className="dialog-btn" onClick={stopBroadcast}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="broadcast-banner on" role="status">
      <Radio size={14} aria-hidden="true" />
      <span className="broadcast-text">
        Broadcasting to {panes(bc.surfaceIds.length)}: what you type in one of them goes to all of them. {stopKey} stops.
      </span>
      <button type="button" className="dialog-btn" onClick={stopBroadcast}>
        Stop
      </button>
    </div>
  );
};

/** E7: in a terminal pane's header: a checkbox while choosing, a badge while broadcasting to it. */
export const BroadcastToggle: React.FC<{ surfaceId: string }> = ({ surfaceId }) => {
  const bc = useMuxStore((s) => s.broadcast);
  if (!bc) return null;
  const chosen = bc.surfaceIds.includes(surfaceId);
  if (bc.phase === 'choosing') {
    return (
      <label className="broadcast-toggle" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={chosen} onChange={() => toggleBroadcastSurface(surfaceId)} />
        Broadcast
      </label>
    );
  }
  if (!chosen) return null;
  return (
    <span className="broadcast-badge" title="What you type here goes to every broadcast pane">
      <Radio size={11} aria-hidden="true" /> Broadcast
    </span>
  );
};
