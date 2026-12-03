import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckCircle2,
  Info,
  Moon,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { NotificationItem } from '@shared/types';
import { useMuxStore } from '@renderer/store/useMuxStore';

function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

const levelIcon = (level: string) => {
  if (level === 'success') return <CheckCircle2 size={14} style={{ color: 'var(--success)' }} />;
  if (level === 'warn') return <AlertTriangle size={14} style={{ color: 'var(--warning)' }} />;
  if (level === 'error') return <XCircle size={14} style={{ color: 'var(--danger)' }} />;
  return <Info size={14} style={{ color: 'var(--accent)' }} />;
};

/**
 * B3 notification drawer (Ctrl+Shift+I): pane, message and time for each alert. Arrow keys
 * move, Enter (or a click) jumps to the pane. Mark one or all read; clear all; do-not-disturb.
 */
export const NotificationDrawer: React.FC = () => {
  const open = useMuxStore((s) => s.notificationsOpen);
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setNotificationsOpen);
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setSelected(0);
      listRef.current?.focus();
    }
  }, [open]);

  if (!open || !snapshot) return null;

  const notifications = snapshot.notifications;
  const workspaceById = new Map(snapshot.workspaces.map((w) => [w.id, w]));
  const dnd = snapshot.settings.doNotDisturb;
  const current = Math.min(selected, Math.max(0, notifications.length - 1));

  const jump = (n: NotificationItem) => {
    if (n.surfaceId && snapshot.surfaces[n.surfaceId]) void window.unimux.selectSurface(n.surfaceId);
    else void window.unimux.selectWorkspace(n.workspaceId);
    setOpen(false);
  };

  /** Keyboard selection: keep the selected entry in view as it moves through a long list. */
  const select = (index: number) => {
    setSelected(index);
    const n = notifications[index];
    if (n) document.getElementById(`notif-${n.id}`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      select(Math.min(notifications.length - 1, current + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      select(Math.max(0, current - 1));
    } else if (e.key === 'Enter' && notifications[current]) {
      e.preventDefault();
      jump(notifications[current]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Notifications"
      style={{
        position: 'fixed',
        top: 36,
        right: 0,
        bottom: 0,
        width: 360,
        maxWidth: '92vw',
        zIndex: 90,
        background: 'var(--bg-sidebar)',
        borderLeft: '1px solid var(--border-strong)',
        boxShadow: '-12px 0 36px rgba(0,0,0,0.45)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          padding: '12px 14px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Bell size={15} style={{ color: 'var(--accent)' }} />
          <span style={{ fontWeight: 600, fontSize: 13 }}>Notifications</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className={`icon-btn ${dnd ? 'active' : ''}`}
            data-action="dnd"
            aria-pressed={dnd}
            title={dnd ? 'Do not disturb is on: no toasts, flashing or sound' : 'Do not disturb'}
            onClick={() => void window.unimux.updateSettings({ doNotDisturb: !dnd })}
          >
            <Moon size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Send Test Notification"
            onClick={() => void window.unimux.triggerTestNotification()}
          >
            <Sparkles size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            data-action="mark-all-read"
            title="Mark All Read"
            onClick={() => void window.unimux.markAllNotificationsRead()}
          >
            <CheckCheck size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            data-action="clear-all"
            title="Clear All Notifications"
            onClick={() => void window.unimux.clearAllNotifications()}
          >
            <Trash2 size={14} />
          </button>
          <button type="button" className="icon-btn" title="Close" onClick={() => setOpen(false)}>
            <X size={15} />
          </button>
        </div>
      </div>

      <div
        ref={listRef}
        role="listbox"
        aria-label="Alerts"
        tabIndex={0}
        aria-activedescendant={notifications[current] ? `notif-${notifications[current].id}` : undefined}
        onKeyDown={onKeyDown}
        style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8, outline: 'none' }}
      >
        {notifications.length === 0 ? (
          <div
            style={{
              padding: '48px 16px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <BellOff size={24} />
            <div style={{ fontSize: 12.5 }}>No notifications yet</div>
            <div style={{ fontSize: 11.5, lineHeight: 1.5 }}>
              Run <code style={{ fontFamily: 'var(--font-mono)' }}>unimux notify --title &quot;Done&quot; --body &quot;Build passed&quot;</code> or emit OSC 9/99/777 from any shell.
            </div>
          </div>
        ) : (
          notifications.map((n, i) => {
            const ws = workspaceById.get(n.workspaceId);
            const surface = n.surfaceId ? snapshot.surfaces[n.surfaceId] : undefined;
            const isSelected = i === current;
            return (
              <div
                key={n.id}
                id={`notif-${n.id}`}
                role="option"
                aria-selected={isSelected}
                data-notification={n.id}
                onClick={() => jump(n)}
                // Only a real move selects: a cursor that rests where the drawer opens (mouseenter
                // without moving) mustn't steal the keyboard selection.
                onMouseMove={() => {
                  if (i !== current) setSelected(i);
                }}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: n.read ? 'var(--bg-surface)' : 'var(--bg-elevated)',
                  border: isSelected
                    ? '1px solid var(--accent)'
                    : n.read
                      ? '1px solid var(--border)'
                      : '1px solid var(--border-strong)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5, minWidth: 0 }}>
                    {levelIcon(n.level)}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.title}</span>
                    {!n.read && (
                      <span
                        aria-label="Unread"
                        style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', flexShrink: 0 }}
                      />
                    )}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <span className="tabular" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {formatRelativeTime(n.createdAt)}
                    </span>
                    {surface?.type === 'terminal' && surface.agent?.state === 'waiting' && (
                      // E2: answer it from here, without switching panes.
                      <button
                        type="button"
                        className="review-badge"
                        data-action="reply"
                        title="Reply without switching panes"
                        onClick={(e) => {
                          e.stopPropagation();
                          useMuxStore.getState().setQuickReplySurfaceId(surface.id);
                        }}
                      >
                        Reply
                      </button>
                    )}
                    {!n.read && (
                      <button
                        type="button"
                        className="icon-btn"
                        data-action="mark-read"
                        title="Mark Read"
                        style={{ padding: 2 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.unimux.markNotificationRead(n.id);
                        }}
                      >
                        <Check size={12} />
                      </button>
                    )}
                  </span>
                </div>
                {n.subtitle && <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{n.subtitle}</div>}
                {n.body && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{n.body}</div>
                )}
                {ws && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, minWidth: 0 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 2,
                        background: ws.color,
                        display: 'inline-block',
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ws.customTitle ?? ws.title}
                      {surface ? ` / ${surface.customTitle ?? surface.title}` : ''}
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
