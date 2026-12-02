import { formatDuration } from '../../src/shared/paneStates';
import type { AgentStatus, AppSettings, MuxStateSnapshot, NotificationItem } from '../../src/shared/types';
import type { PaneStateTracker } from './paneStates';

/**
 * B3: getting your attention when an agent needs you.
 *
 * On a pane's transition into waiting (or error): a drawer entry for that pane, and while the
 * window isn't focused a Windows toast (clicking it focuses the pane), a taskbar flash and an
 * optional sound. A pane still waiting after `escalationMinutes` is alerted once more. Each
 * alert type can be turned off; do-not-disturb keeps drawer entries but nothing interrupts.
 */

/**
 * A Windows toast's options, or null under do-not-disturb. Toasts play the system sound unless
 * the caller asks for silence (B3 alerts pass `!alertSound`; notify/OSC toasts pass nothing).
 */
export function desktopToastOptions(
  settings: Pick<AppSettings, 'doNotDisturb' | 'alertSound'> | undefined,
  title: string,
  body: string,
  silent: boolean | undefined,
): { title: string; body: string; silent: boolean } | null {
  if (settings?.doNotDisturb) return null;
  return { title, body, silent: silent ?? false };
}

export type AlertKind = 'waiting' | 'error' | 'escalation';

export interface AlertPlan {
  drawer: boolean;
  toast: boolean;
  flash: boolean;
  sound: boolean;
}

type AlertSettings = Pick<
  AppSettings,
  | 'alertOnWaiting'
  | 'alertOnError'
  | 'alertEscalation'
  | 'desktopNotifications'
  | 'alertFlashFrame'
  | 'alertSound'
  | 'doNotDisturb'
>;

export function planAlert(settings: AlertSettings, opts: { kind: AlertKind; windowFocused: boolean }): AlertPlan {
  const enabled =
    opts.kind === 'waiting' ? settings.alertOnWaiting : opts.kind === 'error' ? settings.alertOnError : settings.alertEscalation;
  if (!enabled) return { drawer: false, toast: false, flash: false, sound: false };
  const interrupt = !opts.windowFocused && !settings.doNotDisturb;
  return {
    drawer: true,
    toast: interrupt && settings.desktopNotifications,
    flash: interrupt && settings.alertFlashFrame,
    sound: interrupt && settings.alertSound,
  };
}

export interface AttentionWindow {
  isFocused(): boolean;
  flashFrame(flag: boolean): void;
}

/** What the monitor needs from MuxStateManager. */
export interface AttentionMux {
  getSnapshot(): MuxStateSnapshot;
  getSettings(): AppSettings;
  addNotification(opts: {
    workspaceId?: string;
    surfaceId?: string;
    title: string;
    body: string;
    level?: NotificationItem['level'];
  }): NotificationItem;
  /** MuxStateManager emits 'notification' for every item it adds. */
  on?(event: 'notification', listener: (item: NotificationItem) => void): unknown;
}

/** A notification for the pane this recent already covers the alert (e.g. `unimux notify`). */
const RECENT_NOTIFICATION_MS = 3000;

