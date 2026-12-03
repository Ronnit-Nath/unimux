import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, FolderInput, Pencil, Pin, PinOff, X } from 'lucide-react';
import { findPane } from '@shared/splitTree';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { requestClosePane } from '@renderer/services/closeActions';
import { exportScrollback, reportPaneError } from '@renderer/services/paneActions';

/**
 * E11: a pane's menu (the "⋯" in its header): rename, pin, duplicate, move to another
 * workspace, export scrollback, close. Arrow keys move between items, Esc closes it.
 */
export const PaneMenu: React.FC<{ workspaceId: string; paneId: string; x: number; y: number; onClose: () => void }> = ({ workspaceId, paneId, x, y, onClose }) => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const ref = useRef<HTMLDivElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const ws = snapshot?.workspaces.find((w) => w.id === workspaceId);
  const pane = ws ? findPane(ws.root, paneId) : null;
  const [name, setName] = useState(pane?.customTitle ?? '');

  useEffect(() => {
    if (!renaming) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [renaming]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', down);
    return () => window.removeEventListener('mousedown', down);
  }, [onClose]);

  if (!snapshot || !ws || !pane) return null;
  const surface = snapshot.surfaces[pane.activeSurfaceId];
  const others = snapshot.workspaces.filter((w) => w.id !== workspaceId);
  const run = (fn: () => unknown) => {
    onClose();
    try {
      const r = fn();
      if (r instanceof Promise) r.catch(reportPaneError);
    } catch (err) {
      reportPaneError(err);
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };

  return (
    <div ref={ref} role="menu" aria-label="Pane" className="title-menu pane-menu" style={{ position: 'fixed', left: x, top: y }} onKeyDown={onKeyDown} onMouseDown={(e) => e.stopPropagation()}>
      {renaming ? (
        <input
          className="dialog-input"
          aria-label="Pane name"
          autoFocus
          value={name}
          placeholder="Pane name (empty: none)"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run(() => window.unimux.renamePane(workspaceId, paneId, name));
            if (e.key === 'Escape') onClose();
            e.stopPropagation();
          }}
          style={{ margin: 4, width: 220 }}
        />
      ) : (
        <>
          <Item icon={<Pencil size={13} />} label="Rename Pane…" onClick={() => setRenaming(true)} />
          <Item
            icon={pane.pinned ? <PinOff size={13} /> : <Pin size={13} />}
            label={pane.pinned ? 'Unpin Pane' : 'Pin Pane'}
            hint={pane.pinned ? undefined : "can't be closed"}
            onClick={() => run(() => window.unimux.setPanePinned(workspaceId, paneId, !pane.pinned))}
          />
          <Item icon={<Copy size={13} />} label="Duplicate Pane" hint={surface?.type === 'browser' ? 'same page' : 'same folder and shell'} onClick={() => run(() => window.unimux.duplicatePane(workspaceId, paneId))} />
          {others.length > 0 && <div className="title-menu-sep" />}
          {others.map((w) => (
            <Item key={w.id} icon={<FolderInput size={13} />} label={`Move to ${w.customTitle ?? w.title}`} onClick={() => run(() => window.unimux.movePane(workspaceId, paneId, w.id))} />
          ))}
          <div className="title-menu-sep" />
          {surface?.type === 'terminal' && <Item icon={<Download size={13} />} label="Export Scrollback…" onClick={() => run(() => exportScrollback(surface.id))} />}
          <Item icon={<X size={13} />} label="Close Pane" onClick={() => run(() => requestClosePane(workspaceId, paneId))} />
        </>
      )}
    </div>
  );
};

const Item: React.FC<{ icon: React.ReactNode; label: string; hint?: string; onClick: () => void }> = ({ icon, label, hint, onClick }) => (
  <button type="button" role="menuitem" className="title-menu-item" onClick={onClick}>
    {icon}
    <span style={{ flex: 1 }}>{label}</span>
    {hint && <span className="title-menu-hint">{hint}</span>}
  </button>
);
