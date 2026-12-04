import { collectPanes } from './splitTree';
import type { AgentStatus, MuxStateSnapshot } from './types';

/**
 * E12: what a screen reader is told when an agent pane changes state: waiting and error are
 * urgent (assertive live region), finishing isn't. Named "<workspace>[, <pane name>]".
 */
export interface Announcement {
  text: string;
  urgent: boolean;
}

function where(snap: MuxStateSnapshot, surfaceId: string): string {
  const ws = snap.workspaces.find((w) => collectPanes(w.root).some((p) => p.surfaceIds.includes(surfaceId)));
  const pane = ws ? collectPanes(ws.root).find((p) => p.surfaceIds.includes(surfaceId)) : undefined;
  return [ws ? (ws.customTitle ?? ws.title) : 'A pane', pane?.customTitle].filter(Boolean).join(', ');
}

export function announcementsFor(prev: MuxStateSnapshot | null, next: MuxStateSnapshot): Announcement[] {
  if (!prev) return [];
  const out: Announcement[] = [];
  for (const [id, s] of Object.entries(next.surfaces)) {
    if (s.type !== 'terminal' || !s.agent) continue;
    const before = prev.surfaces[id];
    const was: AgentStatus | undefined = before?.type === 'terminal' ? before.agent : undefined;
    const now = s.agent;
    const name = where(next, id);
    if (now.exit) {
      if (!was?.exit) out.push({ text: `${name}: ${now.agentName ?? 'the agent'} exited`, urgent: false });
      continue;
    }
    if (was && !was.exit && was.state === now.state) continue;
    if (now.state === 'waiting') out.push({ text: `${name} is waiting${now.message ? `: ${now.message}` : ''}`, urgent: true });
    else if (now.state === 'error') out.push({ text: `${name}: error${now.message ? `: ${now.message}` : ''}`, urgent: true });
    else if (now.state === 'idle' && (was?.state === 'running' || was?.state === 'waiting')) out.push({ text: `${name}: ${now.agentName ?? 'the agent'} finished`, urgent: false });
  }
  return out;
}
