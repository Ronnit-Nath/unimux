import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  File,
  FileCode2,
  FileCog,
  FileImage,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { AgentDef } from '@shared/agents';
import {
  absPath,
  explorerRoot,
  fileIconKind,
  fileNameError,
  parentRel,
  type FileEntry,
  type FileIconKind,
  type GitFileStatus,
} from '@shared/fileTree';
import { sameFolder } from '@shared/folders';
import { folderName } from '@shared/worktrees';
import { useMuxStore } from '@renderer/store/useMuxStore';
import { ipcErrorMessage } from '@renderer/services/ipcError';
import { TREE_PATH_TYPE } from '@renderer/services/fileDrop';
import { useInstalledAgents } from './AgentListEditor';
import { Modal } from './Modal';

/**
 * E13: the Explorer tab of the sidebar. Shows the active workspace's folder (its worktree, or
 * the folder it was created in: not the shell's cwd) as a lazily loaded tree with git colours;
 * gitignored entries are dimmed. Live updates come from the host's folder watcher.
 */
export const ExplorerPanel: React.FC = () => {
  const snapshot = useMuxStore((s) => s.snapshot);
  const ws = snapshot?.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
  // Each attach to a host (e.g. after "Restart background host") loads the tree again: an old
  // host's "can't do this yet" error, or listings from a host that's gone, mustn't stay.
  const [hostEpoch, setHostEpoch] = useState(0);
  useEffect(() => window.unimux.onHostStatus?.(() => setHostEpoch((n) => n + 1)), []);
  if (!snapshot || !ws) return null;
  const root = explorerRoot(ws);
  return <Tree key={`${hostEpoch}:${root}`} root={root} agents={snapshot.settings.agents} />;
};

/** Expanded folders per root, kept while the user switches workspaces. */
const expandedByRoot = new Map<string, Set<string>>();

/** Forgets which folders were expanded (tests). */
export function forgetExplorerState(): void {
  expandedByRoot.clear();
}

interface Listing {
  entries: FileEntry[];
  truncated?: boolean;
  error?: string;
}

type Editing = { mode: 'create'; kind: 'file' | 'dir'; dir: string } | { mode: 'rename'; entry: FileEntry };

const GIT_LETTER: Record<GitFileStatus, string> = {
  conflict: '!',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  added: 'A',
  untracked: 'U',
};

const ICON: Record<FileIconKind, React.FC<{ size?: number }>> = {
  code: FileCode2,
  json: FileJson,
  text: FileText,
  image: FileImage,
  config: FileCog,
  file: File,
};

function report(err: unknown): void {
  useMuxStore.getState().showNotice(ipcErrorMessage(err));
}

