import type { ActivityLog } from '../../src/shared/activity';
import type { AgentStatus, MuxStateSnapshot, NotificationItem } from '../../src/shared/types';
import type { MuxStateManager } from './muxState';

/**
 * E9: feeds the host's activity log from the mux: agent state changes and exits
 * (`'agent'` events from setSurfaceAgent) and notifications for a pane. Panes that close are
 * forgotten. Returns the unsubscribe.
 */
export function wireActivity(mux: MuxStateManager, log: ActivityLog, now: () => number = Date.now): () => void {
  const onAgent = (surfaceId: string, next: AgentStatus | undefined, prev: AgentStatus | undefined) => {
    if (!next) return;
    if (next.exit) {
      if (!prev?.exit) log.exit(surfaceId, next.exit.code, now());
      return;
    }
    log.state(surfaceId, { state: next.state, message: next.message, agentName: next.agentName }, now());
  };
  const onNotification = (item: NotificationItem) => {
    if (item.surfaceId) log.notification(item.surfaceId, { title: item.title, body: item.body, level: item.level }, now());
  };
  const onChanged = (snap: MuxStateSnapshot) => log.keepOnly(new Set(Object.keys(snap.surfaces)));
  mux.on('agent', onAgent);
  mux.on('notification', onNotification);
  mux.on('changed', onChanged);
  return () => {
    mux.off('agent', onAgent);
    mux.off('notification', onNotification);
    mux.off('changed', onChanged);
  };
}
