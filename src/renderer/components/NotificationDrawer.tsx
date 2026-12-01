import React from 'react';
import { Bell, BellOff, CheckCircle2, Info, Sparkles, Trash2, AlertTriangle, X, XCircle } from 'lucide-react';
import { useMuxStore } from '@renderer/store/useMuxStore';

function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

export const NotificationDrawer: React.FC = () => {
  const open = useMuxStore((s) => s.notificationsOpen);
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setNotificationsOpen);

  if (!open || !snapshot) return null;

  const notifications = snapshot.notifications;
  const workspaceById = new Map(snapshot.workspaces.map((w) => [w.id, w]));

  const levelIcon = (level: string) => {
    if (level === 'success') return <CheckCircle2 size={14} style={{ color: 'var(--success)' }} />;
    if (level === 'warn') return <AlertTriangle size={14} style={{ color: 'var(--warning)' }} />;
    if (level === 'error') return <XCircle size={14} style={{ color: 'var(--danger)' }} />;
    return <Info size={14} style={{ color: 'var(--accent)' }} />;
  };

  return (
    <div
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
            className="icon-btn"
            title="Send Test Notification"
            onClick={() => void window.unimux.triggerTestNotification()}
          >
            <Sparkles size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Clear All Notifications"
            onClick={() => void window.unimux.clearAllNotifications()}
          >
            <Trash2 size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Close"
            onClick={() => setOpen(false)}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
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
          notifications.map((n) => {
            const ws = workspaceById.get(n.workspaceId);
            return (
              <div
                key={n.id}
                onClick={() => {
                  if (n.surfaceId) {
                    void window.unimux.selectSurface(n.surfaceId);
                  } else {
                    void window.unimux.selectWorkspace(n.workspaceId);
                  }
                  setOpen(false);
                }}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: n.read ? 'var(--bg-surface)' : 'var(--bg-elevated)',
                  border: n.read ? '1px solid var(--border)' : '1px solid var(--accent)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
                    {levelIcon(n.level)}
                    <span>{n.title}</span>
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {formatRelativeTime(n.createdAt)}
                  </span>
                </div>
                {n.subtitle && (
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{n.subtitle}</div>
                )}
                {n.body && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{n.body}</div>
                )}
                {ws && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 2,
                        background: ws.color,
                        display: 'inline-block',
                      }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {ws.customTitle ?? ws.title}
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
