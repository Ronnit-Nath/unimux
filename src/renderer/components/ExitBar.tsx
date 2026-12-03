import React, { useState } from 'react';
import { RotateCcw, Play, X } from 'lucide-react';
import { exitBarModel, startCommandFor } from '@shared/exitBar';
import { useMuxStore } from '@renderer/store/useMuxStore';
import type { TerminalSurface } from '@shared/types';
import { requestCloseSurface } from '@renderer/services/closeActions';

/**
 * B4: shown under a terminal whose process (or agent) has exited. The pane and its output stay;
 * Restart starts it again, Resume runs the agent's resume command, Close closes the tab.
 * C2: also shown when an agent was running here before Unimux restarted: Resume, Start (the
 * agent by name) or Dismiss. Nothing runs until the user picks one.
 */
export const ExitBar: React.FC<{ surface: TerminalSurface }> = ({ surface }) => {
  const [error, setError] = useState<string | null>(null);
  const agents = useMuxStore((s) => s.snapshot?.settings.agents);
  const model = exitBarModel(surface, agents);
  if (!model) return null;

  const run = (mode: 'restart' | 'resume' | 'dismiss') => {
    setError(null);
    window.unimux.restartSurface(surface.id, mode).catch((err: unknown) => {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));
    });
  };

  const failed = model.code !== undefined && model.code !== 0;
  return (
    <div
      data-exit-bar={model.kind}
      role="status"
      style={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        borderTop: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        fontSize: 12,
      }}
    >
      <span className="tabular" style={{ color: failed ? 'var(--danger)' : 'var(--text-secondary)', flex: 1, minWidth: 0 }}>
        {model.label}
        {error && <span style={{ color: 'var(--danger)', marginLeft: 8 }}>{error}</span>}
      </span>
      {model.canRestart && (
        <button
          type="button"
          data-action="restart"
          className="icon-btn"
          title={
            model.kind === 'process'
              ? 'Start a new shell in this pane'
              : model.kind === 'restored'
                ? `Run ${startCommandFor(surface.restoredAgent?.agentName, agents)}`
                : `Run ${startCommandFor(surface.agent?.agentName, agents) ?? 'the agent'} again`
          }
          onClick={() => run('restart')}
          style={barButton}
        >
          <RotateCcw size={12} /> {model.kind === 'restored' ? 'Start' : 'Restart'}
        </button>
      )}
      {model.resumeCommand && (
        <button
          type="button"
          data-action="resume"
          className="icon-btn"
          title={`Run: ${model.resumeCommand}`}
          onClick={() => run('resume')}
          style={barButton}
        >
          <Play size={12} /> Resume
        </button>
      )}
      {model.kind === 'restored' ? (
        <button
          type="button"
          data-action="dismiss"
          className="icon-btn"
          title="Don't resume it"
          onClick={() => run('dismiss')}
          style={barButton}
        >
          <X size={12} /> Dismiss
        </button>
      ) : (
        <button
          type="button"
          data-action="close"
          className="icon-btn"
          title="Close this tab"
          onClick={() => requestCloseSurface(surface.id)}
          style={barButton}
        >
          <X size={12} /> Close
        </button>
      )}
    </div>
  );
};

const barButton: React.CSSProperties = {
  gap: 4,
  padding: '3px 8px',
  fontSize: 12,
  border: '1px solid var(--border)',
  fontFamily: 'inherit',
};
