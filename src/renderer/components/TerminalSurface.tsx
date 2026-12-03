import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { TerminalSurface as TerminalSurfaceModel } from '@shared/types';
import { terminalRegistry } from '@renderer/services/terminalRegistry';
import { droppedPathsText, isFileDrag } from '@renderer/services/fileDrop';
import { editorLabel } from '@shared/fileLinks';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';

const reportError = (err: unknown) => useMuxStore.getState().showNotice(ipcErrorMessage(err));

interface Props {
  surface: TerminalSurfaceModel;
  workspaceId: string;
  paneId: string;
  isFocused: boolean;
}

interface ContextMenuState {
  x: number;
  y: number;
}

export const TerminalSurfaceView: React.FC<Props> = ({
  surface,
  workspaceId,
  paneId,
  isFocused,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const snapshot = useMuxStore((s) => s.snapshot);
  const theme = useMuxStore((s) => s.theme);
  const editorCommand = useMuxStore((s) => s.snapshot?.settings.editorCommand ?? 'code');
  const findSurfaceId = useMuxStore((s) => s.findTerminalSurfaceId);
  const setFindSurfaceId = useMuxStore((s) => s.setFindTerminalSurfaceId);
  const { hint } = useShortcutHint();

  const [findQuery, setFindQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const isFindOpen = findSurfaceId === surface.id;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !snapshot) return;

    terminalRegistry.attach(
      surface,
      el,
      snapshot.settings,
      theme,
      isFocused && !isFindOpen,
    );

    const observer = new ResizeObserver(() => {
      terminalRegistry.fit(surface.id);
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [surface.id, workspaceId, paneId]);

  useEffect(() => {
    if (isFocused && !isFindOpen) {
      terminalRegistry.focus(surface.id);
    }
  }, [isFocused, isFindOpen, surface.id]);

  useEffect(() => {
    if (isFindOpen) {
      requestAnimationFrame(() => findInputRef.current?.focus());
    } else {
      terminalRegistry.clearSearch(surface.id);
    }
  }, [isFindOpen, surface.id]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
    };
  }, [contextMenu]);

  const handleFindKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setFindSurfaceId(null);
      terminalRegistry.focus(surface.id);
    } else if (e.key === 'Enter') {
      terminalRegistry.find(surface.id, findQuery, e.shiftKey ? 'prev' : 'next', caseSensitive);
    }
  };

  return (
    <div
      style={{ position: 'relative', width: '100%', height: '100%', background: theme.terminal.background }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu({ x: e.clientX, y: e.clientY });
      }}
      // E13: a file dragged from the explorer or from Windows File Explorer pastes its quoted path.
      onDragOver={(e) => {
        if (!isFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e) => {
        const text = droppedPathsText(e.dataTransfer, surface.shellName, (f) => window.unimux.pathForFile(f));
        if (!text) return;
        e.preventDefault();
        terminalRegistry.pasteText(surface.id, text);
        terminalRegistry.focus(surface.id);
      }}
    >
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
        onMouseDown={() => {
          if (!isFocused) {
            void window.unimux.focusPane(workspaceId, paneId);
          }
        }}
      />

      {isFindOpen && (
        <div
          style={{
            position: 'absolute',
            top: 8,
            right: 14,
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '5px 8px',
            borderRadius: 8,
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          <Search size={13} style={{ color: 'var(--text-muted)' }} />
          <input
            ref={findInputRef}
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              if (e.target.value) {
                terminalRegistry.find(surface.id, e.target.value, 'next', caseSensitive);
              } else {
                terminalRegistry.clearSearch(surface.id);
              }
            }}
            onKeyDown={handleFindKey}
            placeholder="Find in terminal..."
            style={{
              width: 180,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: 12,
              fontFamily: 'var(--font-mono)',
            }}
          />
          <button
            type="button"
            className={`icon-btn ${caseSensitive ? 'active' : ''}`}
            title="Match Case"
            onClick={() => setCaseSensitive((v) => !v)}
            style={{ fontSize: 11, fontWeight: 600, padding: '2px 5px' }}
          >
            Aa
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Previous Match (Shift+Enter)"
            onClick={() => terminalRegistry.find(surface.id, findQuery, 'prev', caseSensitive)}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Next Match (Enter)"
            onClick={() => terminalRegistry.find(surface.id, findQuery, 'next', caseSensitive)}
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Close (Esc)"
            onClick={() => {
              setFindSurfaceId(null);
              terminalRegistry.focus(surface.id);
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {contextMenu && (
        <div
          style={{
            position: 'fixed',
            top: Math.min(contextMenu.y, window.innerHeight - 260),
            left: Math.min(contextMenu.x, window.innerWidth - 200),
            zIndex: 100,
            minWidth: 190,
            padding: 4,
            borderRadius: 8,
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            boxShadow: '0 12px 30px rgba(0,0,0,0.5)',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <ContextMenuItem
            label="Copy"
            shortcut={hint('copy')}
            onClick={() => {
              terminalRegistry.copySelection(surface.id);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Paste"
            shortcut={hint('paste')}
            onClick={() => {
              void terminalRegistry.pasteFromClipboard(surface.id);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Find in Terminal"
            shortcut={hint('find-in-terminal')}
            onClick={() => {
              setFindSurfaceId(surface.id);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Activity Timeline"
            title="State changes and notifications of the agent in this pane"
            onClick={() => {
              useMuxStore.getState().setActivitySurfaceId(surface.id);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Clear Buffer"
            onClick={() => {
              terminalRegistry.clearTerminal(surface.id);
              setContextMenu(null);
            }}
          />
          <div style={{ height: 1, background: 'var(--border)', margin: '3px 4px' }} />
          {/* E6: the pane's folder. */}
          <ContextMenuItem
            label="Open Folder in File Explorer"
            title={surface.cwd}
            onClick={() => {
              window.unimux.openPath(surface.cwd).catch(reportError);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label={`Open in ${editorLabel(editorCommand)}`}
            title={surface.cwd}
            onClick={() => {
              window.unimux.openInEditor(surface.cwd).catch(reportError);
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Copy Path"
            title={surface.cwd}
            onClick={() => {
              void navigator.clipboard.writeText(surface.cwd);
              setContextMenu(null);
            }}
          />
          <div style={{ height: 1, background: 'var(--border)', margin: '3px 4px' }} />
          <ContextMenuItem
            label={surface.controlGranted ? 'Revoke Control of Other Panes' : 'Allow Control of Other Panes'}
            title={
              surface.controlGranted
                ? 'Stop programs in this pane from typing into, reading, splitting or closing other panes.'
                : 'Let programs in this pane (via the unimux CLI) type into, read, split and close other panes and control browser panes.'
            }
            warn={!surface.controlGranted}
            onClick={() => {
              void window.unimux.setControlGrant(surface.id, !surface.controlGranted);
              setContextMenu(null);
            }}
          />
          <div style={{ height: 1, background: 'var(--border)', margin: '3px 4px' }} />
          <ContextMenuItem
            label="Split Right"
            shortcut={hint('split-right')}
            onClick={() => {
              void window.unimux.splitPane({ workspaceId, paneId, orientation: 'right' });
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Split Down"
            shortcut={hint('split-down')}
            onClick={() => {
              void window.unimux.splitPane({ workspaceId, paneId, orientation: 'down' });
              setContextMenu(null);
            }}
          />
          <ContextMenuItem
            label="Split Browser Pane"
            shortcut={hint('new-browser')}
            onClick={() => {
              void window.unimux.splitPane({
                workspaceId,
                paneId,
                orientation: 'right',
                surfaceType: 'browser',
                url: 'http://localhost:5173',
              });
              setContextMenu(null);
            }}
          />
        </div>
      )}
    </div>
  );
};

const ContextMenuItem: React.FC<{
  label: string;
  shortcut?: string;
  title?: string;
  warn?: boolean;
  onClick: () => void;
}> = ({ label, shortcut, title, warn, onClick }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 16,
      width: '100%',
      border: 'none',
      background: 'transparent',
      color: warn ? 'var(--warning)' : 'var(--text-primary)',
      fontSize: 12,
      padding: '6px 10px',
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
    <span>{label}</span>
    {shortcut && <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{shortcut}</span>}
  </button>
);
