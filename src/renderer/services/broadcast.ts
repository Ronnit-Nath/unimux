import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E7: broadcast input. The user chooses terminal panes (surfaces), then what they type in any
 * chosen pane goes to every chosen pane. Panes that weren't chosen never get it: not a tab added
 * to a chosen pane later, not the focused pane when it wasn't chosen. Esc (the `stop-broadcast`
 * shortcut, bound only while broadcast is on) or the banner's Stop ends it.
 */

/** Choose panes, starting with the focused one. */
export function startBroadcastChoice(focusedSurfaceId?: string): void {
  const snap = useMuxStore.getState().snapshot;
  const first = focusedSurfaceId && snap?.surfaces[focusedSurfaceId]?.type === 'terminal' ? [focusedSurfaceId] : [];
  useMuxStore.setState({ broadcast: { phase: 'choosing', surfaceIds: first } });
}

export function toggleBroadcastSurface(surfaceId: string): void {
  const bc = useMuxStore.getState().broadcast;
  if (!bc || bc.phase !== 'choosing') return;
  const surfaceIds = bc.surfaceIds.includes(surfaceId) ? bc.surfaceIds.filter((id) => id !== surfaceId) : [...bc.surfaceIds, surfaceId];
  useMuxStore.setState({ broadcast: { ...bc, surfaceIds } });
}

/** Typing now goes to every chosen pane. Needs at least two. */
export function startBroadcast(): boolean {
  const bc = useMuxStore.getState().broadcast;
  if (!bc || bc.surfaceIds.length < 2) return false;
  useMuxStore.setState({ broadcast: { phase: 'on', surfaceIds: bc.surfaceIds } });
  window.unimux.setBroadcastActive(true);
  return true;
}

export function stopBroadcast(): void {
  const wasOn = useMuxStore.getState().broadcast?.phase === 'on';
  useMuxStore.setState({ broadcast: null });
  if (wasOn) window.unimux.setBroadcastActive(false);
}

/** Where a terminal's input goes: every chosen pane while broadcast is on and it's one of them, else itself. */
export function broadcastTargets(surfaceId: string): string[] {
  const bc = useMuxStore.getState().broadcast;
  return bc?.phase === 'on' && bc.surfaceIds.includes(surfaceId) ? bc.surfaceIds : [surfaceId];
}

/** A terminal's keystrokes and pastes (xterm's onData). */
export function routeTerminalInput(surfaceId: string, data: string): void {
  for (const target of broadcastTargets(surfaceId)) window.unimux.ptyWrite(target, data);
}
