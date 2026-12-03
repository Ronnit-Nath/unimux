import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { agentIdFor, defaultAgents, sanitizeAgentDef, type AgentDef } from '@shared/agents';

/**
 * E0: Settings -> Agents. One list for detection (B1), New Agent (D1), Resume (B4) and the
 * fleet view (D2). Each row says whether its command is on PATH; missing ones show how to
 * install them.
 */
export const AgentListEditor: React.FC<{ agents: AgentDef[] }> = ({ agents }) => {
  const installed = useInstalledAgents(agents);
  /** The agent being edited: its id, or 'new' for "Add custom agent". */
  const [editing, setEditing] = useState<string | null>(null);

  const save = (next: AgentDef[]) => {
    void window.unimux.updateSettings({ agents: next });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {agents.map((agent) =>
        editing === agent.id ? (
          <AgentForm
            key={agent.id}
            initial={agent}
            onCancel={() => setEditing(null)}
            onSave={(def) => {
              save(agents.map((a) => (a.id === agent.id ? def : a)));
              setEditing(null);
            }}
          />
        ) : (
          <AgentRow
            key={agent.id}
            agent={agent}
            installed={installed[agent.id]}
            onEdit={() => setEditing(agent.id)}
            onRemove={() => save(agents.filter((a) => a.id !== agent.id))}
          />
        ),
      )}
      {editing === 'new' && (
        <AgentForm
          initial={null}
          onCancel={() => setEditing(null)}
          onSave={(def) => {
            save([...agents, { ...def, id: agentIdFor(def.name, agents.map((a) => a.id)) }]);
            setEditing(null);
          }}
        />
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="dialog-btn" disabled={editing !== null || agents.length >= 32} onClick={() => setEditing('new')}>
          <Plus size={12} /> Add custom agent
        </button>
        <button type="button" className="dialog-btn" onClick={() => save(defaultAgents())}>
          Reset to defaults
        </button>
      </div>
    </div>
  );
};

/** Agent id -> command on PATH; refreshed when the list changes (undefined until known). */
export function useInstalledAgents(agents: AgentDef[]): Record<string, boolean | undefined> {
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const key = agents.map((a) => `${a.id}=${a.command}`).join('\n');
  useEffect(() => {
    let live = true;
    window.unimux
      .checkAgentsInstalled()
      .then((r) => live && setInstalled(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  return installed;
}

export const AgentDot: React.FC<{ color?: string }> = ({ color }) => (
  <span
    aria-hidden="true"
    style={{ width: 8, height: 8, borderRadius: 999, flexShrink: 0, background: color ?? 'var(--text-muted)', display: 'inline-block' }}
  />
);

const AgentRow: React.FC<{
  agent: AgentDef;
  installed: boolean | undefined;
  onEdit: () => void;
  onRemove: () => void;
}> = ({ agent, installed, onEdit, onRemove }) => (
  <div
    data-agent-row={agent.id}
    data-installed={installed === undefined ? 'unknown' : String(installed)}
    style={{
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '7px 10px',
      borderRadius: 7,
      background: 'var(--bg-surface)',
      border: '1px solid var(--border)',
      fontSize: 12,
    }}
  >
    <AgentDot color={agent.color} />
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
      <span style={{ fontWeight: 600 }}>
        {agent.name}{' '}
        <code style={{ fontWeight: 400, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>{agent.command}</code>
      </span>
      <span style={{ color: 'var(--text-muted)', fontSize: 11.5, overflowWrap: 'anywhere' }}>
        {installed === false ? (
          <>
            Not installed{agent.installCommand ? ': ' : ''}
            {agent.installCommand && <code style={{ fontFamily: 'var(--font-mono)' }}>{agent.installCommand}</code>}
          </>
        ) : (
          <>
            Detects {agent.processNames.length > 0 ? agent.processNames.join(', ') : agent.command}
            {agent.resumeCommand ? ` · resume: ${agent.resumeCommand}` : ''}
          </>
        )}
      </span>
    </div>
    <button type="button" className="icon-btn" aria-label={`Edit ${agent.name}`} title="Edit" onClick={onEdit}>
      <Pencil size={13} />
    </button>
    <button type="button" className="icon-btn" aria-label={`Remove ${agent.name}`} title="Remove" onClick={onRemove}>
      <Trash2 size={13} />
    </button>
  </div>
);

const AgentForm: React.FC<{
  initial: AgentDef | null;
  onSave: (def: AgentDef) => void;
  onCancel: () => void;
}> = ({ initial, onSave, onCancel }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [command, setCommand] = useState(initial?.command ?? '');
  const [processNames, setProcessNames] = useState(initial?.processNames.join(', ') ?? '');
  const [resume, setResume] = useState(initial?.resumeCommand ?? '');
  const [install, setInstall] = useState(initial?.installCommand ?? '');
  const [color, setColor] = useState(initial?.color ?? '');

  const candidate = {
    id: initial?.id ?? 'new-agent',
    name: name.trim() || command.trim(),
    command,
    processNames: processNames.split(',').map((n) => n.trim()).filter(Boolean),
    ...(resume.trim() ? { resumeCommand: resume } : {}),
    ...(install.trim() ? { installCommand: install } : {}),
    ...(color ? { color } : {}),
  };
  const def = sanitizeAgentDef(candidate);

  return (
    <form
      data-agent-form={initial?.id ?? 'new'}
      onSubmit={(e) => {
        e.preventDefault();
        if (def) onSave(def);
      }}
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: 8,
        padding: 10,
        borderRadius: 8,
        border: '1px solid var(--border-strong)',
        background: 'var(--bg-base)',
        fontSize: 12,
      }}
    >
      <label className="dialog-field">
        Name
        <input name="agent-name" className="dialog-input" value={name} placeholder="Qwen Code" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="dialog-field">
        Command
        <input name="agent-command" className="dialog-input" value={command} placeholder="qwen" spellCheck={false} onChange={(e) => setCommand(e.target.value)} />
      </label>
      <label className="dialog-field">
        Process names to detect (comma-separated)
        <input
          name="agent-process-names"
          className="dialog-input"
          value={processNames}
          placeholder="qwen"
          spellCheck={false}
          onChange={(e) => setProcessNames(e.target.value)}
        />
      </label>
      <label className="dialog-field">
        Resume command (optional)
        <input name="agent-resume" className="dialog-input" value={resume} placeholder="qwen --continue" spellCheck={false} onChange={(e) => setResume(e.target.value)} />
      </label>
      <label className="dialog-field">
        Install command (optional)
        <input name="agent-install" className="dialog-input" value={install} placeholder="npm install -g …" spellCheck={false} onChange={(e) => setInstall(e.target.value)} />
      </label>
      <label className="dialog-field">
        Colour
        <input name="agent-color" type="color" value={color || '#888888'} onChange={(e) => setColor(e.target.value)} style={{ height: 30, width: 60 }} />
      </label>
      <div style={{ gridColumn: '1 / -1', color: 'var(--text-muted)', fontSize: 11.5 }}>
        npm-installed agents run as node.exe: they're found by the command PowerShell sends when it starts them, so the
        command's program name is always detected too.
      </div>
      <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="dialog-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="dialog-btn dialog-btn-primary" disabled={!def}>
          Save
        </button>
      </div>
    </form>
  );
};
