import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutOverrides } from '@renderer/hooks/useShortcutHint';
import {
  SHORTCUT_DEFS,
  effectiveChords,
  formatChord,
  type ShortcutGroup,
  type ShortcutOverrides,
} from '@shared/shortcuts';

const GROUP_ORDER: ShortcutGroup[] = ['Workspaces', 'Panes & Tabs', 'Terminal', 'General'];

interface Row {
  label: string;
  keys: string;
}

/** Rows per group, generated from the shared shortcut definitions and the effective bindings. */
function buildGroups(overrides: ShortcutOverrides): Array<{ title: string; rows: Row[] }> {
  const chords = effectiveChords(overrides);
  const keysFor = (action: string) => (chords.get(action) ?? []).map(formatChord).join(' / ') || 'Unbound';

  return GROUP_ORDER.map((group) => {
    const defs = SHORTCUT_DEFS.filter((d) => d.group === group);
    const rows: Row[] = [];
    const workspaceDefs = defs.filter((d) => d.action.startsWith('workspace-'));
    // Collapse "Switch to Workspace 1..9" into one row while it follows the Ctrl+N pattern.
    const collapsible = workspaceDefs.length === 9 && workspaceDefs.every((d, i) => {
      const c = chords.get(d.action) ?? [];
      return c.length === 1 && c[0] === `ctrl+${i + 1}`;
    });
    for (const def of defs) {
      if (collapsible && def.action.startsWith('workspace-')) {
        if (def.action === 'workspace-1') rows.push({ label: 'Switch Workspace 1-9', keys: 'Ctrl+1 .. 9' });
        continue;
      }
      rows.push({ label: def.label, keys: keysFor(def.action) });
    }
    return { title: group, rows };
  });
}

export const ShortcutsModal: React.FC = () => {
  const open = useMuxStore((s) => s.shortcutsOpen);
  const setOpen = useMuxStore((s) => s.setShortcutsOpen);

  const overrides = useShortcutOverrides();

  if (!open) return null;
  const groups = buildGroups(overrides);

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
          {groups.map((group) => (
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
                {group.rows.map(({ label, keys }) => (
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
                    <span className="kbd-badge">{keys}</span>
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
