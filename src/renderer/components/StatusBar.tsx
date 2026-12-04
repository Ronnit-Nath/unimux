import React from 'react';
import { collectPanes, findPane } from '@shared/splitTree';
import { PANE_STATES, STATE_COLORS, paneStateCounts } from '@shared/paneStates';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * B1 bottom status bar: a mode block, the workspace and "pane n of m" on the left; a count per
 * pane state on the right ("1 waiting · 1 running · 1 error · 1 idle").
 */
export const StatusBar: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  if (!snapshot) return null;

  const ws = snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId) ?? snapshot.workspaces[0];
  const panes = ws ? collectPanes(ws.root) : [];
  const paneIndex = ws ? Math.max(0, panes.findIndex((p) => p.id === ws.focusedPaneId)) : 0;
  const focusedPane = ws ? findPane(ws.root, ws.focusedPaneId) : null;
  const focusedSurface = focusedPane ? snapshot.surfaces[focusedPane.activeSurfaceId] : undefined;
  const mode = ws?.zoomedPaneId ? 'ZOOM' : focusedSurface?.type === 'browser' ? 'WEB' : 'TERM';
  const counts = paneStateCounts(snapshot);

  return (
    <footer
      className="status-bar"
      data-region="statusbar"
      // E12: F6 can land here even when every count is 0 (its buttons are then disabled).
      tabIndex={-1}
      aria-label={`Status: ${ws ? `${ws.customTitle ?? ws.title}, pane ${paneIndex + 1} of ${panes.length}; ` : ''}${PANE_STATES.map((s) => `${counts[s]} ${s}`).join(', ')}`}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: '100%', minWidth: 0 }}>
        <span className="status-mode">{mode}</span>
        {ws && (
          <>
            <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {ws.customTitle ?? ws.title}
            </span>
            <span className="tabular">
              pane {paneIndex + 1} of {panes.length}
            </span>
          </>
        )}
      </div>

      <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {PANE_STATES.map((state, i) => (
          <React.Fragment key={state}>
            {i > 0 && <span style={{ color: 'var(--text-muted)' }}>·</span>}
            <button
              type="button"
              className="state-count"
              data-state-count-group={state}
              disabled={counts[state] === 0}
              title={counts[state] > 0 ? `Go to the next ${state} pane (oldest first)` : undefined}
              onClick={() => void window.unimux.focusNextInState(state)}
            >
              <span data-state-count={state} style={{ color: STATE_COLORS[state], fontWeight: 600 }}>
                {counts[state]}
              </span>{' '}
              {state}
            </button>
          </React.Fragment>
        ))}
      </div>
    </footer>
  );
};
