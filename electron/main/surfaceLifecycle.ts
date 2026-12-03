import { collectPanes } from '../../src/shared/splitTree';
import type { MuxStateSnapshot } from '../../src/shared/types';
import type { MuxStateManager } from './muxState';
import type { PtyManager, TerminalSpawnEntry } from './ptyManager';

/** Every terminal surface in the layout, with where it lives. */
export function terminalSurfaceEntries(snapshot: MuxStateSnapshot): TerminalSpawnEntry[] {
  const out: TerminalSpawnEntry[] = [];
  for (const ws of snapshot.workspaces) {
    for (const pane of collectPanes(ws.root)) {
      for (const surfaceId of pane.surfaceIds) {
        const surface = snapshot.surfaces[surfaceId];
        if (surface?.type !== 'terminal') continue;
        out.push({
          surfaceId,
          workspaceId: ws.id,
          paneId: pane.id,
          cwd: surface.cwd,
          shellProfileId: surface.shellProfileId,
          ...(surface.env ? { env: surface.env } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Main owns PTY lifetimes (A4): a terminal surface gets its shell as soon as it exists,
 * whether or not a renderer shows it, and loses it when it's removed. Subscribe this
 * before anything that forwards state to the renderer, so a surface's PTY exists by the
 * time the renderer hears about it.
 */
export function wireSurfacesToPtys(mux: MuxStateManager, pty: PtyManager): () => void {
  const sync = (snapshot: MuxStateSnapshot) => pty.reconcile(terminalSurfaceEntries(snapshot));
  sync(mux.getSnapshot());
  mux.on('changed', sync);
  return () => {
    mux.off('changed', sync);
  };
}
