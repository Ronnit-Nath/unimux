import React, { useEffect, useState } from 'react';
import { GitBranchPlus } from 'lucide-react';
import type { WorktreeAgent } from '@shared/types';
import { SHELL_AGENT_ID } from '@shared/agents';
import { branchNameError, knownRepos, workspaceRepoRoot, worktreePathFor } from '@shared/worktrees';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { Modal } from './Modal';
import { AgentDot, useInstalledAgents } from './AgentListEditor';

/**
 * D1 (Ctrl+Shift+N): pick a repo, a branch and an agent. The host runs `git worktree add`
 * under `<repo>/../<repo>-worktrees/<branch>`, opens a new workspace there and starts the agent.
 * E0: the agents are Settings -> Agents; one whose command isn't on PATH is shown dimmed with
 * its install command and can't be picked.
 */
export const NewAgentDialog: React.FC = () => {
  const open = useMuxStore((s) => s.newAgentOpen);
  if (!open) return null;
  return <NewAgentForm />;
};

const NewAgentForm: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const setOpen = useMuxStore((s) => s.setNewAgentOpen);
  const repos = snapshot ? knownRepos(snapshot) : [];
  const [repoPath, setRepoPath] = useState(() => {
    if (!snapshot) return '';
    const active = snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
    return (active && workspaceRepoRoot(active, snapshot.metadata[active.id])) ?? repos[0] ?? '';
  });
  const [branch, setBranch] = useState('');
  const agents = snapshot?.settings.agents ?? [];
  const installed = useInstalledAgents(agents);
  const [chosen, setAgent] = useState<WorktreeAgent | null>(null);
  // The first installed agent until the user picks one (the PATH check answers after the first render).
  const agent: WorktreeAgent =
    chosen ?? agents.find((a) => installed[a.id] !== false)?.id ?? SHELL_AGENT_ID;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setError(null), [repoPath, branch, agent]);

  const branchError = branch ? branchNameError(branch) : null;
  const canCreate = !busy && repoPath.trim() !== '' && branch !== '' && !branchError;

  const browse = async () => {
    const picked = await window.unimux.pickFolder(repoPath || undefined);
    if (picked) setRepoPath(picked);
  };

  const create = async () => {
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    try {
      await window.unimux.createWorktreeAgent({ repoPath: repoPath.trim(), branch, agent });
      setOpen(false);
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal title="New Agent + Worktree" icon={<GitBranchPlus size={16} style={{ color: 'var(--accent)' }} />} busy={busy} onClose={() => setOpen(false)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
        style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        <label className="dialog-field">
          Repo
          <span style={{ display: 'flex', gap: 6 }}>
            <input
              name="repo"
              className="dialog-input"
              list="unimux-known-repos"
              data-autofocus={repoPath ? undefined : true}
              value={repoPath}
              placeholder="D:\code\my-repo"
              spellCheck={false}
              onChange={(e) => setRepoPath(e.target.value)}
            />
            <button type="button" className="dialog-btn" onClick={() => void browse()}>
              Browse…
            </button>
          </span>
          <datalist id="unimux-known-repos">
            {repos.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>

        <label className="dialog-field">
          Branch
          <input
            name="branch"
            className="dialog-input"
            data-autofocus={repoPath ? true : undefined}
            value={branch}
            placeholder="feature/login"
            spellCheck={false}
            aria-invalid={branchError ? 'true' : 'false'}
            onChange={(e) => setBranch(e.target.value.trim())}
          />
          {branchError ? (
            <span className="dialog-error" data-branch-error>
              {branchError}
            </span>
          ) : branch && repoPath ? (
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', wordBreak: 'break-all' }} data-worktree-path>
              Worktree: {worktreePathFor(repoPath.trim(), branch)} (an existing branch is checked out, a new one starts from
              what the repo has checked out)
            </span>
          ) : null}
        </label>

        <fieldset style={{ border: 'none', padding: 0, margin: 0 }} className="dialog-field">
          <legend style={{ padding: 0, marginBottom: 6 }}>Agent</legend>
          <span role="radiogroup" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {agents.map((a) => {
              const missing = installed[a.id] === false;
              return (
                <label
                  key={a.id}
                  className="dialog-choice"
                  data-agent-choice={a.id}
                  data-installed={installed[a.id] === undefined ? 'unknown' : String(!missing)}
                  title={missing ? `${a.command} isn't on PATH${a.installCommand ? `. Install: ${a.installCommand}` : ''}` : a.command}
                  style={missing ? { opacity: 0.5, cursor: 'not-allowed', flexWrap: 'wrap' } : undefined}
                >
                  <input
                    type="radio"
                    name="agent"
                    value={a.id}
                    checked={agent === a.id}
                    disabled={missing}
                    onChange={() => setAgent(a.id)}
                  />
                  <AgentDot color={a.color} />
                  {a.name}
                  {missing && (
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', flexBasis: '100%' }}>
                      Not installed{a.installCommand ? ': ' : ''}
                      {a.installCommand && <code style={{ fontFamily: 'var(--font-mono)' }}>{a.installCommand}</code>}
                    </span>
                  )}
                </label>
              );
            })}
            <label className="dialog-choice" data-agent-choice={SHELL_AGENT_ID}>
              <input
                type="radio"
                name="agent"
                value={SHELL_AGENT_ID}
                checked={agent === SHELL_AGENT_ID}
                onChange={() => setAgent(SHELL_AGENT_ID)}
              />
              Shell
            </label>
          </span>
        </fieldset>

        {error && (
          <div role="alert" className="dialog-error" style={{ wordBreak: 'break-word' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button type="submit" className="dialog-btn dialog-btn-primary" disabled={!canCreate}>
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
