import { useEffect, useRef } from 'react';
import { findPane } from '@shared/splitTree';
import { terminalRegistry } from '@renderer/services/terminalRegistry';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * When the last open dialog closes and has left the keyboard focus nowhere (on <body>), give it
 * back to the active pane's terminal. Without this, a jump from the fleet view or the drawer to
 * the pane that was already focused (so nothing else refocuses it) loses whatever is typed next.
 */
export function useRestoreTerminalFocus(): void {
  const anyOpen = useMuxStore(
    (s) =>
      s.commandPaletteOpen ||
      s.notificationsOpen ||
      s.settingsOpen ||
      s.shortcutsOpen ||
      s.newAgentOpen ||
      s.fleetOpen ||
      s.closeWorktreeId !== null,
  );
  const wasOpen = useRef(anyOpen);
  useEffect(() => {
    const closed = wasOpen.current && !anyOpen;
    wasOpen.current = anyOpen;
    if (!closed) return;
    // After the dialog's DOM is gone and any jump has re-rendered.
    const id = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const snap = useMuxStore.getState().snapshot;
      const ws = snap?.workspaces.find((w) => w.id === snap.activeWorkspaceId);
      const sid = ws ? findPane(ws.root, ws.zoomedPaneId ?? ws.focusedPaneId)?.activeSurfaceId : undefined;
      if (sid && snap?.surfaces[sid]?.type === 'terminal') terminalRegistry.focus(sid);
    });
    return () => cancelAnimationFrame(id);
  }, [anyOpen]);
}
