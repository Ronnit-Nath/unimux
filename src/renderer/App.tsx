import React, { useEffect } from 'react';
import { findPane } from '@shared/splitTree';
import { CommandPalette } from './components/CommandPalette';
import { FleetView } from './components/FleetView';
import { NewAgentDialog } from './components/NewAgentDialog';
import { NotificationDrawer } from './components/NotificationDrawer';
import { SettingsModal } from './components/SettingsModal';
import { StatusBar } from './components/StatusBar';
import { ShortcutsModal } from './components/ShortcutsModal';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { WorkspaceView } from './components/WorkspaceView';
import { WorktreeCloseDialog } from './components/WorktreeCloseDialog';
import { CloseFolderDialog } from './components/CloseFolderDialog';
import { ReviewPanel } from './components/ReviewPanel';
import { QuickReply } from './components/QuickReply';
import { SearchAllPanel } from './components/SearchAllPanel';
import { Notice } from './components/Notice';
import { PanelErrorBoundary } from './components/PanelErrorBoundary';
import { HostUpdateDialog } from './components/HostUpdateDialog';
import { RecipeDialog } from './components/RecipeDialog';
import { BroadcastBanner } from './components/BroadcastBanner';
import { ActivityPanel } from './components/ActivityPanel';
import { Announcer } from './components/Announcer';
import { cycleRegion } from './services/regions';
import { reducedMotion, systemPrefersReducedMotion } from './services/motion';
import { stopBroadcast } from './services/broadcast';
import { openFolderPicker } from './services/folderActions';
import { toggleExplorer } from './services/explorerActions';
import { ipcErrorMessage } from './services/ipcError';
import { resolveLinkPath } from '@shared/fileLinks';
import { requestClosePane, requestCloseSurface } from './services/closeActions';
import { terminalRegistry } from './services/terminalRegistry';
import { useRestoreTerminalFocus } from './hooks/useRestoreTerminalFocus';
import { useShallow } from 'zustand/react/shallow';
import { useMuxStore } from './store/useMuxStore';

