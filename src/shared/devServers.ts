import type { WorkspaceMetadata } from './types';

/**
 * E4: dev server awareness. The host's metadata poll lists each workspace's listening ports
 * and the process holding each; PortWatcher turns two polls into events:
 * - opened: a port that wasn't there (the window offers once to open it in a browser split),
 * - restarted: the same port held by a new process, or back within RESTART_WINDOW_MS of
 *   closing (browser panes on it reload, if Settings say so),
 * - closed.
 */
export interface PortEvent {
  workspaceId: string;
  port: number;
  kind: 'opened' | 'restarted' | 'closed';
}

/** A port that comes back this soon after closing is the same server restarting. */
export const RESTART_WINDOW_MS = 2 * 60_000;

export class PortWatcher {
  /** workspace -> port -> pid holding it (undefined when unknown). */
  private last = new Map<string, Map<number, number | undefined>>();
  /** `${workspace}:${port}` -> when it closed. */
  private closedAt = new Map<string, number>();

  update(metadata: Record<string, WorkspaceMetadata>, now: number): PortEvent[] {
    const events: PortEvent[] = [];
    for (const [workspaceId, meta] of Object.entries(metadata)) {
      const prev = this.last.get(workspaceId) ?? new Map<number, number | undefined>();
      const next = new Map<number, number | undefined>();
      for (const port of meta.ports ?? []) next.set(port, meta.portPids?.[port]);
      for (const [port, pid] of next) {
        const key = `${workspaceId}:${port}`;
        if (prev.has(port)) {
          const before = prev.get(port);
          if (before !== undefined && pid !== undefined && before !== pid) events.push({ workspaceId, port, kind: 'restarted' });
          continue;
        }
        const closed = this.closedAt.get(key);
        this.closedAt.delete(key);
        events.push({ workspaceId, port, kind: closed !== undefined && now - closed <= RESTART_WINDOW_MS ? 'restarted' : 'opened' });
      }
      for (const port of prev.keys()) {
        if (next.has(port)) continue;
        this.closedAt.set(`${workspaceId}:${port}`, now);
        events.push({ workspaceId, port, kind: 'closed' });
      }
      this.last.set(workspaceId, next);
    }
    // Workspaces that closed: forget them (a new one with the same id would start fresh).
    for (const id of [...this.last.keys()]) if (!(id in metadata)) this.last.delete(id);
    for (const [key, at] of this.closedAt) if (now - at > RESTART_WINDOW_MS) this.closedAt.delete(key);
    return events;
  }
}

/** The address a dev server on `port` is opened at. */
export const devServerUrl = (port: number) => `http://localhost:${port}`;

/** Whether a browser pane's address is this machine on `port` (localhost, 127.0.0.1, [::1]). */
export function isLocalUrlOnPort(url: string, port: number): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host)) return false;
    return Number(u.port || (u.protocol === 'https:' ? 443 : 80)) === port;
  } catch {
    return false;
  }
}
