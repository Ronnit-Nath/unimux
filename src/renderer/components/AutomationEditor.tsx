import React, { useState } from 'react';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import { AUTOMATION_EVENTS, AUTOMATION_EVENT_LABELS, type AutomationDef, type AutomationEventName } from '@shared/automations';
import { ipcErrorMessage } from '@renderer/services/ipcError';

type TestResult = { text: string; ok: boolean };

/**
 * E10: Settings -> Automations. Commands run (by the system shell) when an agent waits,
 * finishes or fails, or a dev server opens a port; each hook is off until switched on.
 */
export const AutomationEditor: React.FC<{ automations: AutomationDef[] }> = ({ automations }) => {
  const [adding, setAdding] = useState(false);
  const [results, setResults] = useState<Record<string, TestResult | 'running'>>({});
  const save = (next: AutomationDef[]) => void window.unimux.updateSettings({ automations: next });

  const test = async (a: AutomationDef) => {
    setResults((r) => ({ ...r, [a.id]: 'running' }));
    try {
      const res = await window.unimux.testAutomation({ event: a.event, command: a.command });
      const how = res.timedOut ? 'stopped after 15 s' : res.error ? `couldn't run: ${res.error}` : `exit ${res.code}`;
      const out = res.output.trim();
      setResults((r) => ({ ...r, [a.id]: { ok: res.code === 0, text: out ? `${how}: ${out}` : how } }));
    } catch (err) {
      setResults((r) => ({ ...r, [a.id]: { ok: false, text: ipcErrorMessage(err) } }));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        Run a command when something happens, e.g. a webhook that sends a phone notification. The event comes as
        environment variables: UNIMUX_EVENT, UNIMUX_WORKSPACE, UNIMUX_PANE_TITLE, UNIMUX_AGENT, UNIMUX_STATE,
        UNIMUX_MESSAGE (and UNIMUX_PORT, UNIMUX_URL for ports). Commands run in cmd.exe; output goes to host.log.
      </div>
      {automations.length === 0 && !adding && <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No automations: nothing runs.</div>}
      {automations.map((a) => {
        const result = results[a.id];
        return (
          <div key={a.id} className="snippet-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, fontSize: 12.5 }}>
                <input type="checkbox" checked={a.enabled} onChange={() => save(automations.map((x) => (x.id === a.id ? { ...x, enabled: !x.enabled } : x)))} />
                <span style={{ fontWeight: 600 }}>{AUTOMATION_EVENT_LABELS[a.event]}</span>
              </label>
              <button type="button" className="dialog-btn" disabled={result === 'running'} onClick={() => void test(a)}>
                <FlaskConical size={12} /> Test
              </button>
              <button type="button" className="icon-btn" aria-label={`Remove ${a.command}`} title="Remove" onClick={() => save(automations.filter((x) => x.id !== a.id))}>
                <Trash2 size={13} />
              </button>
            </div>
            <code className="snippet-text">{a.command}</code>
            {result && (
              <div role="status" style={{ fontSize: 11.5, color: result === 'running' ? 'var(--text-muted)' : result.ok ? 'var(--success)' : 'var(--danger)', whiteSpace: 'pre-wrap' }}>
                {result === 'running' ? 'Running…' : result.text}
              </div>
            )}
          </div>
        );
      })}
      {adding ? (
        <AutomationForm
          onCancel={() => setAdding(false)}
          onSave={(event, command) => {
            const taken = automations.map((a) => a.id);
            let n = automations.length + 1;
            while (taken.includes(`${event}-${n}`)) n++;
            save([...automations, { id: `${event}-${n}`, event, command, enabled: false }]);
            setAdding(false);
          }}
        />
      ) : (
        <div>
          <button type="button" className="dialog-btn" disabled={automations.length >= 20} onClick={() => setAdding(true)}>
            <Plus size={12} /> Add automation
          </button>
        </div>
      )}
    </div>
  );
};

const AutomationForm: React.FC<{ onSave: (event: AutomationEventName, command: string) => void; onCancel: () => void }> = ({ onSave, onCancel }) => {
  const [event, setEvent] = useState<AutomationEventName>('waiting');
  const [command, setCommand] = useState('');
  return (
    <div className="snippet-row editing" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
      <select className="dialog-input" name="automation-event" aria-label="When" value={event} onChange={(e) => setEvent(e.target.value as AutomationEventName)}>
        {AUTOMATION_EVENTS.map((ev) => (
          <option key={ev} value={ev}>
            {AUTOMATION_EVENT_LABELS[ev]}
          </option>
        ))}
      </select>
      <input
        className="dialog-input"
        name="automation-command"
        aria-label="Command"
        placeholder='e.g. curl -d "%UNIMUX_WORKSPACE%: %UNIMUX_MESSAGE%" ntfy.sh/my-topic'
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        style={{ fontFamily: 'var(--font-mono)' }}
      />
      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>It starts switched off: switch it on once Test works.</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" className="dialog-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="dialog-btn dialog-btn-primary" disabled={!command.trim()} onClick={() => onSave(event, command.trim())}>
          Save
        </button>
      </div>
    </div>
  );
};
