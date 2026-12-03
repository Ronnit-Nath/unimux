import React, { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { snippetIdFor, type SnippetDef } from '@shared/snippets';

/** E8: Settings -> Snippets. Edits go straight to settings (like the agent list). */
export const SnippetListEditor: React.FC<{ snippets: SnippetDef[] }> = ({ snippets }) => {
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const save = (next: SnippetDef[]) => void window.unimux.updateSettings({ snippets: next });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        Run from the command palette ("Snippet: …") in the focused pane, or in every pane chosen for broadcast input.
        {' {branch}, {cwd}, {folder} and {workspace} '}are filled in for each pane.
      </div>
      {snippets.map((s) =>
        editing === s.id ? (
          <SnippetForm key={s.id} initial={s} onCancel={() => setEditing(null)} onSave={(def) => (save(snippets.map((x) => (x.id === s.id ? { ...def, id: s.id } : x))), setEditing(null))} />
        ) : (
          <div key={s.id} className="snippet-row">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{s.name}</div>
              <code className="snippet-text">{s.text}</code>
            </div>
            <button type="button" className="icon-btn" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => setEditing(s.id)}>
              <Pencil size={13} />
            </button>
            <button type="button" className="icon-btn" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => save(snippets.filter((x) => x.id !== s.id))}>
              <Trash2 size={13} />
            </button>
          </div>
        ),
      )}
      {editing === 'new' ? (
        <SnippetForm
          onCancel={() => setEditing(null)}
          onSave={(def) => {
            save([...snippets, { ...def, id: snippetIdFor(def.name, snippets.map((s) => s.id)) }]);
            setEditing(null);
          }}
        />
      ) : (
        <div>
          <button type="button" className="dialog-btn" disabled={editing !== null || snippets.length >= 50} onClick={() => setEditing('new')}>
            <Plus size={12} /> Add snippet
          </button>
        </div>
      )}
    </div>
  );
};

const SnippetForm: React.FC<{ initial?: SnippetDef; onSave: (def: Omit<SnippetDef, 'id'>) => void; onCancel: () => void }> = ({ initial, onSave, onCancel }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [text, setText] = useState(initial?.text ?? '');
  const ok = name.trim() !== '' && text.trim() !== '';
  return (
    <div className="snippet-row editing">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
        <input className="dialog-input" name="snippet-name" aria-label="Snippet name" placeholder="Name (e.g. Run tests)" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea
          className="dialog-input"
          name="snippet-text"
          aria-label="Snippet text"
          placeholder="Command or prompt, e.g. npm test, or Review {branch}"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          style={{ fontFamily: 'var(--font-mono)', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="dialog-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="dialog-btn dialog-btn-primary" disabled={!ok} onClick={() => onSave({ name: name.trim(), text })}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
