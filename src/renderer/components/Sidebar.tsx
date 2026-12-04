import React, { useRef, useState } from 'react';
import {
  Activity,
  BellRing,
  ChevronDown,
  Folder,
  FolderGit2,
  GitBranch,
  Globe,
  Plus,
  Terminal,
  X,
} from 'lucide-react';
import { collectPanes, collectSurfaceIds } from '@shared/splitTree';
import { WORKSPACE_COLORS } from '@shared/themes';
import type { Workspace } from '@shared/types';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { requestCloseWorkspace } from '@renderer/services/closeActions';
import { groupWorkspacesByRepo } from '@shared/worktrees';
import { AgentsSection, KeysSection } from './AgentsSection';
import { ExplorerPanel } from './ExplorerPanel';
import { PanelErrorBoundary } from './PanelErrorBoundary';

function formatPathShort(p: string): string {
  if (!p) return '';
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 2) return p;
  return `.../${parts.slice(-2).join('/')}`;
}

export const Sidebar: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const { hint, withHint } = useShortcutHint();
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const view = useMuxStore((s) => s.sidebarView);
  const setView = useMuxStore((s) => s.setSidebarView);

  if (!snapshot || snapshot.settings.sidebarCollapsed) return null;

  const width = resizingWidth ?? snapshot.settings.sidebarWidth;
  const unreadWorkspaces = snapshot.workspaces.filter((w) => w.unreadCount > 0);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = width;
    let latest = startW;

    const onMove = (ev: PointerEvent) => {
      latest = Math.min(520, Math.max(180, startW + (ev.clientX - startX)));
      setResizingWidth(latest);
    };
    const onUp = () => {
      setResizingWidth(null);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      void window.unimux.updateSettings({ sidebarWidth: latest });
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const commitRename = (wsId: string) => {
    void window.unimux.renameWorkspace(wsId, draftTitle);
    setEditingWsId(null);
  };

  const renderWorkspace = (ws: Workspace, index: number) => {
    const isActive = ws.id === snapshot.activeWorkspaceId;
    const meta = snapshot.metadata[ws.id];
    const panesCount = collectPanes(ws.root).length;
    const surfaceCount = collectSurfaceIds(ws.root).length;
    const isEditing = editingWsId === ws.id;
    const statusPills = Object.values(ws.statuses ?? {});
    const lastLog = ws.logs?.[ws.logs.length - 1];

    return (
      <React.Fragment key={ws.id}>
      <WorkspaceCard
        workspace={ws}
        index={index}
        isActive={isActive}
        isEditing={isEditing}
        draftTitle={draftTitle}
        meta={meta}
        panesCount={panesCount}
        surfaceCount={surfaceCount}
        statusPills={statusPills}
        lastLog={lastLog}
        isDropTarget={dropIndex === index && dragIndex !== index}
        onDraftChange={setDraftTitle}
        onStartRename={() => {
          setEditingWsId(ws.id);
          setDraftTitle(ws.customTitle ?? ws.title);
        }}
        onCommitRename={() => commitRename(ws.id)}
        onCancelRename={() => setEditingWsId(null)}
        onSelect={() => void window.unimux.selectWorkspace(ws.id)}
        onClose={() => requestCloseWorkspace(ws.id)}
        onCycleColor={() => {
          const curIdx = WORKSPACE_COLORS.indexOf(ws.color as (typeof WORKSPACE_COLORS)[number]);
          const nextColor = WORKSPACE_COLORS[(curIdx + 1) % WORKSPACE_COLORS.length];
          void window.unimux.setWorkspaceColor(ws.id, nextColor);
        }}
        onOpenPort={(port) => {
          void window.unimux.selectWorkspace(ws.id).then(() =>
            window.unimux.splitPane({
              workspaceId: ws.id,
              orientation: 'right',
              surfaceType: 'browser',
              url: `http://localhost:${port}`,
            }),
          );
        }}
        onDragStart={() => setDragIndex(index)}
        onDragOver={(e) => {
          e.preventDefault();
          setDropIndex(index);
        }}
        onDrop={() => {
          if (dragIndex !== null && dragIndex !== index) {
            void window.unimux.reorderWorkspaces(dragIndex, index);
          }
          setDragIndex(null);
          setDropIndex(null);
        }}
        onDragEnd={() => {
          setDragIndex(null);
          setDropIndex(null);
        }}
      />
      {isActive && <AgentsSection workspace={ws} />}
      </React.Fragment>
    );
  };

  return (
    <aside
      data-region="sidebar"
      aria-label="Sidebar"
      ref={sidebarRef}
      style={{
        width,
        minWidth: width,
        height: '100%',
        background: 'var(--bg-sidebar)',
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        flexShrink: 0,
      }}
    >
      {/* Sidebar Header */}
      <div
        style={{
          padding: '10px 10px 8px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid var(--border)',
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* E13: Workspaces | Explorer */}
          <div role="tablist" aria-label="Sidebar" className="sidebar-tabs">
            <button type="button" role="tab" className="sidebar-tab" aria-selected={view === 'workspaces'} onClick={() => setView('workspaces')}>
              Workspaces
            </button>
            <button
              type="button"
              role="tab"
              className="sidebar-tab"
              aria-selected={view === 'explorer'}
              title={withHint('Explorer', 'toggle-explorer')}
              onClick={() => setView('explorer')}
            >
              Explorer
            </button>
          </div>
          {view === 'workspaces' && <span
            style={{
              fontSize: 10.5,
              padding: '0 6px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            {snapshot.workspaces.length}
          </span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2, visibility: view === 'workspaces' ? 'visible' : 'hidden' }}>
          <button
            type="button"
            className="icon-btn"
            title={withHint('New Workspace', 'new-workspace')}
            onClick={() => void window.unimux.createWorkspace()}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="New Workspace with Shell Profile..."
            onClick={() => setShellMenuOpen((v) => !v)}
          >
            <ChevronDown size={13} />
          </button>
        </div>

        {shellMenuOpen && (
          <div
            style={{
              position: 'absolute',
              top: 38,
              right: 8,
              zIndex: 40,
              minWidth: 195,
              padding: 4,
              borderRadius: 8,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: '0 10px 26px rgba(0,0,0,0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            {snapshot.shellProfiles.map((prof) => (
              <button
                key={prof.id}
                type="button"
                onClick={() => {
                  setShellMenuOpen(false);
                  void window.unimux.createWorkspace({
                    title: prof.name,
                    shellProfileId: prof.id,
                  });
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 8px',
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--text-primary)',
                  fontSize: 12,
                  borderRadius: 5,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent';
                }}
              >
                <Terminal size={13} style={{ color: 'var(--accent)' }} />
                <span>{prof.name}</span>
              </button>
            ))}
            <div style={{ height: 1, background: 'var(--border)', margin: '2px 4px' }} />
            <button
              type="button"
              onClick={() => {
                setShellMenuOpen(false);
                void window.unimux.createWorkspace({
                  title: 'Browser',
                  initialUrl: 'http://localhost:5173',
                });
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                border: 'none',
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: 12,
                borderRadius: 5,
                cursor: 'pointer',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--bg-hover)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
              }}
            >
              <Globe size={13} style={{ color: 'var(--success)' }} />
              <span>Browser Workspace</span>
            </button>
          </div>
        )}
      </div>

      {view === 'explorer' && (
        <PanelErrorBoundary name="Explorer" style={{ flex: 1, minHeight: 0 }}>
          <ExplorerPanel />
        </PanelErrorBoundary>
      )}

      {/* Jump to Unread Banner */}
      {view === 'workspaces' && unreadWorkspaces.length > 0 && (
        <button
          type="button"
          onClick={() => void window.unimux.jumpToLatestUnread()}
          style={{
            margin: '8px 8px 0 8px',
            padding: '6px 10px',
            borderRadius: 7,
            border: '1px solid var(--accent)',
            background: 'var(--accent-soft)',
            color: 'var(--text-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11.5,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <BellRing size={13} style={{ color: 'var(--accent)' }} />
            <span>Jump to Unread</span>
          </span>
          {hint('jump-unread') && <span className="kbd-badge">{hint('jump-unread')}</span>}
        </button>
      )}

      {/* Workspace List */}
      {view === 'workspaces' && (
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {groupWorkspacesByRepo(snapshot.workspaces, snapshot.metadata).map((group) =>
          group.showHeader ? (
            <div key={`repo:${group.repoRoot}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="repo-group-header" data-repo-group={group.label} title={group.repoRoot ?? undefined}>
                <FolderGit2 size={12} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.label}</span>
                <span className="tabular" style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>
                  {group.items.length}
                </span>
              </div>
              {group.items.map(({ workspace, index }) => renderWorkspace(workspace, index))}
            </div>
          ) : (
            group.items.map(({ workspace, index }) => renderWorkspace(workspace, index))
          ),
        )}
      </div>
      )}

      {view === 'workspaces' && <KeysSection />}

      {/* Footer Socket Indicator */}
      <div
        style={{
          padding: '7px 10px',
          borderTop: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 10.5,
          color: 'var(--text-muted)',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: 'var(--success)',
              display: 'inline-block',
            }}
          />
          <span>CLI Ready</span>
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10 }}>unimux</span>
      </div>

      {/* Sidebar Resize Handle */}
      <div
        onPointerDown={startResize}
        style={{
          position: 'absolute',
          top: 0,
          right: -2,
          width: 4,
          height: '100%',
          cursor: 'col-resize',
          zIndex: 10,
        }}
      />
    </aside>
  );
};

interface CardProps {
  workspace: Workspace;
  index: number;
  isActive: boolean;
  isEditing: boolean;
  draftTitle: string;
  meta: ReturnType<typeof useMuxStore.getState>['snapshot'] extends infer S
    ? S extends { metadata: Record<string, infer M> }
      ? M | undefined
      : never
    : never;
  panesCount: number;
  surfaceCount: number;
  statusPills: Workspace['statuses'][string][];
  lastLog: Workspace['logs'][number] | undefined;
  isDropTarget: boolean;
  onDraftChange: (v: string) => void;
  onStartRename: () => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onSelect: () => void;
  onClose: () => void;
  onCycleColor: () => void;
  onOpenPort: (port: number) => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

const WorkspaceCard: React.FC<CardProps> = ({
  workspace,
  index,
  isActive,
  isEditing,
  draftTitle,
  meta,
  panesCount,
  surfaceCount,
  statusPills,
  lastLog,
  isDropTarget,
  onDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSelect,
  onClose,
  onCycleColor,
  onOpenPort,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) => {
  const [hovered, setHovered] = useState(false);

  return (
    <div
      // E12: a button for the keyboard: Enter/Space switches, Up/Down move, F2 renames.
      data-workspace-card={workspace.id}
      role="button"
      tabIndex={0}
      aria-current={isActive ? 'true' : undefined}
      aria-label={`Workspace ${index + 1}: ${workspace.customTitle ?? workspace.title}, ${panesCount} pane${panesCount === 1 ? '' : 's'}${workspace.unreadCount > 0 ? `, ${workspace.unreadCount} unread` : ''}`}
      onKeyDown={(e) => {
        if (isEditing || e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        } else if (e.key === 'F2') {
          e.preventDefault();
          onStartRename();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const cards = [...document.querySelectorAll<HTMLElement>('[data-workspace-card]')];
          const i = cards.indexOf(e.currentTarget);
          cards[Math.max(0, Math.min(cards.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
        }
      }}
      draggable={!isEditing}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      onDoubleClick={onStartRename}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={workspace.unreadCount > 0 && !isActive ? 'workspace-unread-ring' : undefined}
      style={{
        position: 'relative',
        borderRadius: 8,
        padding: '8px 10px 8px 12px',
        cursor: 'pointer',
        background: isActive ? 'var(--bg-active)' : hovered ? 'var(--bg-hover)' : 'var(--bg-surface)',
        border: isDropTarget
          ? '1px dashed var(--accent)'
          : isActive
            ? '1px solid var(--border-strong)'
            : '1px solid var(--border)',
        transition: 'background-color 120ms ease, border-color 120ms ease',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      {/* Left Accent Stripe */}
      <div
        onClick={(e) => {
          e.stopPropagation();
          onCycleColor();
        }}
        title="Click to cycle workspace color"
        style={{
          position: 'absolute',
          left: 0,
          top: 6,
          bottom: 6,
          width: 3,
          borderRadius: '0 3px 3px 0',
          background: workspace.color,
          opacity: isActive ? 1 : 0.65,
        }}
      />

      {/* Row 1: Shortcut + Title + Unread / Close */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
          {index < 9 && (
            <span
              style={{
                fontSize: 10,
                fontFamily: 'var(--font-mono)',
                fontWeight: 600,
                color: isActive ? 'var(--accent)' : 'var(--text-muted)',
                background: 'var(--bg-base)',
                border: '1px solid var(--border)',
                borderRadius: 4,
                padding: '0 4px',
                lineHeight: 1.5,
                flexShrink: 0,
              }}
            >
              {index + 1}
            </span>
          )}

          {isEditing ? (
            <input
              autoFocus
              value={draftTitle}
              onChange={(e) => onDraftChange(e.target.value)}
              onBlur={onCommitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onCommitRename();
                if (e.key === 'Escape') onCancelRename();
              }}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                background: 'var(--bg-base)',
                border: '1px solid var(--accent)',
                borderRadius: 4,
                color: 'var(--text-primary)',
                fontSize: 12.5,
                padding: '1px 5px',
                outline: 'none',
              }}
            />
          ) : (
            <span
              style={{
                fontSize: 12.5,
                fontWeight: isActive ? 600 : 500,
                color: 'var(--text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {workspace.customTitle ?? workspace.title}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {workspace.unreadCount > 0 && (
            <span
              style={{
                minWidth: 16,
                height: 16,
                padding: '0 4px',
                borderRadius: 999,
                background: 'var(--accent)',
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {workspace.unreadCount}
            </span>
          )}

          {hovered && !isEditing && (
            <button
              type="button"
              className="icon-btn"
              title="Close Workspace"
              style={{ padding: 2 }}
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: CWD + Pane/Tab Count */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 11,
          color: 'var(--text-muted)',
        }}
      >
        <span
          title={workspace.cwd}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <Folder size={11} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {formatPathShort(workspace.cwd)}
          </span>
        </span>

        <span style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {workspace.worktree && (
            <span
              data-worktree-chip
              title={`Worktree of ${workspace.worktree.repoRoot} on ${workspace.worktree.branch}`}
              style={{
                fontSize: 10,
                padding: '0 5px',
                borderRadius: 4,
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
              }}
            >
              worktree
            </span>
          )}
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10 }}>
            {panesCount}p/{surfaceCount}t
          </span>
        </span>
      </div>

      {/* Row 3: Git + Listening Ports + Active Process */}
      {(meta?.git || (meta?.ports?.length ?? 0) > 0 || meta?.activeProcess) && (
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
          {meta?.git && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 10.5,
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: 4,
                background: 'var(--bg-base)',
                color: meta.git.dirty ? 'var(--warning)' : 'var(--text-secondary)',
                border: '1px solid var(--border)',
              }}
            >
              <GitBranch size={10} />
              <span>
                {meta.git.branch}
                {meta.git.dirty ? '*' : ''}
              </span>
              {meta.git.ahead > 0 && <span style={{ color: 'var(--success)' }}>↑{meta.git.ahead}</span>}
              {meta.git.behind > 0 && <span style={{ color: 'var(--danger)' }}>↓{meta.git.behind}</span>}
            </span>
          )}

          {meta?.ports?.map((port) => (
            <button
              key={port}
              type="button"
              title={`Open localhost:${port} in embedded browser`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenPort(port);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 10.5,
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: 4,
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                border: '1px solid rgba(94, 161, 255, 0.35)',
                cursor: 'pointer',
              }}
            >
              <span>:{port}</span>
            </button>
          ))}

          {meta?.activeProcess && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 10,
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: 4,
                background: 'var(--bg-base)',
                color: 'var(--success)',
                border: '1px solid var(--border)',
              }}
            >
              <Activity size={9} />
              <span>{meta.activeProcess}</span>
            </span>
          )}
        </div>
      )}

      {/* Row 4: Custom Agent Status Pills */}
      {statusPills.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {statusPills.map((pill) => (
            <span
              key={pill.key}
              style={{
                fontSize: 10.5,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--bg-base)',
                border: `1px solid ${pill.color || 'var(--border-strong)'}`,
                color: pill.color || 'var(--text-primary)',
              }}
            >
              {pill.label || pill.key}
            </span>
          ))}
        </div>
      )}

      {/* Row 5: Progress Bar */}
      {workspace.progress && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {workspace.progress.label && (
            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
              {workspace.progress.label} ({Math.round(workspace.progress.value * 100)}%)
            </span>
          )}
          <div
            style={{
              height: 4,
              borderRadius: 999,
              background: 'var(--bg-base)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${Math.round(workspace.progress.value * 100)}%`,
                height: '100%',
                background: workspace.color,
                transition: 'width 200ms ease',
              }}
            />
          </div>
        </div>
      )}

      {/* Row 6: Latest Agent Log */}
      {lastLog && (
        <div
          style={{
            fontSize: 10.5,
            fontFamily: 'var(--font-mono)',
            color:
              lastLog.level === 'error'
                ? 'var(--danger)'
                : lastLog.level === 'warn'
                  ? 'var(--warning)'
                  : lastLog.level === 'success'
                    ? 'var(--success)'
                    : 'var(--text-secondary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {lastLog.source ? `[${lastLog.source}] ` : ''}
          {lastLog.message}
        </div>
      )}
    </div>
  );
};