export const App: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const theme = useMuxStore((s) => s.theme);
  const setSnapshot = useMuxStore((s) => s.setSnapshot);
  useRestoreTerminalFocus();

  // Apply CSS custom properties whenever theme changes
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--bg-base', theme.ui.bgBase);
    root.style.setProperty('--bg-sidebar', theme.ui.bgSidebar);
    root.style.setProperty('--bg-surface', theme.ui.bgSurface);
    root.style.setProperty('--bg-elevated', theme.ui.bgElevated);
    root.style.setProperty('--bg-hover', theme.ui.bgHover);
    root.style.setProperty('--bg-active', theme.ui.bgActive);
    root.style.setProperty('--border', theme.ui.border);
    root.style.setProperty('--border-strong', theme.ui.borderStrong);
    root.style.setProperty('--text-primary', theme.ui.textPrimary);
    root.style.setProperty('--text-secondary', theme.ui.textSecondary);
    root.style.setProperty('--text-muted', theme.ui.textMuted);
    root.style.setProperty('--accent', theme.ui.accent);
    root.style.setProperty('--accent-soft', theme.ui.accentSoft);
    root.style.setProperty('--success', theme.ui.success);
    root.style.setProperty('--warning', theme.ui.warning);
    root.style.setProperty('--danger', theme.ui.danger);
    root.style.setProperty('--unread-ring', theme.ui.unreadRing);
    root.style.setProperty('--on-state', theme.ui.onState);
    root.style.setProperty('--wait-tint', theme.ui.waitTint);
    root.style.setProperty('--wait-line', theme.ui.waitLine);
  }, [theme]);

  // E7: the terminals' key map has Esc = stop broadcast only while it's on.
  const broadcastOn = useMuxStore((s) => s.broadcast?.phase === 'on');
  useEffect(() => terminalRegistry.setBroadcastMode(broadcastOn), [broadcastOn]);

  // E12: reduced motion (Windows' animation effects off, or the setting).
  const [systemReduce, setSystemReduce] = React.useState(systemPrefersReducedMotion);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const on = () => setSystemReduce(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  const reduce = reducedMotion(systemReduce, snapshot?.settings.reduceMotion === true);
  useEffect(() => {
    document.documentElement.dataset.reduceMotion = reduce ? 'on' : 'off';
    terminalRegistry.setReducedMotion(reduce);
  }, [reduce]);

  const uiFont = snapshot?.settings.uiFont ?? 'default';
  useEffect(() => {
    document.documentElement.dataset.typography = uiFont;
  }, [uiFont]);

  // Sync live terminals with settings, theme, and deleted surfaces
  useEffect(() => {
    if (!snapshot) return;
    terminalRegistry.setWindowsPty(snapshot.windowsPty);
    terminalRegistry.updateSettingsAndTheme(snapshot.settings, theme);
    terminalRegistry.syncActiveSurfaces(new Set(Object.keys(snapshot.surfaces)));
    // E6: Ctrl+click on src/a.ts:42 opens the file at that line in the editor from Settings.
    terminalRegistry.setFileLinkHandler((surfaceId, link) => {
      const surface = useMuxStore.getState().snapshot?.surfaces[surfaceId];
      const cwd = surface?.type === 'terminal' ? surface.cwd : '';
      window.unimux
        .openInEditor(resolveLinkPath(link.path, cwd), link.line, link.col)
        .catch((err: unknown) => useMuxStore.getState().showNotice(ipcErrorMessage(err)));
    });
    terminalRegistry.setLinkHandler((url) => {
      if (snapshot.settings.openLinksInEmbeddedBrowser) {
        void window.unimux.splitPane({
          orientation: 'right',
          surfaceType: 'browser',
          url,
        });
      } else {
        window.unimux.openExternalUrl(url);
      }
    });
  }, [snapshot, theme]);

  // Initial state & live main->renderer updates
  useEffect(() => {
    void window.unimux.getInitialState().then(setSnapshot);
    const unsubState = window.unimux.onStateChange(setSnapshot);
    // E2: a waiting agent's toast was clicked.
    const unsubReply = window.unimux.onQuickReply((surfaceId) => useMuxStore.getState().setQuickReplySurfaceId(surfaceId));

    const unsubShortcut = window.unimux.onShortcutAction((action) => {
      const state = useMuxStore.getState();
      const snap = state.snapshot;
      if (!snap) return;

      const activeWs =
        snap.workspaces.find((w) => w.id === snap.activeWorkspaceId) ?? snap.workspaces[0];
      const activePane = activeWs ? findPane(activeWs.root, activeWs.focusedPaneId) : null;

      if (action === 'toggle-sidebar') {
        void window.unimux.updateSettings({ sidebarCollapsed: !snap.settings.sidebarCollapsed });
      } else if (action === 'command-palette') {
        state.setCommandPaletteOpen(!state.commandPaletteOpen);
      } else if (action === 'toggle-notifications') {
        state.setNotificationsOpen(!state.notificationsOpen);
      } else if (action === 'open-settings') {
        state.setSettingsOpen(!state.settingsOpen);
      } else if (action === 'open-shortcuts') {
        state.setShortcutsOpen(!state.shortcutsOpen);
      } else if (action === 'jump-unread') {
        void window.unimux.jumpToLatestUnread();
      } else if (action === 'fleet-view') {
        state.setFleetOpen(!state.fleetOpen);
      } else if (action === 'jump-waiting') {
        void window.unimux.focusNextInState('waiting');
      } else if (action === 'toggle-zoom') {
        void window.unimux.toggleZoomPane();
      } else if (action === 'find-in-terminal') {
        if (activePane && snap.surfaces[activePane.activeSurfaceId]?.type === 'terminal') {
          state.setFindTerminalSurfaceId(
            state.findTerminalSurfaceId === activePane.activeSurfaceId
              ? null
              : activePane.activeSurfaceId,
          );
        }
      } else if (action === 'clear-scrollback') {
        if (activePane && snap.surfaces[activePane.activeSurfaceId]?.type === 'terminal') {
          terminalRegistry.clearTerminal(activePane.activeSurfaceId);
        }
      } else if (action === 'split-right') {
        void window.unimux.splitPane({ orientation: 'right' });
      } else if (action === 'split-down') {
        void window.unimux.splitPane({ orientation: 'down' });
      } else if (action === 'new-workspace') {
        void window.unimux.createWorkspace();
      } else if (action === 'search-all') {
        state.setSearchAllOpen(!state.searchAllOpen);
      } else if (action === 'focus-next-region' || action === 'focus-prev-region') {
        cycleRegion(action === 'focus-next-region' ? 1 : -1);
      } else if (action === 'close-pane') {
        if (activeWs && activePane) requestClosePane(activeWs.id, activePane.id);
      } else if (action.startsWith('resize-pane-')) {
        void window.unimux.resizePane(action.slice('resize-pane-'.length) as 'left' | 'right' | 'up' | 'down');
      } else if (action.startsWith('focus-pane-')) {
        void window.unimux.focusPaneIndex(Number(action.slice('focus-pane-'.length)) - 1);
      } else if (action === 'stop-broadcast') {
        stopBroadcast();
      } else if (action === 'toggle-explorer') {
        toggleExplorer();
      } else if (action === 'open-folder') {
        void openFolderPicker();
      } else if (action === 'new-agent-worktree') {
        state.setNewAgentOpen(!state.newAgentOpen);
      } else if (action === 'new-surface') {
        void window.unimux.createSurfaceInPane({ surfaceType: 'terminal' });
      } else if (action === 'new-browser') {
        void window.unimux.splitPane({
          orientation: 'right',
          surfaceType: 'browser',
          url: 'http://localhost:5173',
        });
      } else if (action === 'close-surface') {
        if (activePane) {
          requestCloseSurface(activePane.activeSurfaceId);
        }
      } else if (action === 'next-surface') {
        void window.unimux.cycleSurface(1);
      } else if (action === 'prev-surface') {
        void window.unimux.cycleSurface(-1);
      } else if (action === 'next-workspace') {
        void window.unimux.cycleWorkspace(1);
      } else if (action === 'prev-workspace') {
        void window.unimux.cycleWorkspace(-1);
      } else if (action === 'focus-left') {
        void window.unimux.focusDirection('left');
      } else if (action === 'focus-right') {
        void window.unimux.focusDirection('right');
      } else if (action === 'focus-up') {
        void window.unimux.focusDirection('up');
      } else if (action === 'focus-down') {
        void window.unimux.focusDirection('down');
      } else if (action === 'zoom-in') {
        void window.unimux.updateSettings({
          fontSize: Math.min(24, snap.settings.fontSize + 1),
        });
      } else if (action === 'zoom-out') {
        void window.unimux.updateSettings({
          fontSize: Math.max(9, snap.settings.fontSize - 1),
        });
      } else if (action === 'zoom-reset') {
        void window.unimux.updateSettings({ fontSize: 13.5 });
      } else if (action.startsWith('workspace-')) {
        const idx = Number(action.slice('workspace-'.length)) - 1;
        void window.unimux.selectWorkspaceByIndex(idx);
      }
    });

    return () => {
      unsubState();
      unsubReply();
      unsubShortcut();
    };
  }, [setSnapshot]);

  if (!snapshot) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg-base)',
          color: 'var(--text-secondary)',
        }}
      >
        Starting Unimux...
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}>
      <TitleBar />
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        <PanelErrorBoundary name="Sidebar" style={{ width: snapshot.settings.sidebarWidth, flexShrink: 0 }}>
          <Sidebar />
        </PanelErrorBoundary>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <BroadcastBanner />
          <main data-region="panes" aria-label="Panes" style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
            {snapshot.workspaces.map((ws) => (
              <WorkspaceView
                key={ws.id}
                workspace={ws}
                isActiveWorkspace={ws.id === snapshot.activeWorkspaceId}
              />
            ))}
          </main>
        </div>
      </div>
      <StatusBar />

      <Dialogs />
      <Announcer />
    </div>
  );
};

