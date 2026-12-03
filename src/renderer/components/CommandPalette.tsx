import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  FolderOpen,
  FolderX,
  GitCompare,
  Columns2,
  FolderPlus,
  GitBranchPlus,
  LayoutGrid,
  Globe,
  HelpCircle,
  Maximize2,
  Palette,
  PanelLeft,
  Plus,
  Rows2,
  Search,
  Settings,
  Terminal,
  RefreshCw,
  History,
  TextCursorInput,
  Radio,
  FileJson,
  FileOutput,
  Copy,
  Pin,
  X,
  Download,
  FolderInput,
} from 'lucide-react';
import { shortcutHint } from '@shared/shortcuts';
import { THEMES } from '@shared/themes';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { requestClosePane } from '@renderer/services/closeActions';
import { findPane } from '@shared/splitTree';
import { openRecipePicker, saveWorkspaceRecipe } from '@renderer/services/recipeActions';
import { startBroadcastChoice } from '@renderer/services/broadcast';
import { sendSnippet } from '@renderer/services/snippets';
import { exportScrollback, reportPaneError } from '@renderer/services/paneActions';
import { requestCloseFolder, requestCloseWorkspace } from '@renderer/services/closeActions';
import { addFolderPicker, openFolderPath, openFolderPicker } from '@renderer/services/folderActions';
import { folderName } from '@shared/worktrees';

interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const open = useMuxStore((s) => s.commandPaletteOpen);
  const snapshot = useMuxStore((s) => s.snapshot);
  const closeAllOverlays = useMuxStore((s) => s.closeAllOverlays);
  const setSettingsOpen = useMuxStore((s) => s.setSettingsOpen);
  const setShortcutsOpen = useMuxStore((s) => s.setShortcutsOpen);
  const setNotificationsOpen = useMuxStore((s) => s.setNotificationsOpen);
  const setNewAgentOpen = useMuxStore((s) => s.setNewAgentOpen);
  const setFleetOpen = useMuxStore((s) => s.setFleetOpen);

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    if (!snapshot) return [];
    const activeWs =
      snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId) ?? snapshot.workspaces[0];
    const hint = (action: string) => shortcutHint(action, snapshot.settings.shortcuts) || undefined;

    const base: PaletteAction[] = [
      {
        id: 'new-workspace',
        label: 'New Workspace',
        category: 'Workspace',
        shortcut: hint('new-workspace'),
        icon: <FolderPlus size={14} />,
        run: () => void window.unimux.createWorkspace(),
      },
      {
        id: 'fleet-view',
        label: 'Fleet View: All Agents',
        category: 'Agents',
        shortcut: hint('fleet-view'),
        icon: <LayoutGrid size={14} />,
        run: () => setFleetOpen(true),
      },
      {
        id: 'new-agent-worktree',
        label: 'New Agent + Worktree…',
        category: 'Workspace',
        shortcut: hint('new-agent-worktree'),
        icon: <GitBranchPlus size={14} />,
        run: () => setNewAgentOpen(true),
      },
      {
        id: 'split-right',
        label: 'Split Pane Right',
        category: 'Pane',
        shortcut: hint('split-right'),
        icon: <Columns2 size={14} />,
        run: () => void window.unimux.splitPane({ orientation: 'right' }),
      },
      {
        id: 'split-down',
        label: 'Split Pane Down',
        category: 'Pane',
        shortcut: hint('split-down'),
        icon: <Rows2 size={14} />,
        run: () => void window.unimux.splitPane({ orientation: 'down' }),
      },
      {
        id: 'new-terminal-tab',
        label: 'New Terminal Tab in Current Pane',
        category: 'Surface',
        shortcut: hint('new-surface'),
        icon: <Plus size={14} />,
        run: () => void window.unimux.createSurfaceInPane({ surfaceType: 'terminal' }),
      },
      {
        id: 'split-browser',
        label: 'Open Embedded Browser Split',
        category: 'Browser',
        shortcut: hint('new-browser'),
        icon: <Globe size={14} />,
        run: () =>
          void window.unimux.splitPane({
            orientation: 'right',
            surfaceType: 'browser',
            url: 'http://localhost:5173',
          }),
      },
      {
        id: 'toggle-zoom',
        label: 'Toggle Pane Zoom / Maximize',
        category: 'Pane',
        shortcut: hint('toggle-zoom'),
        icon: <Maximize2 size={14} />,
        run: () => void window.unimux.toggleZoomPane(),
      },
      {
        id: 'equalize-splits',
        label: 'Equalize Split Sizes',
        category: 'Pane',
        icon: <Columns2 size={14} />,
        run: () => void window.unimux.equalizeSplits(),
      },
      {
        id: 'toggle-sidebar',
        label: snapshot.settings.sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar',
        category: 'View',
        shortcut: hint('toggle-sidebar'),
        icon: <PanelLeft size={14} />,
        run: () =>
          void window.unimux.updateSettings({
            sidebarCollapsed: !snapshot.settings.sidebarCollapsed,
          }),
      },
      {
        id: 'jump-unread',
        label: 'Jump to Latest Unread Notification',
        category: 'Notifications',
        shortcut: hint('jump-unread'),
        icon: <Bell size={14} />,
        run: () => void window.unimux.jumpToLatestUnread(),
      },
      {
        id: 'open-notifications',
        label: 'Open Notification Center',
        category: 'Notifications',
        shortcut: hint('toggle-notifications'),
        icon: <Bell size={14} />,
        run: () => setNotificationsOpen(true),
      },
      {
        id: 'open-settings',
        label: 'Open Settings',
        category: 'App',
        shortcut: hint('open-settings'),
        icon: <Settings size={14} />,
        run: () => setSettingsOpen(true),
      },
      {
        id: 'broadcast-input',
        label: 'Broadcast Input… (type into several panes)',
        category: 'Pane',
        icon: <Radio size={14} />,
        run: () => {
          const ws = snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
          const pane = ws ? findPane(ws.root, ws.focusedPaneId) : null;
          startBroadcastChoice(pane?.activeSurfaceId);
        },
      },
      {
        id: 'activity-timeline',
        label: 'Activity Timeline (focused pane)',
        category: 'Pane',
        icon: <History size={14} />,
        run: () => {
          const ws = snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
          const pane = ws ? findPane(ws.root, ws.focusedPaneId) : null;
          if (pane) useMuxStore.getState().setActivitySurfaceId(pane.activeSurfaceId);
        },
      },
      {
        id: 'restart-host',
        label: 'Restart background host',
        category: 'App',
        icon: <RefreshCw size={14} />,
        run: () => useMuxStore.getState().setHostRestartPrompt('manual'),
      },
      {
        id: 'open-shortcuts',
        label: 'Show Keyboard Shortcuts',
        category: 'App',
        shortcut: hint('open-shortcuts'),
        icon: <HelpCircle size={14} />,
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'search-all',
        label: 'Search All Panes…',
        category: 'Search',
        shortcut: hint('search-all'),
        icon: <Search size={14} />,
        run: () => useMuxStore.getState().setSearchAllOpen(true),
      },
      {
        id: 'review-changes',
        label: `Review Changes in "${activeWs?.customTitle ?? activeWs?.title ?? ''}"`,
        category: 'Git',
        icon: <GitCompare size={14} />,
        run: () => {
          if (activeWs) useMuxStore.getState().setReviewWorkspaceId(activeWs.id);
        },
      },
      {
        id: 'open-folder',
        label: 'Open Folder…',
        category: 'File',
        shortcut: hint('open-folder'),
        icon: <FolderOpen size={14} />,
        run: () => void openFolderPicker(),
      },
      {
        id: 'open-recipe',
        label: 'Open Recipe… (unimux.json)',
        category: 'File',
        icon: <FileJson size={14} />,
        run: () => void openRecipePicker(),
      },
      {
        id: 'save-recipe',
        label: 'Save Workspace as Recipe',
        category: 'File',
        icon: <FileOutput size={14} />,
        run: () => void saveWorkspaceRecipe(),
      },
      {
        id: 'add-folder',
        label: 'Add Folder to Workspace…',
        category: 'File',
        icon: <FolderPlus size={14} />,
        run: () => void addFolderPicker(),
      },
      {
        id: 'close-folder',
        label: `Close Folder "${activeWs?.customTitle ?? activeWs?.title ?? ''}"`,
        category: 'File',
        icon: <FolderX size={14} />,
        run: () => {
          if (activeWs) requestCloseFolder(activeWs.id);
        },
      },
      ...(snapshot.recentFolders ?? []).map((f) => ({
        id: `recent-${f.path}`,
        label: `Open Recent: ${folderName(f.path)} (${f.path})`,
        category: 'File',
        icon: <FolderOpen size={14} />,
        run: () => void openFolderPath(f.path),
      })),
      {
        id: 'close-workspace',
        label: `Close Workspace "${activeWs?.customTitle ?? activeWs?.title ?? ''}"`,
        category: 'Workspace',
        icon: <FolderPlus size={14} />,
        run: () => {
          if (activeWs) requestCloseWorkspace(activeWs.id);
        },
      },
    ];

    for (const prof of snapshot.shellProfiles) {
      base.push({
        id: `shell-${prof.id}`,
        label: `New Workspace with ${prof.name}`,
        category: 'Shell',
        icon: <Terminal size={14} />,
        run: () => void window.unimux.createWorkspace({ title: prof.name, shellProfileId: prof.id }),
      });
    }

    snapshot.workspaces.forEach((ws, idx) => {
      base.push({
        id: `switch-ws-${ws.id}`,
        label: `Switch to Workspace ${idx + 1}: ${ws.customTitle ?? ws.title}`,
        category: 'Switch',
        shortcut: idx < 9 ? hint(`workspace-${idx + 1}`) : undefined,
        icon: (
          <span
            style={{
              width: 9,
              height: 9,
              borderRadius: 3,
              background: ws.color,
              display: 'inline-block',
            }}
          />
        ),
        run: () => void window.unimux.selectWorkspace(ws.id),
      });
    });

    // E11: the focused pane's actions.
    const focusedPane = activeWs ? findPane(activeWs.root, activeWs.focusedPaneId) : null;
    if (activeWs && focusedPane) {
      const wsId = activeWs.id;
      const paneId = focusedPane.id;
      const report = (p: Promise<unknown>) => p.catch(reportPaneError);
      base.push(
        { id: 'pane-duplicate', label: 'Duplicate Pane', category: 'Pane', icon: <Copy size={14} />, run: () => void report(window.unimux.duplicatePane(wsId, paneId)) },
        {
          id: 'pane-pin',
          label: focusedPane.pinned ? 'Unpin Pane' : "Pin Pane (can't be closed)",
          category: 'Pane',
          icon: <Pin size={14} />,
          run: () => void report(window.unimux.setPanePinned(wsId, paneId, !focusedPane.pinned)),
        },
        { id: 'pane-close', label: 'Close Pane', category: 'Pane', shortcut: hint('close-pane'), icon: <X size={14} />, run: () => requestClosePane(wsId, paneId) },
      );
      if (snapshot.surfaces[focusedPane.activeSurfaceId]?.type === 'terminal') {
        base.push({ id: 'pane-export', label: 'Export Scrollback…', category: 'Pane', icon: <Download size={14} />, run: () => void exportScrollback(focusedPane.activeSurfaceId) });
      }
      for (const w of snapshot.workspaces) {
        if (w.id === wsId) continue;
        base.push({ id: `pane-move-${w.id}`, label: `Move Pane to ${w.customTitle ?? w.title}`, category: 'Pane', icon: <FolderInput size={14} />, run: () => void report(window.unimux.movePane(wsId, paneId, w.id)) });
      }
    }

    // E8: snippets go to the focused pane, or every pane chosen for broadcast input.
    for (const snippet of snapshot.settings.snippets ?? []) {
      base.push({
        id: `snippet-${snippet.id}`,
        label: `Snippet: ${snippet.name}`,
        category: 'Snippet',
        icon: <TextCursorInput size={14} />,
        run: () => sendSnippet(snippet),
      });
    }

    for (const theme of THEMES) {
      base.push({
        id: `theme-${theme.id}`,
        label: `Theme: ${theme.name}`,
        category: 'Theme',
        icon: <Palette size={14} />,
        run: () => void window.unimux.updateSettings({ themeId: theme.id }),
      });
    }

    return base;
  }, [snapshot, setNotificationsOpen, setSettingsOpen, setShortcutsOpen, setNewAgentOpen, setFleetOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q),
    );
  }, [actions, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const execute = (action: PaletteAction | undefined) => {
    if (!action) return;
    closeAllOverlays();
    action.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAllOverlays();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(filtered[selectedIdx]);
    }
  };

  return (
    <div
      onClick={closeAllOverlays}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-start',
        paddingTop: 76,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={{
          width: 'min(580px, 92vw)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.6)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 14px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <Search size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command, workspace, shell, or theme..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: 13.5,
            }}
          />
          <span className="kbd-badge">Esc</span>
        </div>

        <div style={{ maxHeight: 380, overflowY: 'auto', padding: 6 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
              No matching commands
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => execute(item)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: 'none',
                    background: selected ? 'var(--accent-soft)' : 'transparent',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span style={{ color: selected ? 'var(--accent)' : 'var(--text-secondary)', display: 'flex' }}>
                      {item.icon}
                    </span>
                    <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.label}
                    </span>
                  </span>

                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.category}</span>
                    {item.shortcut && <span className="kbd-badge">{item.shortcut}</span>}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
