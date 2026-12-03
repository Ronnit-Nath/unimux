import { create } from 'zustand';
import { getThemeById } from '@shared/themes';
import { normalizeSnapshot } from '@shared/snapshotCompat';
import type { MuxStateSnapshot, ThemePalette } from '@shared/types';

export interface UiOverlayState {
  commandPaletteOpen: boolean;
  notificationsOpen: boolean;
  settingsOpen: boolean;
  shortcutsOpen: boolean;
  /** D1: the New Agent + Worktree dialog (Ctrl+Shift+N). */
  newAgentOpen: boolean;
  /** D2: the fleet view (Ctrl+Shift+A). */
  fleetOpen: boolean;
  /** E5: search all panes (Ctrl+Shift+G). */
  searchAllOpen: boolean;
  /** D1: the worktree workspace whose close asks keep or remove. */
  closeWorktreeId: string | null;
  /** E14: the workspace whose Close Folder asks first (agents or commands run there). */
  closeFolderId: string | null;
  /** E2: the waiting pane the quick reply box answers. */
  quickReplySurfaceId: string | null;
  /** E1: the workspace whose changes the review panel shows. */
  reviewWorkspaceId: string | null;
  /** E13: what the sidebar shows. */
  sidebarView: 'workspaces' | 'explorer';
  findTerminalSurfaceId: string | null;
  /** The restart-the-host question: after an update ('updated') or from the palette ('manual'). */
  hostRestartPrompt: 'updated' | 'manual' | null;
  /** E3: the recipe preview (Open Recipe) or the replace question (Save as Recipe). */
  recipeDialog: RecipeDialogState | null;
  /** E7: broadcast input: the panes (terminal surfaces) chosen, and whether typing goes to all of them. */
  broadcast: { phase: 'choosing' | 'on'; surfaceIds: string[] } | null;
  /** E9: the pane whose activity timeline is open. */
  activitySurfaceId: string | null;
}

export type RecipeDialogState = { mode: 'open'; folder: string } | { mode: 'replace'; workspaceId: string; message: string };

interface MuxStore extends UiOverlayState {
  snapshot: MuxStateSnapshot | null;
  theme: ThemePalette;
  setSnapshot: (snapshot: MuxStateSnapshot) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setNewAgentOpen: (open: boolean) => void;
  setFleetOpen: (open: boolean) => void;
  setSearchAllOpen: (open: boolean) => void;
  setCloseWorktreeId: (workspaceId: string | null) => void;
  setCloseFolderId: (workspaceId: string | null) => void;
  setSidebarView: (view: 'workspaces' | 'explorer') => void;
  setReviewWorkspaceId: (workspaceId: string | null) => void;
  setQuickReplySurfaceId: (surfaceId: string | null) => void;
  /** A short message at the bottom of the window (e.g. why a folder couldn't be opened). */
  notice: { id: number; text: string } | null;
  showNotice: (text: string | null) => void;
  setFindTerminalSurfaceId: (surfaceId: string | null) => void;
  closeAllOverlays: () => void;
  setHostRestartPrompt: (prompt: 'updated' | 'manual' | null) => void;
  setRecipeDialog: (dialog: RecipeDialogState | null) => void;
  setActivitySurfaceId: (surfaceId: string | null) => void;
}

export const useMuxStore = create<MuxStore>((set, get) => ({
  snapshot: null,
  theme: getThemeById('ghostty-dark'),
  commandPaletteOpen: false,
  notificationsOpen: false,
  settingsOpen: false,
  shortcutsOpen: false,
  newAgentOpen: false,
  fleetOpen: false,
  searchAllOpen: false,
  closeWorktreeId: null,
  closeFolderId: null,
  sidebarView: 'workspaces',
  reviewWorkspaceId: null,
  quickReplySurfaceId: null,
  notice: null,
  findTerminalSurfaceId: null,
  hostRestartPrompt: null,
  recipeDialog: null,
  broadcast: null,
  activitySurfaceId: null,

  setSnapshot: (incoming) => {
    // Main sends a brand-new snapshot on every change (including the 4.5 s metadata poll).
    // Reuse the previous shortcuts object when its content is the same, so hint consumers and
    // the terminal's shortcut map only rebuild when the bindings really change.
    // A host started before an update may lack fields the views read (blank-window bug).
    let snapshot = normalizeSnapshot(incoming);
    const prev = get().snapshot?.settings.shortcuts;
    if (prev && prev !== snapshot.settings.shortcuts &&
        JSON.stringify(prev) === JSON.stringify(snapshot.settings.shortcuts)) {
      snapshot = { ...snapshot, settings: { ...snapshot.settings, shortcuts: prev } };
    }
    const theme = getThemeById(snapshot.settings.themeId);
    // E7: a chosen pane that closed drops out of broadcast input; fewer than two left stops it.
    const bc = get().broadcast;
    if (bc) {
      const left = bc.surfaceIds.filter((id) => snapshot.surfaces[id]?.type === 'terminal');
      if (left.length !== bc.surfaceIds.length) {
        if (bc.phase === 'on' && left.length < 2) {
          set({ snapshot, theme, broadcast: null });
          window.unimux?.setBroadcastActive?.(false);
          return;
        }
        set({ snapshot, theme, broadcast: { ...bc, surfaceIds: left } });
        return;
      }
    }
    set({ snapshot, theme });
  },
  setCommandPaletteOpen: (open) =>
    set({
      commandPaletteOpen: open,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
    }),
  setNotificationsOpen: (open) =>
    set({
      notificationsOpen: open,
      commandPaletteOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
    }),
  setSettingsOpen: (open) =>
    set({
      settingsOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
    }),
  setShortcutsOpen: (open) =>
    set({
      shortcutsOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
    }),
  setNewAgentOpen: (open) =>
    set({
      newAgentOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
    }),
  setFleetOpen: (open) =>
    set({
      fleetOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      searchAllOpen: false,
    }),
  setSearchAllOpen: (open) =>
    set({
      searchAllOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
    }),
  setCloseWorktreeId: (workspaceId) => set({ closeWorktreeId: workspaceId }),
  setCloseFolderId: (workspaceId) => set({ closeFolderId: workspaceId }),
  setSidebarView: (view) => set({ sidebarView: view }),
  setReviewWorkspaceId: (workspaceId) => set({ reviewWorkspaceId: workspaceId, fleetOpen: false, commandPaletteOpen: false }),
  setQuickReplySurfaceId: (surfaceId) => set({ quickReplySurfaceId: surfaceId, notificationsOpen: false, commandPaletteOpen: false }),
  showNotice: (text) => set((s) => ({ notice: text ? { id: (s.notice?.id ?? 0) + 1, text } : null })),
  setFindTerminalSurfaceId: (surfaceId) => set({ findTerminalSurfaceId: surfaceId }),
  setHostRestartPrompt: (prompt) => set({ hostRestartPrompt: prompt }),
  setRecipeDialog: (dialog) => set({ recipeDialog: dialog }),
  setActivitySurfaceId: (surfaceId) => set({ activitySurfaceId: surfaceId }),
  closeAllOverlays: () =>
    set({
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      newAgentOpen: false,
      fleetOpen: false,
      searchAllOpen: false,
      closeWorktreeId: null,
      closeFolderId: null,
      reviewWorkspaceId: null,
      quickReplySurfaceId: null,
      findTerminalSurfaceId: null,
      recipeDialog: null,
      activitySurfaceId: null,
    }),
}));
