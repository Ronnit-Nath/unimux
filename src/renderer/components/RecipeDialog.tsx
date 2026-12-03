import React, { useEffect, useState } from 'react';
import { Bot, FileJson, Globe, KeyRound, TerminalSquare } from 'lucide-react';
import type { RecipeReadResult, RecipeStep } from '@shared/recipe';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { saveWorkspaceRecipe } from '@renderer/services/recipeActions';
import { Modal } from './Modal';

const STEP_ICON: Record<RecipeStep['kind'], React.ReactNode> = {
  command: <TerminalSquare size={13} />,
  agent: <Bot size={13} />,
  browser: <Globe size={13} />,
  env: <KeyRound size={13} />,
};

/**
 * E3: Open Recipe's preview (what the recipe runs, or its errors; nothing runs until Open) and
 * Save as Recipe's "replace unimux.json?" question.
 */
export const RecipeDialog: React.FC = () => {
  const dialog = useMuxStore((s) => s.recipeDialog);
  const setDialog = useMuxStore((s) => s.setRecipeDialog);
  const [preview, setPreview] = useState<RecipeReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const folder = dialog?.mode === 'open' ? dialog.folder : null;

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!folder) return;
    let alive = true;
    window.unimux
      .readRecipe(folder)
      .then((r) => alive && setPreview(r))
      .catch((err: unknown) => alive && setError(ipcErrorMessage(err)));
    return () => {
      alive = false;
    };
  }, [folder]);

  if (!dialog) return null;
  const close = () => setDialog(null);

  if (dialog.mode === 'replace') {
    return (
      <Modal title="Save as Recipe" icon={<FileJson size={16} style={{ color: 'var(--accent)' }} />} onClose={close}>
        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
          <div>{dialog.message}. Replace it with this workspace's layout?</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="dialog-btn" onClick={close}>
              Cancel
            </button>
            <button type="button" className="dialog-btn dialog-btn-danger" onClick={() => void saveWorkspaceRecipe(dialog.workspaceId, true)}>
              Replace
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.unimux.openRecipe(dialog.folder);
      close();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const canOpen = !!preview?.exists && preview.errors.length === 0 && !busy;

  return (
    <Modal title={preview?.name ? `Open Recipe: ${preview.name}` : 'Open Recipe'} icon={<FileJson size={16} style={{ color: 'var(--accent)' }} />} width={620} busy={busy} onClose={close}>
      <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5, overflow: 'auto' }}>
        {!preview && !error && <div style={{ color: 'var(--text-secondary)' }}>Reading {dialog.folder}…</div>}
        {preview && !preview.exists && <div>No unimux.json in {dialog.folder}.</div>}
        {preview && preview.errors.length > 0 && (
          <div role="alert">
            <div style={{ color: 'var(--danger)', fontWeight: 600, marginBottom: 6 }}>{preview.path} has errors:</div>
            <ul className="recipe-errors">
              {preview.errors.map((e, i) => (
                <li key={i}>
                  <code>{e.path}</code> {e.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {preview && preview.exists && preview.errors.length === 0 && (
          <>
            <div style={{ color: 'var(--warning)' }}>
              Only open recipes you trust: these commands run in new terminals in {dialog.folder}.
            </div>
            {preview.steps.length === 0 ? (
              <div style={{ color: 'var(--text-secondary)' }}>It opens panes but runs nothing.</div>
            ) : (
              <ul className="recipe-steps" aria-label="What the recipe runs">
                {preview.steps.map((s, i) => (
                  <li key={i}>
                    <span className="recipe-step-icon" aria-hidden="true">
                      {STEP_ICON[s.kind]}
                    </span>
                    <span className="recipe-step-tab">{s.tab}</span>
                    <code className="recipe-step-text" title={s.text}>
                      {s.text}
                    </code>
                    {s.cwd && s.cwd !== '.' && <span className="recipe-step-meta">in {s.cwd}</span>}
                    {s.env && <span className="recipe-step-meta">env {s.env.join(', ')}</span>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {error && (
          <div role="alert" style={{ color: 'var(--danger)', whiteSpace: 'pre-wrap' }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="button" className="dialog-btn dialog-btn-primary" disabled={!canOpen} onClick={() => void open()}>
            Open
          </button>
        </div>
      </div>
    </Modal>
  );
};
