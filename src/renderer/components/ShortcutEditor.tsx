import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Plus, RotateCcw, X } from 'lucide-react';
import {
  SHORTCUT_DEFS,
  assignChord,
  chordFromRecording,
  effectiveChords,
  findConflicts,
  formatChord,
  getShortcutDef,
  removeChord,
  resetAction,
  type ShortcutGroup,
  type ShortcutOverrides,
} from '@shared/shortcuts';

const GROUP_ORDER: ShortcutGroup[] = ['Workspaces', 'Panes & Tabs', 'Terminal', 'General'];

interface PendingClash {
  action: string;
  chord: string;
  owners: string[];
}

interface Props {
  overrides: ShortcutOverrides;
  onChange: (next: ShortcutOverrides) => void;
}

/**
 * Settings section for rebinding shortcuts. While a row is recording, main is told to stop
 * intercepting shortcuts (otherwise pressing e.g. Ctrl+D would split a pane instead of being
 * recorded), and every keydown is captured here before anything else sees it.
 */
export const ShortcutEditor: React.FC<Props> = ({ overrides, onChange }) => {
  const [recording, setRecording] = useState<string | null>(null);
  const [error, setError] = useState<{ action: string; message: string } | null>(null);
  const [pending, setPending] = useState<PendingClash | null>(null);
  const [filter, setFilter] = useState('');

  const chords = useMemo(() => effectiveChords(overrides), [overrides]);
  const conflicts = useMemo(() => findConflicts(overrides), [overrides]);
  const clashing = useMemo(() => new Set(conflicts.map((c) => c.chord)), [conflicts]);

  // Latest values for the key listener, so it subscribes once per recording rather than on
  // every parent re-render (the snapshot updates every few seconds).
  const latest = useRef({ chords, overrides, onChange });
  latest.current = { chords, overrides, onChange };

  useEffect(() => {
    if (!recording) return;
    window.unimux.setShortcutRecording(true);

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const result = chordFromRecording({
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        meta: e.metaKey,
        shift: e.shiftKey,
        alt: e.altKey,
      });
      if (result.kind === 'pending') return;
      if (result.kind === 'cancel') {
        setRecording(null);
        return;
      }
      if (result.kind === 'invalid') {
        setError({
          action: recording,
          message: `${formatChord(result.chord)} can't be a shortcut: add Ctrl or Alt, or use an F-key.`,
        });
        return;
      }
      const { chords, overrides, onChange } = latest.current;
      const chord = result.chord;
      setRecording(null);
      setError(null);
      if ((chords.get(recording) ?? []).includes(chord)) return;
      const owners = Array.from(chords.entries())
        .filter(([action, list]) => action !== recording && list.includes(chord))
        .map(([action]) => action);
      if (owners.length > 0) {
        setPending({ action: recording, chord, owners });
      } else {
        onChange(assignChord(overrides, recording, chord));
      }
    };
    const stop = () => setRecording(null);

    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', stop);
      window.unimux.setShortcutRecording(false);
    };
  }, [recording]);

  const startRecording = (action: string) => {
    setPending(null);
    setError(null);
    setRecording(action);
  };

  const needle = filter.trim().toLowerCase();
  const matches = (action: string, label: string) =>
    !needle ||
    label.toLowerCase().includes(needle) ||
    (chords.get(action) ?? []).some((c) => formatChord(c).toLowerCase().includes(needle));

  const labelOf = (action: string) => getShortcutDef(action)?.label ?? action;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by action or key…"
          aria-label="Filter shortcuts"
          style={{
            flex: 1,
            background: 'var(--bg-base)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: '6px 9px',
            color: 'var(--text-primary)',
            fontSize: 12.5,
            outline: 'none',
          }}
        />
        <button
          type="button"
          onClick={() => {
            setPending(null);
            onChange({});
          }}
          disabled={Object.keys(overrides).length === 0}
          style={smallButton(Object.keys(overrides).length === 0)}
        >
          Reset all shortcuts
        </button>
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
        Keys used here never reach the terminal. Remove a key (×) to give it back to the shell, e.g. Ctrl+D for
        end-of-input.
      </div>

      {conflicts.length > 0 && (
        <div role="alert" style={banner}>
          <AlertTriangle size={13} style={{ flexShrink: 0 }} />
          <span>
            {conflicts
              .map((c) => `${formatChord(c.chord)} is used by ${c.actions.map(labelOf).join(' and ')}`)
              .join('; ')}
            . Only the first one runs. Remove one of them.
          </span>
        </div>
      )}

      {GROUP_ORDER.map((group) => {
        const defs = SHORTCUT_DEFS.filter((d) => d.group === group && matches(d.action, d.label));
        if (defs.length === 0) return null;
        return (
          <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 4 }}>{group}</div>
            {defs.map((def) => {
              const list = chords.get(def.action) ?? [];
              const overridden = Object.prototype.hasOwnProperty.call(overrides, def.action);
              const isRecording = recording === def.action;
              return (
                <div key={def.action} style={row}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 24 }}>
                    <span style={{ flex: 1, fontSize: 12 }}>
                      {def.label}
                      {overridden && <span style={{ color: 'var(--accent)', marginLeft: 6, fontSize: 10.5 }}>custom</span>}
                    </span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' }}>
                      {list.length === 0 && !isRecording && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Unbound</span>
                      )}
                      {list.map((chord) => (
                        <span
                          key={chord}
                          className="kbd-badge"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            borderColor: clashing.has(chord) ? 'var(--danger)' : undefined,
                            color: clashing.has(chord) ? 'var(--danger)' : undefined,
                          }}
                        >
                          {formatChord(chord)}
                          <button
                            type="button"
                            aria-label={`Remove ${formatChord(chord)} from ${def.label}`}
                            title="Remove this key"
                            onClick={() => onChange(removeChord(overrides, def.action, chord))}
                            style={chipX}
                          >
                            <X size={10} />
                          </button>
                        </span>
                      ))}
                      {isRecording && (
                        <span className="kbd-badge" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
                          Press keys… (Esc to cancel)
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Add a key for ${def.label}`}
                      title="Add a key"
                      onClick={() => (isRecording ? setRecording(null) : startRecording(def.action))}
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Reset ${def.label} to default`}
                      title={`Reset to default (${def.defaults.join(' / ') || 'unbound'})`}
                      disabled={!overridden}
                      style={{ opacity: overridden ? 1 : 0.3 }}
                      onClick={() => onChange(resetAction(overrides, def.action))}
                    >
                      <RotateCcw size={12} />
                    </button>
                  </div>

                  {error?.action === def.action && (
                    <div style={{ fontSize: 11.5, color: 'var(--danger)', marginTop: 4 }}>{error.message}</div>
                  )}

                  {pending?.action === def.action && (
                    <div style={{ ...banner, marginTop: 6 }}>
                      <span style={{ flex: 1 }}>
                        {formatChord(pending.chord)} is already used by {pending.owners.map(labelOf).join(' and ')}.
                      </span>
                      <button
                        type="button"
                        style={smallButton(false)}
                        onClick={() => {
                          onChange(assignChord(overrides, pending.action, pending.chord));
                          setPending(null);
                        }}
                      >
                        Replace
                      </button>
                      <button type="button" style={smallButton(false)} onClick={() => setPending(null)}>
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

const row: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 7,
  background: 'var(--bg-surface)',
  border: '1px solid var(--border)',
};

const banner: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '7px 10px',
  borderRadius: 7,
  border: '1px solid var(--warning)',
  color: 'var(--text-primary)',
  fontSize: 11.5,
  lineHeight: 1.45,
};

const chipX: React.CSSProperties = {
  display: 'inline-flex',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  padding: 0,
  cursor: 'pointer',
  opacity: 0.7,
};

function smallButton(disabled: boolean): React.CSSProperties {
  return {
    border: '1px solid var(--border)',
    background: 'var(--bg-elevated)',
    color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
    borderRadius: 6,
    padding: '4px 10px',
    fontSize: 11.5,
    cursor: disabled ? 'default' : 'pointer',
    whiteSpace: 'nowrap',
  };
}
