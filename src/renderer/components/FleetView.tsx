import React, { useLayoutEffect, useRef, useState } from 'react';
import { History, LayoutGrid } from 'lucide-react';
import { FLEET_FILTERS, fleetCounts, fleetEntries, gitBadges, type FleetEntry, type FleetFilter } from '@shared/fleet';
import { formatDuration } from '@shared/paneStates';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useNow } from '@renderer/hooks/useNow';
import { Modal } from './Modal';
import { AgentDot } from './AgentListEditor';
import { findAgentByName } from '@shared/agents';
import { StateGlyph, stateLabel } from './StateGlyph';

const FILTER_LABELS: Record<FleetFilter, string> = {
  all: 'All',
  waiting: 'Waiting',
  running: 'Running',
  error: 'Error',
  idle: 'Idle',
};

/**
 * D2 (Ctrl+Shift+A): every agent across workspaces in a grid, waiting ones first. Click (or
 * Enter) jumps to the pane; the chips filter by state; arrow keys move between cards.
 */
export const FleetView: React.FC = () => {
  const open = useMuxStore((s) => s.fleetOpen);
  if (!open) return null;
  return <Fleet />;
};

const Fleet: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setFleetOpen);
  const [filter, setFilter] = useState<FleetFilter>('all');
  const gridRef = useRef<HTMLDivElement | null>(null);
  /** The card that last had the focus, and where it was. */
  const lastFocus = useRef<{ id: string; index: number } | null>(null);
  const now = useNow(5000);

  // A snapshot can move the focused card (its agent changed state: the grid re-sorts, and moving
  // a DOM node blurs it) or remove it (its pane closed). Focus would then fall to <body>, where
  // Esc and the arrow keys reach nothing: put it back on that card, or the one in its place.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const dialog = grid?.closest<HTMLElement>('[role="dialog"]');
    const last = lastFocus.current;
    if (!grid || !dialog || !last || dialog.contains(document.activeElement)) return;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>('[data-fleet-card]'));
    const target = cards.find((c) => c.dataset.fleetCard === last.id) ?? cards[Math.min(last.index, cards.length - 1)] ?? dialog;
    target.focus();
  });

  if (!snapshot) return null;

  const entries = fleetEntries(snapshot, filter);
  const counts = fleetCounts(snapshot);

  const jump = (surfaceId: string) => {
    void window.unimux.selectSurface(surfaceId);
    setOpen(false);
  };

  /** Left/right walk the cards in order; up/down move a whole row (cards on the first row = columns). */
  const onGridKeyDown = (e: React.KeyboardEvent) => {
    const cards = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-fleet-card]') ?? []);
    if (cards.length === 0) return;
    const columns = Math.max(1, cards.filter((c) => c.offsetTop === cards[0].offsetTop).length);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[e.key];
    if (!step) return;
    e.preventDefault();
    const idx = cards.indexOf(document.activeElement as HTMLElement);
    const nextIdx = idx + step;
    // Up/down stop at the edge (nothing above or below); left/right stop at the ends.
    const next = Math.abs(step) > 1 ? cards[nextIdx] : cards[Math.max(0, Math.min(cards.length - 1, nextIdx))];
    next?.focus();
  };

  return (
    <Modal title="Fleet" icon={<LayoutGrid size={16} style={{ color: 'var(--accent)' }} />} width={980} onClose={() => setOpen(false)}>
      <div
        role="toolbar"
        aria-label="Filter by state"
        style={{ display: 'flex', gap: 6, padding: '10px 18px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}
      >
        {FLEET_FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className="fleet-filter tabular"
            data-fleet-filter={f}
            data-state={f}
            aria-pressed={filter === f}
            data-autofocus={counts.all === 0 && f === 'all' ? true : undefined}
            onClick={() => setFilter(f)}
          >
            {FILTER_LABELS[f]} <span className="fleet-filter-count">{counts[f]}</span>
          </button>
        ))}
      </div>
      <div
        ref={gridRef}
        role="group"
        aria-label="Agents"
        onKeyDown={onGridKeyDown}
        style={{
          padding: 14,
          overflowY: 'auto',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
          gap: 8,
          alignContent: 'start',
          minHeight: 160,
        }}
      >
        {entries.length === 0 ? (
          <div data-fleet-empty style={{ gridColumn: '1 / -1', color: 'var(--text-secondary)', fontSize: 12.5, padding: 12, lineHeight: 1.6 }}>
            {counts.all === 0 ? (
              <>
                No agents yet. A pane shows up here when it runs one of the agent programs in Settings (claude, codex, …) or
                reports with <code>unimux status</code>.
              </>
            ) : (
              `No ${FILTER_LABELS[filter].toLowerCase()} agents.`
            )}
          </div>
        ) : (
          entries.map((entry, i) => (
            <FleetCard
              key={entry.surface.id}
              entry={entry}
              now={now}
              autoFocus={i === 0}
              onJump={jump}
              onFocus={() => (lastFocus.current = { id: entry.surface.id, index: i })}
            />
          ))
        )}
      </div>
    </Modal>
  );
};

const FleetCard: React.FC<{
  entry: FleetEntry;
  now: number;
  autoFocus: boolean;
  onJump: (surfaceId: string) => void;
  onFocus: () => void;
}> = ({ entry, now, autoFocus, onJump, onFocus }) => {
  const { surface, workspace, state } = entry;
  const badges = gitBadges(entry.git, workspace.worktree?.baseBranch);
  // E0: the agent's name and colour from Settings -> Agents.
  const def = findAgentByName(useMuxStore((s) => s.snapshot?.settings.agents) ?? [], entry.agentName);
  const meta = [workspace.customTitle ?? workspace.title, def?.name ?? entry.agentName ?? 'agent', formatDuration(now - entry.since)].join(' · ');
  return (
    <div
      role="button"
      tabIndex={0}
      className="agent-card fleet-card"
      data-fleet-card={surface.id}
      data-state={state}
      data-autofocus={autoFocus ? true : undefined}
      onFocus={onFocus}
      onClick={() => onJump(surface.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onJump(surface.id);
        }
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <AgentDot color={def?.color} />
          <span className="agent-card-title">{surface.customTitle ?? surface.title}</span>
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="icon-btn"
            aria-label="Activity timeline"
            title="Activity timeline"
            onClick={(e) => {
              e.stopPropagation();
              useMuxStore.getState().setActivitySurfaceId(surface.id);
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <History size={12} />
          </button>
          <StateGlyph state={state} />
        </span>
      </div>
      <div className="agent-card-message" title={entry.message}>
        {entry.message ?? stateLabel(state)}
      </div>
      <div className="agent-card-meta tabular">{meta}</div>
      {badges.length > 0 && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {badges.map((b) =>
            b.kind === 'dirty' ? (
              // E1: uncommitted changes open the review.
              <button
                key={b.kind}
                type="button"
                className="fleet-badge review-badge"
                data-badge={b.kind}
                title="Review the changes"
                onClick={(e) => {
                  e.stopPropagation();
                  useMuxStore.getState().setReviewWorkspaceId(workspace.id);
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                {b.text}
              </button>
            ) : (
              <span key={b.kind} className="fleet-badge" data-badge={b.kind}>
                {b.text}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
};
