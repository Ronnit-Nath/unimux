import React, { useEffect, useState } from 'react';
import {
  Bell,
  Columns2,
  Command,
  Globe,
  HelpCircle,
  Minus,
  PanelLeft,
  PanelLeftClose,
  Plus,
  Rows2,
  Settings,
  Square,
  Copy,
  FolderTree,
  X,
} from 'lucide-react';
import { agentEntries } from '@shared/paneStates';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { FileMenu } from './FileMenu';
import { toggleExplorer } from '@renderer/services/explorerActions';

export const TitleBar: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const setCommandPaletteOpen = useMuxStore((s) => s.setCommandPaletteOpen);
  const setNotificationsOpen = useMuxStore((s) => s.setNotificationsOpen);
  const setSettingsOpen = useMuxStore((s) => s.setSettingsOpen);
  const setShortcutsOpen = useMuxStore((s) => s.setShortcutsOpen);
  const notificationsOpen = useMuxStore((s) => s.notificationsOpen);
  const explorerShown = useMuxStore((s) => s.sidebarView === 'explorer' && !s.snapshot?.settings.sidebarCollapsed);
  const { hint, withHint } = useShortcutHint();
  const jumpTitle = withHint('Jump to the agent that has waited longest', 'jump-waiting');

  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    void window.unimux.windowIsMaximized().then(setIsMaximized);
    return window.unimux.onMaximizedChange(setIsMaximized);
  }, []);

  if (!snapshot) return null;

  const activeWs =
    snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId) ?? snapshot.workspaces[0];
  const unreadTotal = snapshot.notifications.filter((n) => !n.read).length;
  const sidebarCollapsed = snapshot.settings.sidebarCollapsed;
  const activeMeta = activeWs ? snapshot.metadata[activeWs.id] : undefined;
  const agents = agentEntries(snapshot);
  const needYou = agents.filter((a) => a.surface.agent!.state === 'waiting').length;

  return (
    <header
      data-region="titlebar"
      aria-label="Title bar"
      className="app-drag"
      style={{
        height: 36,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'var(--bg-sidebar)',
        borderBottom: '1px solid var(--border)',
        paddingLeft: 10,
        paddingRight: 0,
        flexShrink: 0,
      }}
    >
      {/* Left: Brand + Sidebar Toggle + Workspace Breadcrumb */}
      <div className="app-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <button
          type="button"
          className="icon-btn"
          title={withHint(sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar', 'toggle-sidebar')}
          onClick={() => void window.unimux.updateSettings({ sidebarCollapsed: !sidebarCollapsed })}
        >
          {sidebarCollapsed ? <PanelLeft size={15} /> : <PanelLeftClose size={15} />}
        </button>
        <FileMenu />

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: 3,
              background: activeWs?.color ?? 'var(--accent)',
              display: 'inline-block',
            }}
          />
          <span
            data-testid="brand"
            style={{ fontWeight: 700, fontSize: 13, letterSpacing: '0.02em', color: 'var(--accent)' }}
          >
            unimux
          </span>
        </div>

        {activeWs && (
          <>
            <span style={{ color: 'var(--text-muted)' }}>/</span>
            <span
              style={{
                fontSize: 13,
                color: 'var(--text-primary)',
                maxWidth: 220,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {activeWs.customTitle ?? activeWs.title}
            </span>
            {activeMeta?.git?.branch && (
              <span
                style={{
                  fontSize: 11,
                  fontFamily: 'var(--font-mono)',
                  color: activeMeta.git.dirty ? 'var(--warning)' : 'var(--text-muted)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  padding: '1px 6px',
                }}
              >
                {activeMeta.git.branch}
                {activeMeta.git.dirty ? '*' : ''}
              </span>
            )}
          </>
        )}
      </div>

      {/* Center: Quick Command Palette Trigger */}
      <div className="app-no-drag" style={{ display: 'flex', alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            height: 24,
            padding: '0 10px',
            borderRadius: 6,
            border: '1px solid var(--border)',
            background: 'var(--bg-base)',
            color: 'var(--text-muted)',
            fontSize: 11.5,
            cursor: 'pointer',
            minWidth: 210,
            justifyContent: 'space-between',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Command size={12} />
            <span>Command Palette...</span>
          </span>
          {hint('command-palette') && <span className="kbd-badge">{hint('command-palette')}</span>}
        </button>
      </div>

      {/* Right: Quick Actions + Window Controls */}
      <div className="app-no-drag" style={{ display: 'flex', alignItems: 'center', height: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, paddingRight: 8 }}>
          <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginRight: 8 }}>
            {agents.length > 0 && (
              <button
                type="button"
                data-testid="agent-count"
                className="state-count"
                title={withHint('Fleet View', 'fleet-view')}
                onClick={() => useMuxStore.getState().setFleetOpen(true)}
              >
                {agents.length} {agents.length === 1 ? 'agent' : 'agents'}
              </button>
            )}
            {needYou > 0 && (
              <button
                type="button"
                data-testid="need-you"
                className="need-you-pill"
                title={jumpTitle}
                onClick={() => void window.unimux.focusNextInState('waiting')}
              >
                {needYou} need you
              </button>
            )}
          </div>
          <button
            type="button"
            className={`icon-btn ${explorerShown ? 'active' : ''}`}
            aria-label="Explorer"
            title={withHint('Explorer', 'toggle-explorer')}
            onClick={toggleExplorer}
          >
            <FolderTree size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('New Workspace', 'new-workspace')}
            onClick={() => void window.unimux.createWorkspace()}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Split Right', 'split-right')}
            onClick={() => void window.unimux.splitPane({ orientation: 'right' })}
          >
            <Columns2 size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Split Down', 'split-down')}
            onClick={() => void window.unimux.splitPane({ orientation: 'down' })}
          >
            <Rows2 size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Split Browser Pane', 'new-browser')}
            onClick={() =>
              void window.unimux.splitPane({
                orientation: 'right',
                surfaceType: 'browser',
                url: 'http://localhost:5173',
              })
            }
          >
            <Globe size={14} />
          </button>

          <button
            type="button"
            className={`icon-btn ${notificationsOpen ? 'active' : ''}`}
            title={withHint('Notifications', 'toggle-notifications')}
            onClick={() => setNotificationsOpen(!notificationsOpen)}
            style={{ position: 'relative' }}
          >
            <Bell size={14} />
            {unreadTotal > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  minWidth: 14,
                  height: 14,
                  padding: '0 3px',
                  borderRadius: 999,
                  background: 'var(--accent)',
                  color: '#fff',
                  fontSize: 9.5,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {unreadTotal > 9 ? '9+' : unreadTotal}
              </span>
            )}
          </button>

          <button
            type="button"
            className="icon-btn"
            title={withHint('Keyboard Shortcuts', 'open-shortcuts')}
            onClick={() => setShortcutsOpen(true)}
          >
            <HelpCircle size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={withHint('Settings', 'open-settings')}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={14} />
          </button>
        </div>

        {/* Native-style Windows Caption Buttons */}
        <div style={{ display: 'flex', alignItems: 'center', height: '100%' }}>
          <WindowButton title="Minimize" onClick={() => window.unimux.windowMinimize()}>
            <Minus size={13} />
          </WindowButton>
          <WindowButton
            title={isMaximized ? 'Restore' : 'Maximize'}
            onClick={() => window.unimux.windowMaximizeToggle()}
          >
            {isMaximized ? <Copy size={11} /> : <Square size={11} />}
          </WindowButton>
          <WindowButton title="Close" danger onClick={() => window.unimux.windowClose()}>
            <X size={14} />
          </WindowButton>
        </div>
      </div>
    </header>
  );
};

const WindowButton: React.FC<{
  title: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, danger, onClick, children }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    style={{
      width: 42,
      height: '100%',
      border: 'none',
      background: 'transparent',
      color: 'var(--text-secondary)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      cursor: 'pointer',
      transition: 'background-color 120ms ease, color 120ms ease',
    }}
    onMouseEnter={(e) => {
      e.currentTarget.style.background = danger ? '#e11d48' : 'var(--bg-hover)';
      e.currentTarget.style.color = '#ffffff';
    }}
    onMouseLeave={(e) => {
      e.currentTarget.style.background = 'transparent';
      e.currentTarget.style.color = 'var(--text-secondary)';
    }}
  >
    {children}
  </button>
);
