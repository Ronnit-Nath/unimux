import React from 'react';
import { findPane } from '@shared/splitTree';
import { agentEntries, formatDuration } from '@shared/paneStates';
import type { TerminalSurface, Workspace } from '@shared/types';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { useNow } from '@renderer/hooks/useNow';
import { StateGlyph, stateLabel } from './StateGlyph';
import { AgentDot } from './AgentListEditor';
import { findAgentByName } from '@shared/agents';

/** B1: one card per agent of a workspace, shown under the active workspace in the sidebar. */
export const AgentsSection: React.FC<{ workspace: Workspace }> = ({ workspace }) => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const now = useNow(5000);
  if (!snapshot) return null;
  const entries = agentEntries(snapshot, workspace.id);
  if (entries.length === 0) return null;

  const isActiveWs = snapshot.activeWorkspaceId === workspace.id;
  const focusedSurfaceId = isActiveWs ? findPane(workspace.root, workspace.focusedPaneId)?.activeSurfaceId : undefined;
  const branch = snapshot.metadata[workspace.id]?.git?.branch;
  // E1: uncommitted changes in the agent's folder: a badge that opens the review.
  const dirty = snapshot.metadata[workspace.id]?.git?.dirty === true;
  const unreadBySurface = new Map<string, number>();
  for (const n of snapshot.notifications) {
    if (!n.read && n.surfaceId) unreadBySurface.set(n.surfaceId, (unreadBySurface.get(n.surfaceId) ?? 0) + 1);
  }

  return (
    <section aria-label="Agents" style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 0 4px 6px' }}>
      <div className="section-label" style={{ padding: '4px 2px' }}>
        Agents
      </div>
      {entries.map(({ surface }) => (
        <AgentCard
          key={surface.id}
          surface={surface}
          focused={surface.id === focusedSurfaceId}
          branch={branch}
          unread={unreadBySurface.get(surface.id) ?? (surface.hasUnread ? 1 : 0)}
          now={now}
          onReview={dirty ? () => useMuxStore.getState().setReviewWorkspaceId(workspace.id) : undefined}
        />
      ))}
    </section>
  );
};

const AgentCard: React.FC<{
  surface: TerminalSurface;
  focused: boolean;
  branch?: string;
  unread: number;
  now: number;
  onReview?: () => void;
}> = ({ surface, focused, branch, unread, now, onReview }) => {
  const agent = surface.agent!;
  // E0: the agent's name and colour from Settings -> Agents.
  const def = findAgentByName(useMuxStore((s) => s.snapshot?.settings.agents) ?? [], agent.agentName);
  const meta = [def?.name ?? agent.agentName ?? 'agent', branch, formatDuration(now - agent.since)].filter(Boolean).join(' · ');
  return (
    <div
      className="agent-card"
      data-agent-card={surface.id}
      data-state={agent.state}
      data-focused={focused ? 'true' : 'false'}
      role="button"
      tabIndex={0}
      onClick={() => void window.unimux.selectSurface(surface.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void window.unimux.selectSurface(surface.id);
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <AgentDot color={def?.color} />
          <span className="agent-card-title">{surface.customTitle ?? surface.title}</span>
        </span>
        {unread > 0 ? (
          <span
            className="tabular"
            aria-label={`${unread} unread`}
            style={{
              minWidth: 16,
              height: 16,
              padding: '0 5px',
              borderRadius: 999,
              background: 'var(--warning)',
              color: 'var(--on-state)',
              fontSize: 10.5,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {unread}
          </span>
        ) : agent.state === 'error' ? (
          <span
            aria-label="Error"
            style={{
              padding: '0 6px',
              borderRadius: 999,
              background: 'var(--danger)',
              color: 'var(--on-state)',
              fontSize: 10.5,
              fontWeight: 700,
              lineHeight: '16px',
              flexShrink: 0,
            }}
          >
            ✕ err
          </span>
        ) : (
          <StateGlyph state={agent.state} />
        )}
      </div>
      <div className="agent-card-message" title={agent.message}>
        {agent.message ?? stateLabel(agent.state)}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div className="agent-card-meta tabular">{meta}</div>
        {onReview && (
          <button
            type="button"
            className="review-badge"
            data-review-badge
            title="Uncommitted changes: review them"
            onClick={(e) => {
              e.stopPropagation();
              onReview();
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            changes
          </button>
        )}
      </div>
    </div>
  );
};

/** The four most useful keys. Reads the live shortcut map, so rebinding updates it. */
export const KEY_ACTIONS: Array<{ action: string; label: string }> = [
  { action: 'command-palette', label: 'Command palette' },
  { action: 'jump-waiting', label: 'Jump to waiting' },
  { action: 'split-right', label: 'Split right' },
  { action: 'new-workspace', label: 'New workspace' },
];

export const KeysSection: React.FC = () => {
  const { hint } = useShortcutHint();
  return (
    <section aria-label="Keys" style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
      <div className="section-label" style={{ marginBottom: 6 }}>
        Keys
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {KEY_ACTIONS.map(({ action, label }) => (
          <div
            key={action}
            data-key-row={action}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
            <span className="kbd-badge">{hint(action) || '—'}</span>
          </div>
        ))}
      </div>
    </section>
  );
};
