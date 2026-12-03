import React, { useEffect, useRef, useState } from 'react';
import { FileJson, FileOutput, FolderOpen, FolderPlus, FolderX, Pin, PinOff, X } from 'lucide-react';
import { folderName } from '@shared/worktrees';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { useShortcutHint } from '@renderer/hooks/useShortcutHint';
import { addFolderPicker, openFolderPath, openFolderPicker } from '@renderer/services/folderActions';
import { requestCloseFolder } from '@renderer/services/closeActions';
import { openRecipePicker, saveWorkspaceRecipe } from '@renderer/services/recipeActions';

/**
 * E14: the title bar's File menu: Open Folder…, Open Recent (pin / remove), Add Folder to
 * Workspace…, Close Folder. Deliberately not a native application menu: its accelerators would
 * fire for keys the app doesn't intercept (see CLAUDE.md).
 */
export const FileMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  const recent = useMuxStore((s) => s.snapshot?.recentFolders) ?? [];
  const activeId = useMuxStore((s) => s.snapshot?.activeWorkspaceId);
  const { hint } = useShortcutHint();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const run = (fn: () => unknown) => {
    setOpen(false);
    void fn();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    next?.focus();
  };

  return (
    <div style={{ position: 'relative' }}>
      <button
        ref={buttonRef}
        type="button"
        className={`title-menu-btn ${open ? 'active' : ''}`}
        aria-label="File"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        File
      </button>
      {open && (
        <div ref={menuRef} role="menu" aria-label="File" className="title-menu" onKeyDown={onKeyDown}>
          <MenuItem icon={<FolderOpen size={13} />} label="Open Folder…" hint={hint('open-folder')} onClick={() => run(openFolderPicker)} />
          <div className="title-menu-label">Open Recent</div>
          {recent.length === 0 && <div className="title-menu-empty">No recent folders</div>}
          {recent.map((f) => (
            <div key={f.path} className="title-menu-recent" data-recent-folder={f.path}>
              <button type="button" role="menuitem" className="title-menu-item" title={f.path} onClick={() => run(() => openFolderPath(f.path))}>
                {f.pinned ? <Pin size={12} style={{ color: 'var(--accent)' }} /> : <span style={{ width: 12 }} />}
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, alignItems: 'flex-start' }}>
                  <span>{folderName(f.path)}</span>
                  <span className="title-menu-path">{f.path}</span>
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={f.pinned ? 'Unpin' : 'Pin'}
                title={f.pinned ? 'Unpin' : 'Pin to the top'}
                onClick={() => void window.unimux.pinRecentFolder(f.path, !f.pinned)}
              >
                {f.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove from list"
                title="Remove from list"
                onClick={() => void window.unimux.removeRecentFolder(f.path)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <div className="title-menu-sep" />
          <MenuItem icon={<FileJson size={13} />} label="Open Recipe…" onClick={() => run(openRecipePicker)} />
          <MenuItem icon={<FileOutput size={13} />} label="Save Workspace as Recipe" onClick={() => run(() => saveWorkspaceRecipe())} />
          <div className="title-menu-sep" />
          <MenuItem icon={<FolderPlus size={13} />} label="Add Folder to Workspace…" onClick={() => run(addFolderPicker)} />
          <MenuItem
            icon={<FolderX size={13} />}
            label="Close Folder"
            onClick={() => run(() => activeId && requestCloseFolder(activeId))}
          />
        </div>
      )}
    </div>
  );
};

const MenuItem: React.FC<{ icon: React.ReactNode; label: string; hint?: string; onClick: () => void }> = ({ icon, label, hint, onClick }) => (
  <button type="button" role="menuitem" className="title-menu-item" onClick={onClick}>
    {icon}
    <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
    {hint && <span className="kbd-badge">{hint}</span>}
  </button>
);