/**
 * Every dialog behind its own error boundary: a crash shows an error card with Close instead
 * of a blank window. Closing the dialog (or the card) clears the error for the next open.
 */
const Dialogs: React.FC = () => {
  // Only the open flags: the whole store would re-render every dialog on each state push.
  const s = useMuxStore(
    useShallow((st) => ({
      commandPaletteOpen: st.commandPaletteOpen,
      notificationsOpen: st.notificationsOpen,
      settingsOpen: st.settingsOpen,
      shortcutsOpen: st.shortcutsOpen,
      newAgentOpen: st.newAgentOpen,
      fleetOpen: st.fleetOpen,
      closeWorktreeId: st.closeWorktreeId,
      closeFolderId: st.closeFolderId,
      reviewWorkspaceId: st.reviewWorkspaceId,
      quickReplySurfaceId: st.quickReplySurfaceId,
      searchAllOpen: st.searchAllOpen,
      noticeId: st.notice?.id,
      hostRestartPrompt: st.hostRestartPrompt,
      recipeDialog: st.recipeDialog,
      activitySurfaceId: st.activitySurfaceId,
    })),
  );
  const st = useMuxStore.getState();
  const guard = (name: string, open: unknown, close: () => void, node: React.ReactNode) => (
    <PanelErrorBoundary name={name} resetKey={open} onClose={close}>
      {node}
    </PanelErrorBoundary>
  );
  return (
    <>
      {guard('Command palette', s.commandPaletteOpen, () => st.setCommandPaletteOpen(false), <CommandPalette />)}
      {guard('Notifications', s.notificationsOpen, () => st.setNotificationsOpen(false), <NotificationDrawer />)}
      {guard('Settings', s.settingsOpen, () => st.setSettingsOpen(false), <SettingsModal />)}
      {guard('Keyboard shortcuts', s.shortcutsOpen, () => st.setShortcutsOpen(false), <ShortcutsModal />)}
      {guard('New agent', s.newAgentOpen, () => st.setNewAgentOpen(false), <NewAgentDialog />)}
      {guard('Fleet view', s.fleetOpen, () => st.setFleetOpen(false), <FleetView />)}
      {guard('Close worktree', s.closeWorktreeId, () => st.setCloseWorktreeId(null), <WorktreeCloseDialog />)}
      {guard('Close folder', s.closeFolderId, () => st.setCloseFolderId(null), <CloseFolderDialog />)}
      {guard('Review', s.reviewWorkspaceId, () => st.setReviewWorkspaceId(null), <ReviewPanel />)}
      {guard('Quick reply', s.quickReplySurfaceId, () => st.setQuickReplySurfaceId(null), <QuickReply />)}
      {guard('Search everywhere', s.searchAllOpen, () => st.setSearchAllOpen(false), <SearchAllPanel />)}
      {guard('Notice', s.noticeId, () => st.showNotice(null), <Notice />)}
      {guard('Restart background host', s.hostRestartPrompt, () => st.setHostRestartPrompt(null), <HostUpdateDialog />)}
      {guard('Recipe', s.recipeDialog, () => st.setRecipeDialog(null), <RecipeDialog />)}
      {guard('Activity', s.activitySurfaceId, () => st.setActivitySurfaceId(null), <ActivityPanel />)}
    </>
  );
};
