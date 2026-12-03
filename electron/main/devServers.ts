import type { PortEvent } from '../../src/shared/devServers';
import type { MuxStateManager } from './muxState';

/**
 * E4: what the host does with the metadata poll's port events: offer opened ports once per
 * workspace, and have the window reload browser panes on a restarted port. Each is a setting.
 */
export function handlePortEvents(
  deps: { mux: Pick<MuxStateManager, 'getSettings' | 'offerPort'>; broadcast(event: string, data: unknown): void },
  events: readonly PortEvent[],
): void {
  const settings = deps.mux.getSettings();
  for (const e of events) {
    if (e.kind === 'opened' && settings.offerDevServers) deps.mux.offerPort(e.workspaceId, e.port);
    if (e.kind === 'restarted' && settings.reloadBrowserOnServerRestart) deps.broadcast('browser.reload', { port: e.port });
  }
}