export class AttentionMonitor {
  /** Waiting episodes ("surfaceId@since") already escalated. */
  private escalated = new Set<string>();
  /** When a pane last got a notification from someone else (unimux notify, OSC 9/99/777). */
  private notifiedAt = new Map<string, number>();
  private addingOwn = false;
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      mux: AttentionMux;
      window: () => AttentionWindow | null;
      /** Show a toast; clicking it should focus `surfaceId`. `silent` unless sound is on. */
      toast: (title: string, body: string, surfaceId: string, silent: boolean) => void;
      beep: () => void;
      now?: () => number;
    },
  ) {
    this.now = deps.now ?? Date.now;
    deps.mux.on?.('notification', (item) => {
      if (!this.addingOwn && item.surfaceId) this.notifiedAt.set(item.surfaceId, this.now());
    });
  }

  onAgentChange(surfaceId: string, prev: AgentStatus | undefined, next: AgentStatus | undefined): void {
    if (!next || prev?.state === next.state) return;
    if (next.state !== 'waiting' && next.state !== 'error') return;
    this.alert(surfaceId, next.state, next);
  }

  /** Call every few seconds. */
  checkEscalations(): void {
    const snapshot = this.deps.mux.getSnapshot();
    const minutes = this.deps.mux.getSettings().escalationMinutes;
    const now = this.now();
    const live = new Set<string>();
    for (const surface of Object.values(snapshot.surfaces)) {
      if (surface.type !== 'terminal' || surface.agent?.state !== 'waiting') continue;
      const key = `${surface.id}@${surface.agent.since}`;
      live.add(key);
      if (this.escalated.has(key) || now - surface.agent.since < minutes * 60_000) continue;
      this.escalated.add(key);
      this.alert(surface.id, 'escalation', surface.agent);
    }
    for (const key of this.escalated) if (!live.has(key)) this.escalated.delete(key);
  }

  private alert(surfaceId: string, kind: AlertKind, status: AgentStatus): void {
    const { mux } = this.deps;
    const win = this.deps.window();
    const plan = planAlert(mux.getSettings(), { kind, windowFocused: win?.isFocused() ?? false });
    const snapshot = mux.getSnapshot();
    const surface = snapshot.surfaces[surfaceId];
    if (!surface) return;
    const name = surface.customTitle ?? surface.title;
    const now = this.now();
    // `unimux notify` / OSC notifications already added an entry (and toasted) for this.
    const notifiedAt = this.notifiedAt.get(surfaceId);
    const covered = kind !== 'escalation' && notifiedAt !== undefined && now - notifiedAt < RECENT_NOTIFICATION_MS;

    const title = kind === 'error' ? `${name}: error` : `${name} is waiting`;
    const body =
      kind === 'escalation'
        ? `Still waiting (${formatDuration(now - status.since)})${status.message ? `: ${status.message}` : ''}`
        : status.message ?? (kind === 'error' ? 'The agent hit an error' : 'Waiting on you');

    if (plan.drawer && !covered) {
      this.addingOwn = true;
      try {
        mux.addNotification({ surfaceId, title, body, level: kind === 'error' ? 'error' : 'warn' });
      } finally {
        this.addingOwn = false;
      }
    }
    // A covering notification already toasted (with its own sound): no second sound either.
    if (plan.toast && !covered) this.deps.toast(title, body, surfaceId, !plan.sound);
    else if (plan.sound && !covered) this.deps.beep();
    if (plan.flash) win?.flashFrame(true);
  }
}

/** What wireAgentStates needs from MuxStateManager. */
export interface AgentStateMux extends AttentionMux {
  getSurface(surfaceId: string): MuxStateSnapshot['surfaces'][string] | undefined;
  setSurfaceAgent(surfaceId: string, agent: AgentStatus | undefined): void;
}

/** Tracker -> surface state -> alerts. Used by index.ts (and the B3 end-to-end test). */
export function wireAgentStates(mux: AgentStateMux, tracker: PaneStateTracker, monitor: AttentionMonitor): void {
  tracker.on('change', (surfaceId: string, status: AgentStatus | undefined) => {
    const surface = mux.getSurface(surfaceId);
    const prev = surface?.type === 'terminal' ? surface.agent : undefined;
    mux.setSurfaceAgent(surfaceId, status);
    monitor.onAgentChange(surfaceId, prev, status);
  });
}

/** What the OSC notification / BEL routing needs. */
export interface TerminalAlertDeps {
  mux: Pick<AttentionMux, 'addNotification' | 'getSettings'> & { getActiveWorkspace(): { id: string } };
  tracker: Pick<PaneStateTracker, 'oscNotify' | 'bell'>;
  windowFocused: () => boolean;
  /** A toast for the notification; clicking it focuses `surfaceId`. */
  toast: (title: string, body: string, surfaceId: string) => void;
}

/**
 * OSC 9/99/777 from a pane: a drawer entry (and toast), then the pane-state source. In that
 * order, so the AttentionMonitor sees the entry and doesn't add a second one for the same event.
 */
export function handleTerminalNotify(
  deps: TerminalAlertDeps,
  surfaceId: string,
  workspaceId: string,
  ev: { title?: string; body?: string; level?: NotificationItem['level'] },
): void {
  const item = deps.mux.addNotification({
    workspaceId,
    surfaceId,
    title: ev.title ?? 'Terminal Alert',
    body: ev.body ?? '',
    level: ev.level ?? 'info',
  });
  if (deps.mux.getSettings().desktopNotifications && (!deps.windowFocused() || !item.read)) {
    deps.toast(item.title, item.body, surfaceId);
  }
  deps.tracker.oscNotify(surfaceId, ev.body || ev.title, ev.level);
}

/** BEL from a pane: a bell entry when that's turned on and the pane isn't in view, then the state source. */
export function handleTerminalBell(deps: TerminalAlertDeps, surfaceId: string, workspaceId: string, title?: string): void {
  if (deps.mux.getSettings().bellTriggersNotification && deps.mux.getActiveWorkspace().id !== workspaceId) {
    deps.mux.addNotification({
      workspaceId,
      surfaceId,
      title: title || 'Terminal Bell',
      body: 'Background terminal emitted a bell alert.',
      level: 'info',
    });
  }
  deps.tracker.bell(surfaceId);
}
