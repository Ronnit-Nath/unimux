import type { NotificationItem, PaneState } from './types';

/**
 * E9: per agent pane, what happened and when: state changes (with their one-line message),
 * notifications and the agent's exit. Kept by the host in memory (the host outlives the
 * window); shown in the activity panel and exported as text. Never screen content.
 */
export type ActivityEntry =
  | { kind: 'state'; at: number; state: PaneState; message?: string; agentName?: string }
  | { kind: 'notification'; at: number; title: string; body?: string; level: NotificationItem['level'] }
  | { kind: 'exit'; at: number; code?: number };

export const MAX_ACTIVITY = 300;

export class ActivityLog {
  private bySurface = new Map<string, ActivityEntry[]>();

  constructor(private readonly max = MAX_ACTIVITY) {}

  private push(surfaceId: string, entry: ActivityEntry): void {
    const list = this.bySurface.get(surfaceId) ?? [];
    list.push(entry);
    if (list.length > this.max) list.splice(0, list.length - this.max);
    this.bySurface.set(surfaceId, list);
  }

  /** A state change; the same state and message again is not a change. */
  state(surfaceId: string, s: { state: PaneState; message?: string; agentName?: string }, at: number): void {
    const last = [...(this.bySurface.get(surfaceId) ?? [])].reverse().find((e) => e.kind === 'state');
    if (last && last.kind === 'state' && last.state === s.state && last.message === s.message) return;
    this.push(surfaceId, { kind: 'state', at, state: s.state, ...(s.message ? { message: s.message } : {}), ...(s.agentName ? { agentName: s.agentName } : {}) });
  }

  notification(surfaceId: string, n: { title: string; body?: string; level: NotificationItem['level'] }, at: number): void {
    this.push(surfaceId, { kind: 'notification', at, title: n.title, ...(n.body ? { body: n.body } : {}), level: n.level });
  }

  exit(surfaceId: string, code: number | undefined, at: number): void {
    this.push(surfaceId, { kind: 'exit', at, ...(code !== undefined ? { code } : {}) });
  }

  get(surfaceId: string): ActivityEntry[] {
    return [...(this.bySurface.get(surfaceId) ?? [])];
  }

  forget(surfaceId: string): void {
    this.bySurface.delete(surfaceId);
  }

  /** Drops panes that no longer exist. */
  keepOnly(surfaceIds: ReadonlySet<string>): void {
    for (const id of [...this.bySurface.keys()]) if (!surfaceIds.has(id)) this.bySurface.delete(id);
  }
}

/** "5s", "2m 5s", "1h 2m". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
  const m = Math.floor(s / 60);
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export interface ActivityRow {
  at: number;
  kind: ActivityEntry['kind'];
  state?: PaneState;
  level?: NotificationItem['level'];
  text: string;
}

/** One line per entry; a state lasts until the next state change or exit (the last one until `now`). */
export function activityRows(entries: readonly ActivityEntry[], now: number): ActivityRow[] {
  return entries.map((e, i) => {
    if (e.kind === 'notification') return { at: e.at, kind: e.kind, level: e.level, text: e.body ? `${e.title}: ${e.body}` : e.title };
    if (e.kind === 'exit') return { at: e.at, kind: e.kind, text: e.code === undefined ? 'agent exited' : `agent exited (code ${e.code})` };
    const end = entries.slice(i + 1).find((n) => n.kind !== 'notification')?.at ?? now;
    return { at: e.at, kind: e.kind, state: e.state, text: `${e.state} · ${formatDuration(end - e.at)}${e.message ? `: ${e.message}` : ''}` };
  });
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const day = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** The export: a heading, then "HH:MM:SS  text" per entry (with the date when it changes). */
export function formatActivityText(title: string, entries: readonly ActivityEntry[], now: number): string {
  const lines = [`Activity: ${title}`, `Exported ${day(now)} ${clock(now)}`, ''];
  let lastDay = '';
  for (const row of activityRows(entries, now)) {
    const d = day(row.at);
    if (d !== lastDay) {
      lines.push(d);
      lastDay = d;
    }
    lines.push(`${clock(row.at)}  ${row.text}`);
  }
  if (entries.length === 0) lines.push('(nothing yet)');
  return `${lines.join('\n')}\n`;
}

export { clock as activityClock };
