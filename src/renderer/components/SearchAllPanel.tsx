import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { LineMatch } from '@shared/searchAll';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { terminalRegistry } from '@renderer/services/terminalRegistry';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';

type PaneResult = Awaited<ReturnType<typeof window.unimux.searchAll>>[number];

/**
 * E5 (Ctrl+Shift+G): search every terminal pane's scrollback across all workspaces. Results are
 * grouped by pane, newest first; Enter (or a click) selects the pane and scrolls to the line.
 */
export const SearchAllPanel: React.FC = () => {
  const open = useMuxStore((s) => s.searchAllOpen);
  if (!open) return null;
  return <SearchAll />;
};

const SearchAll: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setSearchAllOpen);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState<PaneResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!query) {
      setResults([]);
      setError(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      window.unimux
        .searchAll(query, { caseSensitive, regex })
        .then((r) => {
          if (!live) return;
          setResults(r);
          setError(null);
          setSelected(0);
        })
        .catch((err) => {
          if (!live) return;
          // Nothing from an older search stays pickable.
          setResults([]);
          setError(ipcErrorMessage(err));
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, caseSensitive, regex]);

  const flat: Array<{ pane: PaneResult; match: LineMatch }> = results.flatMap((pane) => pane.matches.map((match) => ({ pane, match })));
  const total = results.reduce((n, r) => n + r.total, 0);

  /**
   * Uses only the result's own data (its line from the bottom and matched text), never the
   * current query, which may have changed since these results came.
   */
  const jump = (hit: { pane: PaneResult; match: LineMatch }) => {
    setOpen(false);
    const sid = hit.pane.surfaceId;
    const title = paneTitle(hit.pane);
    void (async () => {
      await window.unimux.selectSurface(sid);
      // A tab never shown before mounts now: wait for its output to be replayed.
      await terminalRegistry.whenReady(sid, 4000);
      if (!terminalRegistry.revealMatch(sid, hit.match)) {
        useMuxStore.getState().showNotice(`That line isn't in ${title}'s scrollback any more`);
      }
      terminalRegistry.focus(sid);
    })();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.max(0, Math.min(flat.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
      setSelected(next);
      listRef.current?.querySelector(`[data-search-index="${next}"]`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter' && flat[selected]) {
      e.preventDefault();
      jump(flat[selected]);
    }
  };

  const paneTitle = (r: PaneResult) => {
    const ws = snapshot?.workspaces.find((w) => w.id === r.workspaceId);
    const s = snapshot?.surfaces[r.surfaceId];
    return `${ws ? (ws.customTitle ?? ws.title) : r.workspaceId} / ${s ? (s.customTitle ?? s.title) : r.surfaceId}`;
  };

  let index = -1;
  return (
    <Modal title="Search All Panes" icon={<Search size={16} style={{ color: 'var(--accent)' }} />} width={760} onClose={() => setOpen(false)}>
      <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, borderBottom: '1px solid var(--border)' }}>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            name="search-all"
            className="dialog-input"
            style={{ flex: 1 }}
            placeholder="Search every terminal's scrollback"
            spellCheck={false}
            data-autofocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <label className="dialog-choice" title="Match case">
            <input type="checkbox" name="search-case" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
            Aa
          </label>
          <label className="dialog-choice" title="Regular expression">
            <input type="checkbox" name="search-regex" checked={regex} onChange={(e) => setRegex(e.target.checked)} />
            .*
          </label>
        </span>
        <span data-search-summary style={{ fontSize: 11.5, color: error ? 'var(--danger)' : 'var(--text-muted)' }}>
          {error ??
            (query
              ? `${total} ${total === 1 ? 'match' : 'matches'} in ${results.length} ${results.length === 1 ? 'pane' : 'panes'}${flat.length < total ? ' (the newest 50 per pane shown)' : ''}`
              : 'Newest matches first. Enter jumps to the line.')}
        </span>
      </div>
      <div ref={listRef} role="listbox" aria-label="Matches" style={{ maxHeight: '55vh', overflowY: 'auto', padding: 6 }}>
        {results.map((r) => (
          <div key={r.surfaceId} data-search-group={r.surfaceId} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginBottom: 6 }}>
            <div className="search-group-title">
              {paneTitle(r)} <span className="tabular" style={{ color: 'var(--text-muted)' }}>({r.total})</span>
            </div>
            {r.matches.map((m) => {
              index++;
              const i = index;
              return (
                <div
                  key={`${m.line}:${m.col}`}
                  role="option"
                  aria-selected={i === selected}
                  className="search-hit"
                  data-search-hit
                  data-search-index={i}
                  onMouseMove={() => i !== selected && setSelected(i)}
                  onClick={() => jump({ pane: r, match: m })}
                >
                  <span className="tabular search-line-no">{m.line + 1}</span>
                  <span className="search-text">
                    {m.text.slice(0, m.excerptCol)}
                    <mark>{m.text.slice(m.excerptCol, m.excerptCol + m.length)}</mark>
                    {m.text.slice(m.excerptCol + m.length)}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Modal>
  );
};
