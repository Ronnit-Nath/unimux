import React, { useState } from 'react';
import { AutomationEditor } from './AutomationEditor';
import { SnippetListEditor } from './SnippetListEditor';
import { Check, Copy, Settings, Terminal, X } from 'lucide-react';
import { DEFAULT_SETTINGS, THEMES } from '@shared/themes';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { AgentIntegrations } from './AgentIntegrations';
import { AgentListEditor } from './AgentListEditor';
import { ShortcutEditor } from './ShortcutEditor';

export const SettingsModal: React.FC = () => {
  const open = useMuxStore((s) => s.settingsOpen);
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setSettingsOpen);
  const [copiedSocket, setCopiedSocket] = useState(false);

  if (!open || !snapshot) return null;
  const settings = snapshot.settings;

  const update = (patch: Partial<typeof settings>) => {
    void window.unimux.updateSettings(patch);
  };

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
          width: 'min(680px, 94vw)',
          maxHeight: '86vh',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          borderRadius: 12,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings size={16} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>Unimux Settings</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={() => update(DEFAULT_SETTINGS)}
              style={{
                border: '1px solid var(--border)',
                background: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              Reset Defaults
            </button>
            <button type="button" className="icon-btn" onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Themes */}
          <section>
            <SectionTitle>Theme</SectionTitle>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))', gap: 8 }}>
              {THEMES.map((t) => {
                const active = settings.themeId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => update({ themeId: t.id })}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: 10,
                      borderRadius: 8,
                      border: active ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                      background: t.ui.bgSurface,
                      color: t.ui.textPrimary,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>{t.name}</span>
                      {active && <Check size={13} style={{ color: t.ui.accent }} />}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {[t.terminal.background, t.ui.accent, t.terminal.green, t.terminal.yellow, t.terminal.red, t.terminal.magenta].map(
                        (c, i) => (
                          <span
                            key={i}
                            style={{
                              width: 16,
                              height: 8,
                              borderRadius: 3,
                              background: c,
                              border: '1px solid rgba(255,255,255,0.12)',
                            }}
                          />
                        ),
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Typography & Cursor */}
          <section>
            <SectionTitle>Terminal Typography &amp; Cursor</SectionTitle>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <Field label="Font Family">
                <input
                  value={settings.fontFamily}
                  onChange={(e) => update({ fontFamily: e.target.value })}
                  style={inputStyle}
                />
              </Field>
              <Field label="App Font">
                <select
                  value={settings.uiFont}
                  onChange={(e) => update({ uiFont: e.target.value as 'default' | 'jetbrains-mono' })}
                  style={inputStyle}
                >
                  <option value="default">Default</option>
                  <option value="jetbrains-mono">JetBrains Mono (whole app)</option>
                </select>
              </Field>
              <Field label="Default Shell Profile">
                <select
                  value={settings.defaultShellId}
                  onChange={(e) => update({ defaultShellId: e.target.value })}
                  style={inputStyle}
                >
                  <option value="auto">Auto (Recommended)</option>
                  {snapshot.shellProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label={`Font Size (${settings.fontSize}px)`}>
                <input
                  type="range"
                  min={10}
                  max={22}
                  step={0.5}
                  value={settings.fontSize}
                  onChange={(e) => update({ fontSize: Number(e.target.value) })}
                  style={{ width: '100%' }}
                />
              </Field>

              <Field label={`Line Height (${settings.lineHeight})`}>
                <input
                  type="range"
                  min={1.0}
                  max={1.8}
                  step={0.05}
                  value={settings.lineHeight}
                  onChange={(e) => update({ lineHeight: Number(e.target.value) })}
                  style={{ width: '100%' }}
                />
              </Field>

              <Field label="Cursor Style">
                <select
                  value={settings.cursorStyle}
                  onChange={(e) =>
                    update({ cursorStyle: e.target.value as 'bar' | 'block' | 'underline' })
                  }
                  style={inputStyle}
                >
                  <option value="bar">Bar</option>
                  <option value="block">Block</option>
                  <option value="underline">Underline</option>
                </select>
              </Field>

              <Field label="Scrollback Lines">
                <input
                  type="number"
                  min={500}
                  max={100000}
                  step={500}
                  value={settings.scrollback}
                  onChange={(e) => update({ scrollback: Number(e.target.value) || 10000 })}
                  style={inputStyle}
                />
              </Field>
            </div>
          </section>

          {/* Behavior Toggles */}
          <section>
            <SectionTitle>Behavior &amp; Notifications</SectionTitle>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <ToggleRow
                label="Cursor Blink"
                checked={settings.cursorBlink}
                onChange={(v) => update({ cursorBlink: v })}
              />
              <ToggleRow
                label="Smart Ctrl+C / Ctrl+V"
                checked={settings.smartCopyPaste}
                onChange={(v) => update({ smartCopyPaste: v })}
              />
              <ToggleRow
                label="Copy on Selection"
                checked={settings.copyOnSelect}
                onChange={(v) => update({ copyOnSelect: v })}
              />
              <ToggleRow
                label="Open Links in Embedded Browser"
                checked={settings.openLinksInEmbeddedBrowser}
                onChange={(v) => update({ openLinksInEmbeddedBrowser: v })}
              />
              <ToggleRow
                label="Desktop Notifications"
                checked={settings.desktopNotifications}
                onChange={(v) => update({ desktopNotifications: v })}
              />
              <ToggleRow
                label="Background Bell Alerts"
                checked={settings.bellTriggersNotification}
                onChange={(v) => update({ bellTriggersNotification: v })}
              />
              <ToggleRow
                label="Restore Session on Launch"
                checked={settings.restoreSessionOnLaunch}
                onChange={(v) => update({ restoreSessionOnLaunch: v })}
              />
              <ToggleRow
                label="Restore Scrollback after Restart"
                checked={settings.restoreScrollback}
                onChange={(v) => update({ restoreScrollback: v })}
              />
              <ToggleRow
                label="Shell Integration (new terminals)"
                checked={settings.shellIntegration}
                onChange={(v) => update({ shellIntegration: v })}
              />
            </div>
          </section>

          {/* B3 alerts */}
          <section>
            <SectionTitle>Agent Alerts</SectionTitle>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <ToggleRow
                label="Alert when an agent waits on you"
                checked={settings.alertOnWaiting}
                onChange={(v) => update({ alertOnWaiting: v })}
              />
              <ToggleRow
                label="Alert when an agent hits an error"
                checked={settings.alertOnError}
                onChange={(v) => update({ alertOnError: v })}
              />
              <ToggleRow
                label="Flash the taskbar (window in background)"
                checked={settings.alertFlashFrame}
                onChange={(v) => update({ alertFlashFrame: v })}
              />
              <ToggleRow
                label="Announce agent state changes to screen readers"
                checked={settings.announceStates}
                onChange={(v) => update({ announceStates: v })}
              />
              <ToggleRow
                label="Always reduce motion (also follows Windows' animation effects setting)"
                checked={settings.reduceMotion}
                onChange={(v) => update({ reduceMotion: v })}
              />
              <ToggleRow
                label="Offer to open new dev servers in a browser split"
                checked={settings.offerDevServers}
                onChange={(v) => update({ offerDevServers: v })}
              />
              <ToggleRow
                label="Reload browser panes when their dev server restarts"
                checked={settings.reloadBrowserOnServerRestart}
                onChange={(v) => update({ reloadBrowserOnServerRestart: v })}
              />
              <ToggleRow
                label="Play a sound (window in background)"
                checked={settings.alertSound}
                onChange={(v) => update({ alertSound: v })}
              />
              <ToggleRow
                label={`Remind once after ${settings.escalationMinutes} min of waiting`}
                checked={settings.alertEscalation}
                onChange={(v) => update({ alertEscalation: v })}
              />
              <Field label="Remind after (minutes)">
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={settings.escalationMinutes}
                  onChange={(e) => update({ escalationMinutes: Number(e.target.value) || 5 })}
                  style={inputStyle}
                />
              </Field>
              <ToggleRow
                label="Do not disturb (no toasts, flashing or sound)"
                checked={settings.doNotDisturb}
                onChange={(v) => update({ doNotDisturb: v })}
              />
            </div>
          </section>

          {/* E14: folders */}
          <section>
            <SectionTitle>Folders</SectionTitle>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Field label="Default folder for new workspaces (empty: the active workspace's folder)">
                <span style={{ display: 'flex', gap: 6 }}>
                  <DefaultFolderInput value={settings.defaultFolder} onCommit={(v) => update({ defaultFolder: v })} />
                  <button
                    type="button"
                    className="dialog-btn"
                    onClick={() =>
                      void window.unimux
                        .pickFolder(settings.defaultFolder || undefined, 'Default folder for new workspaces')
                        .then((p) => p && update({ defaultFolder: p }))
                    }
                  >
                    Browse…
                  </button>
                </span>
              </Field>
              <Field label="Editor for files (code, cursor, a full path, or a command with {file} {line} {col})">
                <DefaultFolderInput value={settings.editorCommand} placeholder="code" name="editor-command" onCommit={(v) => update({ editorCommand: v || 'code' })} />
              </Field>
              <ToggleRow
                label={`"Open in Unimux" in File Explorer's right-click menu (this user only)`}
                checked={settings.explorerContextMenu}
                onChange={(v) => update({ explorerContextMenu: v })}
              />
            </div>
          </section>

          {/* Agents */}
          <section>
            <SectionTitle>Agents</SectionTitle>
            <AgentListEditor agents={settings.agents} />
            <div style={{ height: 10 }} />
            <AgentIntegrations />
          </section>

          {/* E8: Snippets */}
          <section>
            <SectionTitle>Snippets</SectionTitle>
            <SnippetListEditor snippets={settings.snippets} />
          </section>

          {/* E10: Automations */}
          <section>
            <SectionTitle>Automations</SectionTitle>
            <AutomationEditor automations={settings.automations} />
          </section>

          {/* Keyboard shortcuts */}
          <section>
            <SectionTitle>Keyboard Shortcuts</SectionTitle>
            <ShortcutEditor
              saved={settings.shortcuts ?? {}}
              onSave={(next) => window.unimux.updateSettings({ shortcuts: next })}
            />
          </section>

          {/* CLI & Socket Info */}
          <section>
            <SectionTitle>CLI &amp; Automation Socket</SectionTitle>
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                background: 'var(--bg-base)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  <Terminal size={13} style={{ color: 'var(--accent)' }} />
                  <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                    {snapshot.socketPath}
                  </code>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(snapshot.socketPath);
                    setCopiedSocket(true);
                    setTimeout(() => setCopiedSocket(false), 1500);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 8px',
                    borderRadius: 5,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {copiedSocket ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedSocket ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                The <code style={{ fontFamily: 'var(--font-mono)' }}>unimux</code> command is automatically available inside every terminal pane.
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

/** Saved on blur or Enter, so typing a path doesn't send a patch per key. */
const DefaultFolderInput: React.FC<{ value: string; onCommit: (v: string) => void; placeholder?: string; name?: string }> = ({
  value,
  onCommit,
  placeholder = 'D:\\code',
  name = 'default-folder',
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    onCommit(draft.trim());
    setDraft(null);
  };
  return (
    <input
      name={name}
      value={draft ?? value}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
      style={{ ...inputStyle, flex: 1 }}
    />
  );
};

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div
    style={{
      fontSize: 11,
      fontWeight: 700,
      letterSpacing: '0.06em',
      textTransform: 'uppercase',
      color: 'var(--text-muted)',
      marginBottom: 8,
    }}
  >
    {children}
  </div>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{label}</span>
    {children}
  </label>
);

const ToggleRow: React.FC<{ label: string; checked: boolean; onChange: (v: boolean) => void }> = ({
  label,
  checked,
  onChange,
}) => (
  <label
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '8px 10px',
      borderRadius: 7,
      background: 'var(--bg-surface)',
      border: '1px solid var(--border)',
      cursor: 'pointer',
      fontSize: 12,
    }}
  >
    <span>{label}</span>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
  </label>
);

const inputStyle: React.CSSProperties = {
  background: 'var(--bg-base)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  padding: '6px 9px',
  color: 'var(--text-primary)',
  fontSize: 12.5,
  outline: 'none',
};
