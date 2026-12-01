import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { useMuxStore } from '@renderer/store/useMuxStore';

const SHORTCUT_GROUPS = [
  {
    title: 'Workspaces & Sidebar',
    items: [
      ['New Workspace', 'Ctrl+N'],
      ['Switch Workspace 1-9', 'Ctrl+1 .. 9'],
      ['Next / Previous Workspace', 'Ctrl+Shift+] / ['],
      ['Toggle Sidebar', 'Ctrl+B'],
    ],
  },
  {
    title: 'Panes & Surfaces',
    items: [
      ['Split Right', 'Ctrl+D'],
      ['Split Down', 'Ctrl+Shift+D'],
      ['New Terminal Tab', 'Ctrl+T'],
      ['Split Browser Pane', 'Ctrl+Shift+B'],
      ['Close Current Surface', 'Ctrl+W'],
      ['Focus Adjacent Pane', 'Alt+Arrow'],
      ['Next / Previous Tab', 'Ctrl+Tab / Ctrl+Shift+Tab'],
      ['Zoom / Restore Pane', 'Ctrl+Shift+Z'],
    ],
  },
  {
    title: 'Terminal & Overlays',
    items: [
      ['Command Palette', 'Ctrl+Shift+P'],
      ['Find in Terminal', 'Ctrl+Shift+F'],
      ['Jump to Latest Unread', 'Ctrl+Shift+U'],
      ['Notification Center', 'Ctrl+Shift+I'],
      ['Zoom Font In / Out / Reset', 'Ctrl+= / - / 0'],
      ['Settings', 'Ctrl+,'],
      ['Keyboard Shortcuts', 'Ctrl+/'],
    ],
  },
];

export const ShortcutsModal: React.FC = () => {
  const open = useMuxStore((s) => s.shortcutsOpen);
  const setOpen = useMuxStore((s) => s.setShortcutsOpen);

  if (!open) return null;

  return (
    <div
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(0, 0, 0, 0.58)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(620px, 92vw)',
          maxHeight: '84vh',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 14 }}>
            <Keyboard size={16} style={{ color: 'var(--accent)' }} />
            <span>Keyboard Shortcuts</span>
          </span>
          <button type="button" className="icon-btn" onClick={() => setOpen(false)}>
            <X size={16} />
          </button>
        </div>

        <div style={{ overflowY: 'auto', padding: 18, display: 'grid', gridTemplateColumns: '1fr', gap: 16 }}>
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--text-muted)',
                  marginBottom: 8,
                }}
              >
                {group.title}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {group.items.map(([label, shortcut]) => (
                  <div
                    key={label}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      borderRadius: 6,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <span style={{ fontSize: 12 }}>{label}</span>
                    <span className="kbd-badge">{shortcut}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
