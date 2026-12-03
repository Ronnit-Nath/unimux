import React, { useEffect, useState } from 'react';
import { CornerDownLeft, MessageSquareReply } from 'lucide-react';
import { findAgentByName } from '@shared/agents';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';

type Prompt = Awaited<ReturnType<typeof window.unimux.panePrompt>>;

/**
 * E2: answer a waiting agent without switching panes. Shows the pane's last lines (read now,
 * never stored), a button per detected choice, a text box, Enter and Esc. Nothing is typed into
 * the pane until the user picks something.
 */
export const QuickReply: React.FC = () => {
  const surfaceId = useMuxStore((s) => s.quickReplySurfaceId);
  if (!surfaceId) return null;
  return <Reply key={surfaceId} surfaceId={surfaceId} />;
};

const Reply: React.FC<{ surfaceId: string }> = ({ surfaceId }) => {
  const close = () => useMuxStore.getState().setQuickReplySurfaceId(null);
  const surface = useMuxStore((s) => s.snapshot?.surfaces[surfaceId]);
  const agents = useMuxStore((s) => s.snapshot?.settings.agents) ?? [];
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');

  useEffect(() => {
    let live = true;
    window.unimux
      .panePrompt(surfaceId)
      .then((p) => live && setPrompt(p))
      .catch((err) => live && setError(ipcErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [surfaceId]);

  if (!surface || surface.type !== 'terminal') return null;
  const agent = surface.agent;
  const name = findAgentByName(agents, agent?.agentName)?.name ?? agent?.agentName ?? 'Agent';
  const stillWaiting = agent?.state === 'waiting';

  const send = (keys: string) => {
    window.unimux.ptyWrite(surfaceId, keys);
    close();
  };

  return (
    <Modal
      title={`Reply to ${surface.customTitle ?? surface.title}`}
      icon={<MessageSquareReply size={16} style={{ color: 'var(--warning)' }} />}
      width={640}
      onClose={close}
    >
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
        <div style={{ color: 'var(--text-secondary)' }}>
          {name}
          {agent?.message ? `: ${agent.message}` : ''}
        </div>
        {!stillWaiting && (
          <div className="dialog-error" data-quick-reply-stale role="status">
            {name} isn't waiting any more: an answer now goes to whatever runs in the pane.
          </div>
        )}
        <pre className="quick-reply-lines" data-quick-reply-lines>
          {error ?? (prompt ? prompt.lines.join('\n') || '(the screen is empty)' : 'Reading the pane…')}
        </pre>
        {prompt && prompt.choices.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Answers">
            {prompt.choices.map((c, i) => (
              <button key={c.label} type="button" className={`dialog-btn ${i === 0 ? 'dialog-btn-primary' : ''}`} data-autofocus={i === 0 ? true : undefined} onClick={() => send(c.keys)}>
                {c.label}
              </button>
            ))}
          </div>
        )}
        <form
          style={{ display: 'flex', gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (text) send(`${text}\r`);
          }}
        >
          <input
            name="quick-reply-text"
            className="dialog-input"
            style={{ flex: 1 }}
            placeholder="Type an answer"
            spellCheck={false}
            data-autofocus={prompt && prompt.choices.length > 0 ? undefined : true}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="dialog-btn" disabled={!text}>
            Send
          </button>
        </form>
        <div style={{ display: 'flex', gap: 6, justifyContent: 'space-between' }}>
          <span style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="dialog-btn" title="Press Enter in the pane" onClick={() => send('\r')}>
              <CornerDownLeft size={12} /> Enter
            </button>
            <button type="button" className="dialog-btn" title="Press Esc in the pane" onClick={() => send('\x1b')}>
              Esc
            </button>
          </span>
          <button
            type="button"
            className="dialog-btn"
            onClick={() => {
              void window.unimux.selectSurface(surfaceId);
              close();
            }}
          >
            Go to pane
          </button>
        </div>
      </div>
    </Modal>
  );
};
