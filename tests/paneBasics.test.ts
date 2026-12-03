import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-panes-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import { collectPanes, createPaneNode, findPane, insertPaneBeside, resizePaneInTree } from '../src/shared/splitTree';
import { buildShortcutMap, findConflicts, matchAppShortcut } from '../src/shared/shortcuts';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { terminalSurfaceEntries } from '../electron/main/surfaceLifecycle';
import type { LayoutNode, SplitNode } from '../src/shared/types';

afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

// a | (b / c)
const tree = (): LayoutNode => ({
  kind: 'split', id: 'h', direction: 'horizontal', ratio: 0.5,
  first: createPaneNode(['sa'], 'sa', 'a'),
  second: { kind: 'split', id: 'v', direction: 'vertical', ratio: 0.5, first: createPaneNode(['sb'], 'sb', 'b'), second: createPaneNode(['sc'], 'sc', 'c') },
});
const ratioOf = (root: LayoutNode | null, id: string): number | undefined => {
  const walk = (n: LayoutNode): number | undefined => (n.kind === 'pane' ? undefined : n.id === id ? n.ratio : walk(n.first) ?? walk(n.second));
  return root ? walk(root) : undefined;
};

describe('E11: resizing a pane from the keyboard (Alt+Shift+Arrows)', () => {
  it('moves the divider beside the pane in that direction', () => {
    expect(ratioOf(resizePaneInTree(tree(), 'a', 'right'), 'h')).toBeCloseTo(0.55);
    expect(ratioOf(resizePaneInTree(tree(), 'a', 'left'), 'h')).toBeCloseTo(0.45);
    expect(ratioOf(resizePaneInTree(tree(), 'b', 'left'), 'h')).toBeCloseTo(0.45);
    expect(ratioOf(resizePaneInTree(tree(), 'b', 'down'), 'v')).toBeCloseTo(0.55);
    expect(ratioOf(resizePaneInTree(tree(), 'c', 'up'), 'v')).toBeCloseTo(0.45);
  });

  it('stops at the edges and does nothing without a divider that way', () => {
    let t: LayoutNode | null = tree();
    for (let i = 0; i < 20; i++) t = resizePaneInTree(t!, 'a', 'right') ?? t;
    expect(ratioOf(t, 'h')).toBeCloseTo(0.88);
    expect(resizePaneInTree(createPaneNode(['s'], 's', 'only'), 'only', 'up')).toBeNull();
  });
});

describe('E11: the new keys', () => {
  const map = buildShortcutMap({});
  const key = (k: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean }, code?: string) =>
    matchAppShortcut(map, { key: k, code, ctrl: !!mods.ctrl, alt: !!mods.alt, shift: !!mods.shift })?.action;
  it('Ctrl+Shift+W closes the pane, Alt+Shift+Arrows resize it, Alt+1-9 jump to a pane', () => {
    expect(key('W', { ctrl: true, shift: true })).toBe('close-pane');
    expect(key('ArrowRight', { alt: true, shift: true })).toBe('resize-pane-right');
    expect(key('ArrowUp', { alt: true, shift: true })).toBe('resize-pane-up');
    expect(key('1', { alt: true }, 'Digit1')).toBe('focus-pane-1');
    expect(key('9', { alt: true }, 'Digit9')).toBe('focus-pane-9');
    // The old keys are unchanged.
    expect(key('w', { ctrl: true })).toBe('close-surface');
    expect(key('ArrowRight', { alt: true })).toBe('focus-right');
    expect(findConflicts({})).toEqual([]);
  });
});

