import { create } from 'zustand';
import { getThemeById } from '@shared/themes';
import type { MuxStateSnapshot, ThemePalette } from '@shared/types';

export interface UiOverlayState {
  commandPaletteOpen: boolean;
  notificationsOpen: boolean;
  settingsOpen: boolean;
  shortcutsOpen: boolean;
  findTerminalSurfaceId: string | null;
}

interface MuxStore extends UiOverlayState {
  snapshot: MuxStateSnapshot | null;
  theme: ThemePalette;
  setSnapshot: (snapshot: MuxStateSnapshot) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setFindTerminalSurfaceId: (surfaceId: string | null) => void;
  closeAllOverlays: () => void;
}

export const useMuxStore = create<MuxStore>((set) => ({
  snapshot: null,
  theme: getThemeById('ghostty-dark'),
  commandPaletteOpen: false,
  notificationsOpen: false,
  settingsOpen: false,
  shortcutsOpen: false,
  findTerminalSurfaceId: null,

  setSnapshot: (snapshot) => {
    const theme = getThemeById(snapshot.settings.themeId);
    set({ snapshot, theme });
  },
  setCommandPaletteOpen: (open) =>
    set({
      commandPaletteOpen: open,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
    }),
  setNotificationsOpen: (open) =>
    set({
      notificationsOpen: open,
      commandPaletteOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
    }),
  setSettingsOpen: (open) =>
    set({
      settingsOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      shortcutsOpen: false,
    }),
  setShortcutsOpen: (open) =>
    set({
      shortcutsOpen: open,
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
    }),
  setFindTerminalSurfaceId: (surfaceId) => set({ findTerminalSurfaceId: surfaceId }),
  closeAllOverlays: () =>
    set({
      commandPaletteOpen: false,
      notificationsOpen: false,
      settingsOpen: false,
      shortcutsOpen: false,
      findTerminalSurfaceId: null,
    }),
}));
