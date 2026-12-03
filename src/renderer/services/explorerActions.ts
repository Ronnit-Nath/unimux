import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E13 (Ctrl+Shift+E, the title-bar button): show the Explorer tab (opening the sidebar if it's
 * hidden), or go back to Workspaces when it's already showing.
 */
export function toggleExplorer(): void {
  const state = useMuxStore.getState();
  if (state.snapshot?.settings.sidebarCollapsed) {
    state.setSidebarView('explorer');
    void window.unimux.updateSettings({ sidebarCollapsed: false });
    return;
  }
  state.setSidebarView(state.sidebarView === 'explorer' ? 'workspaces' : 'explorer');
}
