import React, { useState } from 'react';
import { PaneMenu } from './PaneMenu';
import { BroadcastToggle } from './BroadcastBanner';
import {
  Columns2,
  Globe,
  Maximize2,
  Minimize2,
  Plus,
  Rows2,
  ShieldAlert,
  Terminal as TerminalIcon,
  X,
  MoreHorizontal,
  Pin,
} from 'lucide-react';
import type { PaneNode, Surface } from '@shared/types';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { requestClosePane, requestCloseSurface } from '@renderer/services/closeActions';
import { BrowserSurfaceView } from './BrowserSurface';
import { ExitBar } from './ExitBar';
import { StateGlyph, stateLabel } from './StateGlyph';
import { TerminalSurfaceView } from './TerminalSurface';

interface Props {
  pane: PaneNode;
  workspaceId: string;
  isFocused: boolean;
  isZoomed: boolean;
  totalPanes: number;
}

export const PaneView: React.FC<Props> = ({
  pane,
  workspaceId,
  isFocused,
  isZoomed,
  totalPanes,
}) => {
  const surfaces = useMuxStore((s) => s.snapshot?.surfaces ?? {});
  const { withHint } = useShortcutHint();
  const [editingSurfaceId, setEditingSurfaceId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number } | null>(null);

  const paneSurfaces: Surface[] = pane.surfaceIds
    .map((id) => surfaces[id])
    .filter((s): s is Surface => Boolean(s));

  const activeSurface =
    paneSurfaces.find((s) => s.id === pane.activeSurfaceId) ?? paneSurfaces[0];
  // B3: a pane with an agent waiting on you gets a pulsing ring.
  const waiting = paneSurfaces.some((s) => s.type === 'terminal' && s.agent?.state === 'waiting');

  const commitRename = (surfaceId: string) => {
    void window.unimux.renameSurface(surfaceId, draftTitle);
    setEditingSurfaceId(null);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        background: 'var(--bg-base)',
        outline: isFocused && totalPanes > 1 ? '1px solid var(--accent)' : '1px solid transparent',
        outlineOffset: -1,
        position: 'relative',
      }}
      className={waiting ? 'pane-waiting-ring' : undefined}
      data-pane-waiting={waiting ? 'true' : undefined}
      onMouseDown={() => {
        if (!isFocused) {
          void window.unimux.focusPane(workspaceId, pane.id);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-unimux-pane')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        const sourcePaneId = e.dataTransfer.getData('application/x-unimux-pane');
        if (sourcePaneId && sourcePaneId !== pane.id) {
          void window.unimux.swapPanes(workspaceId, sourcePaneId, pane.id);
        }
      }}
    >
      {/* Pane Tab Header */}
      <div
        draggable={totalPanes > 1}
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-unimux-pane', pane.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        style={{
          height: 31,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: isFocused ? 'var(--bg-sidebar)' : 'var(--bg-base)',
          borderBottom: isFocused ? '1px solid var(--border-strong)' : '1px solid var(--border)',
          padding: '0 6px',
          gap: 6,
          flexShrink: 0,
        }}
      >
        {/* E11: the pane's own name and pin */}
        {(pane.customTitle || pane.pinned) && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
            {pane.pinned && <Pin size={11} aria-label="Pinned" style={{ color: 'var(--accent)' }} />}
            {pane.customTitle && <span className="pane-name" title={pane.customTitle}>{pane.customTitle}</span>}
          </span>
        )}
        {/* Surface Tabs (E12: a tab list: Left/Right pick a tab, F2 renames, Delete closes) */}
        <div
          role="tablist"
          aria-label={`Tabs: ${pane.customTitle ?? (activeSurface ? (activeSurface.customTitle ?? activeSurface.title) : 'pane')}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 3,
            overflowX: 'auto',
            minWidth: 0,
            flex: 1,
          }}
        >
          {paneSurfaces.map((surf) => {
            const active = surf.id === activeSurface?.id;
            const isEditing = editingSurfaceId === surf.id;
            return (
              <div
                key={surf.id}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-tab={surf.id}
                onKeyDown={(e) => {
                  if (isEditing || e.target !== e.currentTarget) return;
                  const i = paneSurfaces.findIndex((s) => s.id === surf.id);
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const next = paneSurfaces[(i + (e.key === 'ArrowRight' ? 1 : paneSurfaces.length - 1)) % paneSurfaces.length];
                    void window.unimux.selectSurface(next.id);
                    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus());
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void window.unimux.selectSurface(surf.id);
                  } else if (e.key === 'F2') {
                    e.preventDefault();
                    setEditingSurfaceId(surf.id);
                    setDraftTitle(surf.customTitle ?? surf.title);
                  } else if (e.key === 'Delete') {
                    e.preventDefault();
                    requestCloseSurface(surf.id);
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  void window.unimux.selectSurface(surf.id);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    e.stopPropagation();
                    requestCloseSurface(surf.id);
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingSurfaceId(surf.id);
                  setDraftTitle(surf.customTitle ?? surf.title);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  height: 23,
                  padding: '0 8px',
                  borderRadius: 5,
                  cursor: 'pointer',
                  maxWidth: 190,
                  background: active ? 'var(--bg-elevated)' : 'transparent',
                  border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  flexShrink: 0,
                }}
              >
                {surf.type === 'browser' ? (
                  <Globe size={12} style={{ color: active ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
                ) : (
                  <TerminalIcon
                    size={12}
                    style={{ color: active && isFocused ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }}
                  />
                )}

                {isEditing ? (
                  <input
                    autoFocus
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onBlur={() => commitRename(surf.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(surf.id);
                      if (e.key === 'Escape') setEditingSurfaceId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      width: 110,
                      background: 'var(--bg-base)',
                      border: '1px solid var(--accent)',
                      borderRadius: 3,
                      color: 'var(--text-primary)',
                      fontSize: 11.5,
                      padding: '0 4px',
                      outline: 'none',
                    }}
                  />
                ) : (
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: active ? 500 : 400,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {surf.customTitle ?? surf.title}
                  </span>
                )}

                {surf.type === 'terminal' && surf.controlGranted && (
                  <span
                    title="This pane can control other panes (send keys, read screens, split, close, browser). Right-click the terminal to revoke."
                    aria-label="Can control other panes"
                    style={{ display: 'inline-flex', color: 'var(--warning)', flexShrink: 0 }}
                  >
                    <ShieldAlert size={12} />
                  </span>
                )}

                {surf.type === 'terminal' && surf.agent && <StateGlyph state={surf.agent.state} />}

                {surf.hasUnread && (
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: 'var(--accent)',
                      flexShrink: 0,
                    }}
                  />
                )}

                {(paneSurfaces.length > 1 || totalPanes > 1) && (
                  <button
                    type="button"
                    className="icon-btn"
                    title={withHint('Close Tab', 'close-surface')}
                    style={{ padding: 2, marginLeft: 1 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      requestCloseSurface(surf.id);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            className="icon-btn"
            title={withHint('New Terminal Tab', 'new-surface')}
            onClick={(e) => {
              e.stopPropagation();
              void window.unimux.createSurfaceInPane({ workspaceId, paneId: pane.id, surfaceType: 'terminal' });
            }}
          >
            <Plus size={13} />
          </button>
        </div>

        {/* Pane Split / Browser / Zoom Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          {activeSurface?.type === 'terminal' && activeSurface.agent && (
            <span
              data-pane-state={activeSurface.agent.state}
              title={activeSurface.agent.message ?? stateLabel(activeSurface.agent.state)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 12,
                color: 'var(--text-secondary)',
                marginRight: 4,
                maxWidth: 220,
                overflow: 'hidden',
                whiteSpace: 'nowrap',
              }}
            >
              <StateGlyph state={activeSurface.agent.state} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeSurface.agent.state}
              </span>
            </span>
          )}
          {activeSurface?.type === 'terminal' && <BroadcastToggle surfaceId={activeSurface.id} />}
          <button
            type="button"
            className="icon-btn"
            title="New Browser Tab"
            onClick={(e) => {
              e.stopPropagation();
              void window.unimux.createSurfaceInPane({
                workspaceId,
                paneId: pane.id,
                surfaceType: 'browser',
                url: 'http://localhost:5173',
              });
            }}
          >
            <Globe size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Split Right', 'split-right')}
            onClick={(e) => {
              e.stopPropagation();
              void window.unimux.splitPane({ workspaceId, paneId: pane.id, orientation: 'right' });
            }}
          >
            <Columns2 size={13} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Split Down', 'split-down')}
            onClick={(e) => {
              e.stopPropagation();
              void window.unimux.splitPane({ workspaceId, paneId: pane.id, orientation: 'down' });
            }}
          >
            <Rows2 size={13} />
          </button>
          {totalPanes > 1 && (
            <button
              type="button"
              className={`icon-btn ${isZoomed ? 'active' : ''}`}
              title={withHint(isZoomed ? 'Restore Pane' : 'Zoom Pane', 'toggle-zoom')}
              onClick={(e) => {
                e.stopPropagation();
                void window.unimux.toggleZoomPane(workspaceId, pane.id);
              }}
            >
              {isZoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title="Pane menu"
            aria-label="Pane menu"
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setPaneMenu({ x: Math.max(8, r.right - 260), y: r.bottom + 4 });
            }}
          >
            <MoreHorizontal size={13} />
          </button>
          {paneMenu && <PaneMenu workspaceId={workspaceId} paneId={pane.id} x={paneMenu.x} y={paneMenu.y} onClose={() => setPaneMenu(null)} />}
          {totalPanes > 1 && (
            <button
              type="button"
              className="icon-btn"
              title="Close Pane"
              onClick={(e) => {
                e.stopPropagation();
                requestClosePane(workspaceId, pane.id);
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Surface Body */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
        {activeSurface?.type === 'terminal' && (
          <TerminalSurfaceView
            key={activeSurface.id}
            surface={activeSurface}
            workspaceId={workspaceId}
            paneId={pane.id}
            isFocused={isFocused}
          />
        )}

        {/* Keep browser webviews mounted per tab in this pane so navigation state persists across tab switches */}
        {paneSurfaces
          .filter((s) => s.type === 'browser')
          .map((browserSurf) => (
            <BrowserSurfaceView
              key={browserSurf.id}
              surface={browserSurf}
              workspaceId={workspaceId}
              paneId={pane.id}
              isVisible={activeSurface?.id === browserSurf.id}
            />
          ))}

        {dragOver && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'var(--accent-soft)',
              border: '2px dashed var(--accent)',
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-primary)',
              fontWeight: 600,
              fontSize: 13,
              zIndex: 25,
            }}
          >
            Drop to Swap Pane
          </div>
        )}
      </div>

      {activeSurface?.type === 'terminal' && <ExitBar surface={activeSurface} />}
    </div>
  );
};