const Tree: React.FC<{ root: string; agents: AgentDef[] }> = ({ root, agents }) => {
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(expandedByRoot.get(root) ?? []));
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: FileEntry | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileEntry | null>(null);
  const installed = useInstalledAgents(agents);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useEffect(() => {
    expandedByRoot.set(root, expanded);
  }, [root, expanded]);

  const load = useCallback(
    async (rel: string) => {
      try {
        const res = await window.unimux.listFolder(root, rel);
        setListings((prev) => ({ ...prev, [rel]: { entries: res.entries, truncated: res.truncated } }));
      } catch (err) {
        setListings((prev) => ({ ...prev, [rel]: { entries: [], error: ipcErrorMessage(err) } }));
      }
    },
    [root],
  );

  const reloadAll = useCallback(() => {
    void load('');
    for (const dir of expandedRef.current) void load(dir);
  }, [load]);

  useEffect(() => {
    reloadAll();
    void window.unimux.watchFolders([root]);
    const off = window.unimux.onFolderChanged((changed) => {
      if (sameFolder(changed, root)) reloadAll();
    });
    return () => {
      off();
      void window.unimux.watchFolders([]);
    };
  }, [root, reloadAll]);

  const abs = (rel: string) => absPath(root, rel);
  const dirOf = (entry: FileEntry | null) => (!entry ? '' : entry.kind === 'dir' ? entry.rel : parentRel(entry.rel));
  const selectedEntry = (): FileEntry | null => rows.find((r) => r.entry.rel === selected)?.entry ?? null;

  const setOpen = (rel: string, open: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(rel);
      else next.delete(rel);
      return next;
    });
    if (open) void load(rel);
  };

  const openFile = (entry: FileEntry) => {
    window.unimux.openInEditor(abs(entry.rel)).catch(report);
  };

  const activate = (entry: FileEntry) => {
    setSelected(entry.rel);
    if (entry.kind === 'dir') setOpen(entry.rel, !expanded.has(entry.rel));
    else openFile(entry);
  };

  const startCreate = (kind: 'file' | 'dir', dir: string) => {
    if (dir) setOpen(dir, true);
    setEditing({ mode: 'create', kind, dir });
  };

  const commitEdit = async (name: string) => {
    const edit = editing;
    setEditing(null);
    if (!edit || fileNameError(name)) return;
    try {
      if (edit.mode === 'create') {
        const rel = await window.unimux.createEntry(root, edit.dir, name, edit.kind);
        setSelected(rel);
        void load(edit.dir);
        if (edit.kind === 'file') window.unimux.openInEditor(abs(rel)).catch(report);
      } else if (name !== edit.entry.name) {
        const rel = await window.unimux.renameEntry(root, edit.entry.rel, name);
        setSelected(rel);
        void load(parentRel(edit.entry.rel));
      }
    } catch (err) {
      report(err);
    }
  };

  const trash = async (entry: FileEntry) => {
    setConfirmDelete(null);
    try {
      await window.unimux.trashItem(abs(entry.rel));
      void load(parentRel(entry.rel));
    } catch (err) {
      report(err);
    }
  };

  // Rows in display order: each expanded folder's children under it, a new-name field first.
  const rows: Array<{ entry: FileEntry; depth: number }> = [];
  const items: React.ReactNode[] = [];
  const createRow = (dir: string, depth: number) =>
    editing?.mode === 'create' && editing.dir === dir ? (
      <NameInput
        key={`new:${dir}`}
        name="tree-new-name"
        initial=""
        depth={depth}
        icon={editing.kind === 'dir' ? <Folder size={14} /> : <File size={14} />}
        onCommit={(n) => void commitEdit(n)}
        onCancel={() => setEditing(null)}
      />
    ) : null;
  const walk = (dir: string, depth: number) => {
    const listing = listings[dir];
    const create = createRow(dir, depth);
    if (create) items.push(create);
    if (listing?.error) {
      items.push(
        <div key={`err:${dir}`} className="tree-note" style={{ paddingLeft: 8 + depth * 12 }}>
          {listing.error}
        </div>,
      );
    }
    for (const entry of listing?.entries ?? []) {
      rows.push({ entry, depth });
      const isOpen = entry.kind === 'dir' && expanded.has(entry.rel);
      if (editing?.mode === 'rename' && editing.entry.rel === entry.rel) {
        items.push(
          <NameInput
            key={`rename:${entry.rel}`}
            name="tree-rename"
            initial={entry.name}
            depth={depth}
            icon={<EntryIcon entry={entry} open={isOpen} />}
            onCommit={(n) => void commitEdit(n)}
            onCancel={() => setEditing(null)}
          />,
        );
      } else {
        items.push(
          <TreeRow
            key={entry.rel}
            entry={entry}
            depth={depth}
            open={isOpen}
            selected={selected === entry.rel}
            absPath={abs(entry.rel)}
            onClick={() => {
              treeRef.current?.focus();
              activate(entry);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSelected(entry.rel);
              setMenu({ x: e.clientX, y: e.clientY, entry });
            }}
          />,
        );
      }
      if (isOpen) walk(entry.rel, depth + 1);
    }
    if (listing?.truncated) {
      items.push(
        <div key={`more:${dir}`} className="tree-note" style={{ paddingLeft: 8 + (depth + 1) * 12 }}>
          Only the first 5000 entries are shown
        </div>,
      );
    }
  };
  walk('', 0);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing || (e.target as HTMLElement).tagName === 'INPUT') return;
    const i = rows.findIndex((r) => r.entry.rel === selected);
    const cur = i >= 0 ? rows[i].entry : null;
    const select = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (r) {
        setSelected(r.entry.rel);
        const el = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[data-tree-row]') ?? []).find((x) => x.dataset.treeRow === r.entry.rel);
        el?.scrollIntoView?.({ block: 'nearest' });
      }
    };
    if (e.key === 'ArrowDown') select(i + 1);
    else if (e.key === 'ArrowUp') select(i < 0 ? 0 : i - 1);
    else if (e.key === 'ArrowRight' && cur?.kind === 'dir') {
      if (!expanded.has(cur.rel)) setOpen(cur.rel, true);
      else select(i + 1);
    } else if (e.key === 'ArrowLeft' && cur) {
      if (cur.kind === 'dir' && expanded.has(cur.rel)) setOpen(cur.rel, false);
      else if (parentRel(cur.rel)) setSelected(parentRel(cur.rel));
    } else if (e.key === 'Enter' && cur) activate(cur);
    else if (e.key === 'F2' && cur) setEditing({ mode: 'rename', entry: cur });
    else if (e.key === 'Delete' && cur) setConfirmDelete(cur);
    else return;
    e.preventDefault();
  };

  const menuEntry = menu?.entry ?? null;
  const menuDir = dirOf(menuEntry);
  const startHere = agents.filter((a) => installed[a.id] === true);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="explorer-header">
        <span className="explorer-title" title={root}>
          {folderName(root)}
        </span>
        <span style={{ display: 'flex', gap: 1 }}>
          <button type="button" className="icon-btn" aria-label="New File" title="New File" onClick={() => startCreate('file', dirOf(selectedEntry()))}>
            <FilePlus size={13} />
          </button>
          <button type="button" className="icon-btn" aria-label="New Folder" title="New Folder" onClick={() => startCreate('dir', dirOf(selectedEntry()))}>
            <FolderPlus size={13} />
          </button>
          <button type="button" className="icon-btn" aria-label="Refresh" title="Refresh" onClick={reloadAll}>
            <RefreshCw size={13} />
          </button>
          <button type="button" className="icon-btn" aria-label="Collapse All" title="Collapse All" onClick={() => setExpanded(new Set())}>
            <ChevronsDownUp size={13} />
          </button>
        </span>
      </div>
      <div
        ref={treeRef}
        role="tree"
        aria-label={`Files in ${folderName(root)}`}
        tabIndex={0}
        className="explorer-tree"
        onKeyDown={onKeyDown}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
      >
        {items}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {(close) => (
            <>
              <MenuItem label="Open in Editor" onClick={() => close(() => window.unimux.openInEditor(abs(menuEntry?.rel ?? '')).catch(report))} />
              <MenuItem label="Reveal in File Explorer" onClick={() => close(() => window.unimux.revealPath(abs(menuEntry?.rel ?? '')))} />
              <MenuItem label="Copy Path" onClick={() => close(() => void navigator.clipboard.writeText(abs(menuEntry?.rel ?? '')))} />
              <MenuItem label="Copy Relative Path" onClick={() => close(() => void navigator.clipboard.writeText(menuEntry?.rel || '.'))} />
              <div className="title-menu-sep" />
              <MenuItem label="New File…" onClick={() => close(() => startCreate('file', menuDir))} />
              <MenuItem label="New Folder…" onClick={() => close(() => startCreate('dir', menuDir))} />
              {menuEntry && (
                <>
                  <MenuItem label="Rename…" onClick={() => close(() => setEditing({ mode: 'rename', entry: menuEntry }))} />
                  <MenuItem label="Delete" icon={<Trash2 size={12} />} onClick={() => close(() => setConfirmDelete(menuEntry))} />
                </>
              )}
              <div className="title-menu-sep" />
              <MenuItem
                label="Open Terminal Here"
                onClick={() => close(() => void window.unimux.createSurfaceInPane({ surfaceType: 'terminal', cwd: abs(menuDir) }))}
              />
              {startHere.map((a) => (
                <MenuItem
                  key={a.id}
                  label={`Start ${a.name} Here`}
                  onClick={() => close(() => window.unimux.startAgentHere(abs(menuDir), a.id).catch(report))}
                />
              ))}
            </>
          )}
        </ContextMenu>
      )}

      {confirmDelete && (
        <Modal title={`Delete ${confirmDelete.name}?`} icon={<Trash2 size={16} style={{ color: 'var(--danger)' }} />} onClose={() => setConfirmDelete(null)}>
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
            <div style={{ overflowWrap: 'anywhere' }}>
              Move {confirmDelete.kind === 'dir' ? 'the folder' : ''} <b>{confirmDelete.rel}</b> to the Recycle Bin? You can restore it from there.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="dialog-btn" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <button type="button" className="dialog-btn dialog-btn-danger" data-autofocus onClick={() => void trash(confirmDelete)}>
                Move to Recycle Bin
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

const EntryIcon: React.FC<{ entry: FileEntry; open: boolean }> = ({ entry, open }) => {
  if (entry.kind === 'dir') return open ? <FolderOpen size={14} /> : <Folder size={14} />;
  const Icon = ICON[fileIconKind(entry.name)];
  return <Icon size={14} />;
};

const TreeRow: React.FC<{
  entry: FileEntry;
  depth: number;
  open: boolean;
  selected: boolean;
  absPath: string;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}> = ({ entry, depth, open, selected, absPath: path, onClick, onContextMenu }) => (
  <div
    role="treeitem"
    aria-selected={selected}
    aria-expanded={entry.kind === 'dir' ? open : undefined}
    aria-level={depth + 1}
    className="tree-row"
    data-tree-row={entry.rel}
    data-git={entry.git}
    data-ignored={entry.ignored ? 'true' : undefined}
    title={path}
    draggable
    onDragStart={(e) => {
      e.dataTransfer.setData(TREE_PATH_TYPE, path);
      e.dataTransfer.setData('text/plain', path);
      e.dataTransfer.effectAllowed = 'copy';
    }}
    onClick={onClick}
    onContextMenu={onContextMenu}
    style={{ paddingLeft: 6 + depth * 12 }}
  >
    <span className="tree-chevron">{entry.kind === 'dir' ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}</span>
    <span className="tree-icon">
      <EntryIcon entry={entry} open={open} />
    </span>
    <span className="tree-name">{entry.name}</span>
    {entry.git && <span className="tree-git">{GIT_LETTER[entry.git]}</span>}
  </div>
);

const NameInput: React.FC<{
  name: string;
  initial: string;
  depth: number;
  icon: React.ReactNode;
  onCommit: (name: string) => void;
  onCancel: () => void;
}> = ({ name, initial, depth, icon, onCommit, onCancel }) => {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement | null>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // Select the name without its extension, like VS Code.
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const error = value ? fileNameError(value) : null;
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit && value && !error) onCommit(value);
    else onCancel();
  };
  return (
    <div className="tree-row tree-editing" style={{ paddingLeft: 6 + depth * 12 }}>
      <span className="tree-chevron" />
      <span className="tree-icon">{icon}</span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <input
          ref={ref}
          name={name}
          className="tree-input"
          value={value}
          spellCheck={false}
          aria-invalid={error ? 'true' : 'false'}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') finish(true);
            else if (e.key === 'Escape') finish(false);
          }}
          onBlur={() => finish(true)}
        />
        {error && (
          <span className="tree-error" data-tree-error>
            {error}
          </span>
        )}
      </span>
    </div>
  );
};

const ContextMenu: React.FC<{
  x: number;
  y: number;
  onClose: () => void;
  children: (close: (then: () => unknown) => void) => React.ReactNode;
}> = ({ x, y, onClose, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [onClose]);
  const close = (then: () => unknown) => {
    onClose();
    void then();
  };
  // Kept inside the window.
  const left = Math.max(4, Math.min(x, window.innerWidth - 230));
  const top = Math.max(4, Math.min(y, window.innerHeight - 380));
  return (
    <div
      ref={ref}
      role="menu"
      className="title-menu"
      style={{ position: 'fixed', left, top, width: 220 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const list = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
          const i = list.indexOf(document.activeElement as HTMLElement);
          list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
        }
      }}
    >
      {children(close)}
    </div>
  );
};

const MenuItem: React.FC<{ label: string; icon?: React.ReactNode; onClick: () => void }> = ({ label, icon, onClick }) => (
  <button type="button" role="menuitem" className="title-menu-item" onClick={onClick}>
    {icon}
    <span style={{ flex: 1 }}>{label}</span>
  </button>
);