describe('E11: pane basics in the host', () => {
  const mux = () => new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');

  it('renames a pane (saved with the layout) and clears the name with an empty one', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    m.renamePane(ws.id, ws.focusedPaneId, '  API server ');
    expect(findPane(m.getActiveWorkspace().root, ws.focusedPaneId)!.customTitle).toBe('API server');
    m.renamePane(ws.id, ws.focusedPaneId, '');
    expect(findPane(m.getActiveWorkspace().root, ws.focusedPaneId)!.customTitle).toBeUndefined();
  });

  it('a pinned pane cannot be closed, nor its last tab, until it is unpinned', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    const split = m.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' })!;
    m.setPanePinned(ws.id, split.newPaneId, true);
    expect(() => m.closePane(ws.id, split.newPaneId)).toThrow(/pinned/);
    expect(m.closeSurface(split.surface.id)).toMatchObject({ closed: false, pinned: true });
    const extra = m.createSurfaceInPane({ workspaceId: ws.id, paneId: split.newPaneId })!;
    expect(m.closeSurface(extra.surface.id).closed).toBe(true);
    m.setPanePinned(ws.id, split.newPaneId, false);
    expect(m.closePane(ws.id, split.newPaneId)).toEqual([split.surface.id]);
  });

  it('duplicates a pane: a new shell in the same folder and shell, or the same page', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    m.updateSurface(sid, { cwd: 'D:\\code\\api' } as never);
    const dup = m.duplicatePane(ws.id, ws.focusedPaneId)!;
    const s = m.getSurface(dup.surfaceId)!;
    expect(s).toMatchObject({ type: 'terminal', cwd: 'D:\\code\\api' });
    expect(dup.surfaceId).not.toBe(sid);
    const web = m.splitWorkspacePane({ workspaceId: ws.id, orientation: 'down', surfaceType: 'browser', url: 'http://localhost:3000/' })!;
    const dupWeb = m.duplicatePane(ws.id, web.newPaneId)!;
    expect(m.getSurface(dupWeb.surfaceId)).toMatchObject({ type: 'browser', url: 'http://localhost:3000/' });
  });

  it('moves a pane to another workspace with its tabs and running programs', () => {
    const m = mux();
    const a = m.getActiveWorkspace();
    const split = m.splitWorkspacePane({ workspaceId: a.id, orientation: 'right' })!;
    const b = m.createWorkspace({ title: 'b', activate: false });
    m.movePane(a.id, split.newPaneId, b.workspace.id);
    const after = m.getSnapshot();
    const wa = after.workspaces.find((w) => w.id === a.id)!;
    const wb = after.workspaces.find((w) => w.id === b.workspace.id)!;
    expect(collectPanes(wa.root).map((p) => p.id)).not.toContain(split.newPaneId);
    expect(collectPanes(wb.root).map((p) => p.id)).toContain(split.newPaneId);
    expect(wb.focusedPaneId).toBe(split.newPaneId);
    expect(after.activeWorkspaceId).toBe(b.workspace.id);
    // Same surface: its PTY isn't restarted, only told where it lives now.
    expect(after.surfaces[split.surface.id]).toBeTruthy();
    expect(terminalSurfaceEntries(after).find((e) => e.surfaceId === split.surface.id)).toMatchObject({ workspaceId: b.workspace.id, paneId: split.newPaneId });
    expect(() => m.movePane(a.id, wa.focusedPaneId, b.workspace.id)).toThrow(/only pane/);
    expect(() => m.movePane(b.workspace.id, split.newPaneId, b.workspace.id)).toThrow(/already/);
  });

  it('jumps to pane N in layout order', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    const s1 = m.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' })!;
    m.focusPaneByIndex(0);
    expect(m.getActiveWorkspace().focusedPaneId).toBe(ws.focusedPaneId);
    m.focusPaneByIndex(1);
    expect(m.getActiveWorkspace().focusedPaneId).toBe(s1.newPaneId);
    expect(m.focusPaneByIndex(5)).toBe(false);
  });

  it('resizes the focused pane from the keyboard', () => {
    const m = mux();
    const ws = m.getActiveWorkspace();
    m.splitWorkspacePane({ workspaceId: ws.id, orientation: 'right' });
    m.resizePane('left');
    expect((m.getActiveWorkspace().root as SplitNode).ratio).toBeCloseTo(0.45);
  });

  it('inserts an existing pane beside another', () => {
    const p = createPaneNode(['x'], 'x', 'moved');
    const root = insertPaneBeside(tree(), 'c', 'right', p)!;
    expect(collectPanes(root).map((n) => n.id)).toEqual(['a', 'b', 'c', 'moved']);
  });
});
