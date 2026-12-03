import React, { useRef, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import { FLEET_FILTERS, fleetCounts, fleetEntries, gitBadges, type FleetEntry, type FleetFilter } from '@shared/fleet';
import { formatDuration } from '@shared/paneStates';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useNow } from '@renderer/hooks/useNow';
import { Modal } from './Modal';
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
  const now = useNow(5000);
  if (!snapshot) return null;

  const entries = fleetEntries(snapshot, filter);
  const counts = fleetCounts(snapshot);

  const jump = (surfaceId: string) => {
    void window.unimux.selectSurface(surfaceId);
    setOpen(false);
  };

  /** Arrow keys walk the cards in their order (left/up back, right/down on). */
  const onGridKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const cards = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-fleet-card]') ?? []);
    const idx = cards.indexOf(document.activeElement as HTMLElement);
    const next = cards[Math.max(0, Math.min(cards.length - 1, idx + step))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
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
        role="list"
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
          entries.map((entry, i) => <FleetCard key={entry.surface.id} entry={entry} now={now} autoFocus={i === 0} onJump={jump} />)
        )}
      </div>
    </Modal>
  );
};

const FleetCard: React.FC<{ entry: FleetEntry; now: number; autoFocus: boolean; onJump: (surfaceId: string) => void }> = ({
  entry,
  now,
  autoFocus,
  onJump,
}) => {
  const { surface, workspace, state } = entry;
  const badges = gitBadges(entry.git, workspace.worktree?.baseBranch);
  const meta = [workspace.customTitle ?? workspace.title, entry.agentName ?? 'agent', formatDuration(now - entry.since)].join(' · ');
  return (
    <div
      role="listitem"
      tabIndex={0}
      className="agent-card fleet-card"
      data-fleet-card={surface.id}
      data-state={state}
      data-autofocus={autoFocus ? true : undefined}
      onClick={() => onJump(surface.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onJump(surface.id);
        }
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
        <span className="agent-card-title">{surface.customTitle ?? surface.title}</span>
        <StateGlyph state={state} />
      </div>
      <div className="agent-card-message" title={entry.message}>
        {entry.message ?? stateLabel(state)}
      </div>
      <div className="agent-card-meta tabular">{meta}</div>
      {badges.length > 0 && (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {badges.map((b) => (
            <span key={b.kind} className="fleet-badge" data-badge={b.kind}>
              {b.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
