import type { MenuItemConstructorOptions } from 'electron';

/**
 * The application menu. Electron's default menu has accelerators that fire for any key the app
 * doesn't intercept itself: Ctrl+W closes the window, Ctrl+R reloads it, Ctrl+Shift+I opens
 * DevTools. Once a user unbinds e.g. Ctrl+W in Settings, pressing it outside a terminal would close
 * the whole window. So Windows and Linux get no menu at all (text fields keep native copy/paste).
 * macOS keeps only the app and Edit menus, because copy/paste in text fields need the Edit menu.
 */
export function appMenuTemplate(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null;
  return [{ role: 'appMenu' }, { role: 'editMenu' }];
}
