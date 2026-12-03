import React, { useCallback, useEffect, useState } from 'react';

type Agent = 'claude' | 'codex' | 'gemini' | 'copilot';
const AGENTS: Agent[] = ['claude', 'codex', 'gemini', 'copilot'];
type Action = 'install' | 'uninstall';
type Status = Record<Agent, { connected: boolean; path: string; blocked?: string }>;

const NAMES: Record<Agent, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', copilot: 'Copilot CLI' };
const WHAT: Record<Agent, string> = {
  claude: 'Adds Notification, Stop and UserPromptSubmit hooks, so a Claude Code pane shows waiting, idle and running.',
  codex: 'Sets Codex\'s notify program, so a Codex pane shows idle when a turn ends.',
  gemini: 'Adds BeforeAgent, AfterAgent and Notification hooks to ~/.gemini/settings.json (Gemini CLI with hooks enabled).',
  copilot: 'Adds ~/.copilot/hooks/unimux.json (prompt submitted, agent stop, notification); Disconnect deletes it.',
};

/**
 * B2: connect Claude Code / Codex (E0: also Gemini CLI and Copilot CLI; other agents rely on
 * OSC/BEL, process and prompt detection). Shows the exact change (a diff) before writing, backs the
 * file up, and Disconnect removes exactly what was added.
 */
export const AgentIntegrations: React.FC = () => {
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState<{ agent: Agent; action: Action; path: string; diff: string; error?: string } | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void window.unimux.agentHookStatus().then(setStatus);
  }, []);
  useEffect(refresh, [refresh]);

  const start = async (agent: Agent, action: Action) => {
    setResult(null);
    const preview = await window.unimux.agentHookPreview(agent, action);
    setPending({ agent, action, ...preview });
  };

  const apply = async () => {
    if (!pending) return;
    const res = await window.unimux.agentHookApply(pending.agent, pending.action);
    setPending(null);
    if (!res.ok) setResult(res.error ?? 'Failed');
    else
      setResult(
        `${pending.action === 'install' ? 'Connected' : 'Disconnected'} ${NAMES[pending.agent]}: ${res.path}` +
          (res.backupPath ? ` (backup: ${res.backupPath})` : ''),
      );
    refresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {AGENTS.map((agent) => {
        const s = status?.[agent];
        return (
          <div
            key={agent}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '8px 10px',
              borderRadius: 7,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border)',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontWeight: 600 }}>
                {NAMES[agent]}{' '}
                <span style={{ fontWeight: 400, color: s?.connected ? 'var(--success)' : 'var(--text-muted)' }}>
                  {s?.connected ? 'connected' : 'not connected'}
                </span>
              </span>
              <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{s?.blocked ?? WHAT[agent]}</span>
            </div>
            <button
              type="button"
              disabled={!s || (!s.connected && Boolean(s.blocked))}
              title={s && !s.connected && s.blocked ? s.blocked : undefined}
              onClick={() => void start(agent, s?.connected ? 'uninstall' : 'install')}
              style={!s || (!s.connected && s.blocked) ? disabledButtonStyle : buttonStyle}
            >
              {s?.connected ? 'Disconnect' : `Connect ${NAMES[agent]}`}
            </button>
          </div>
        );
      })}

      {pending && (
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-base)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {pending.error
              ? pending.error
              : `${pending.action === 'install' ? 'This change will be made to' : 'This will be removed from'} ${pending.path} (the file is backed up first):`}
          </div>
          {!pending.error && (
            <pre
              data-testid="hook-diff"
              style={{
                margin: 0,
                maxHeight: 220,
                overflow: 'auto',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                lineHeight: 1.5,
                userSelect: 'text',
              }}
            >
              {pending.diff.split('\n').map((line, i) => (
                <div
                  key={i}
                  style={{
                    color: line.startsWith('+') ? 'var(--success)' : line.startsWith('-') ? 'var(--danger)' : 'var(--text-muted)',
                    whiteSpace: 'pre',
                  }}
                >
                  {line}
                </div>
              ))}
            </pre>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" style={buttonStyle} onClick={() => setPending(null)}>
              Cancel
            </button>
            {!pending.error && (
              <button type="button" style={{ ...buttonStyle, borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => void apply()}>
                {pending.action === 'install' ? 'Apply' : 'Remove'}
              </button>
            )}
          </div>
        </div>
      )}

      {result && <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>{result}</div>}
    </div>
  );
};

const buttonStyle: React.CSSProperties = {
  border: '1px solid var(--border)',
  background: 'var(--bg-elevated)',
  color: 'var(--text-primary)',
  borderRadius: 6,
  padding: '4px 10px',
  fontSize: 11.5,
  cursor: 'pointer',
  flexShrink: 0,
  fontFamily: 'inherit',
};

/** A Connect that can't run (e.g. Codex has its own notify): it must look it, not just ignore clicks. */
const disabledButtonStyle: React.CSSProperties = { ...buttonStyle, opacity: 0.45, cursor: 'not-allowed' };
