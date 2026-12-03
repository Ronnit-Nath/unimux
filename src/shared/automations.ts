import type { AgentStatus } from './types';

/**
 * E10: automation hooks. Settings -> Automations runs a command when an agent starts waiting,
 * finishes (done) or hits an error, or a dev server opens a port (E4). The event's details are
 * environment variables (UNIMUX_EVENT, UNIMUX_WORKSPACE, ...). Off by default: the list starts
 * empty and each hook has its own switch.
 */
export const AUTOMATION_EVENTS = ['waiting', 'done', 'error', 'port'] as const;
export type AutomationEventName = (typeof AUTOMATION_EVENTS)[number];

export interface AutomationDef {
  id: string;
  event: AutomationEventName;
  /** Run by the system shell (cmd.exe on Windows). */
  command: string;
  enabled: boolean;
}

export interface AutomationEvent {
  event: AutomationEventName;
  workspace: string;
  workspaceId: string;
  surfaceId?: string;
  paneTitle?: string;
  agent?: string;
  state?: string;
  message?: string;
  port?: number;
}

export const MAX_AUTOMATIONS = 20;

export const AUTOMATION_EVENT_LABELS: Record<AutomationEventName, string> = {
  waiting: 'An agent is waiting for you',
  done: 'An agent finished',
  error: 'An agent hit an error',
  port: 'A dev server opened a port',
};

export function sanitizeAutomations(value: unknown): AutomationDef[] | null {
  if (!Array.isArray(value)) return null;
  const out: AutomationDef[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const v = item as Record<string, unknown>;
    if (typeof v.id !== 'string' || !/^[\w-]{1,64}$/.test(v.id) || out.some((a) => a.id === v.id)) continue;
    if (!AUTOMATION_EVENTS.includes(v.event as AutomationEventName)) continue;
    if (typeof v.command !== 'string' || !v.command.trim() || v.command.length > 4000) continue;
    out.push({ id: v.id, event: v.event as AutomationEventName, command: v.command, enabled: v.enabled === true });
    if (out.length >= MAX_AUTOMATIONS) break;
  }
  return out;
}

/**
 * The events an agent state change is: waiting / error when entered; done when work ended
 * (running or waiting -> idle) or the agent exited after having run.
 */
export function automationEvents(prev: AgentStatus | undefined, next: AgentStatus | undefined): AutomationEventName[] {
  if (!next) return [];
  if (next.exit) return prev && !prev.exit ? ['done'] : [];
  if (prev?.state === next.state) return [];
  if (next.state === 'waiting') return ['waiting'];
  if (next.state === 'error') return ['error'];
  if (next.state === 'idle' && (prev?.state === 'running' || prev?.state === 'waiting')) return ['done'];
  return [];
}

/** The event as environment variables for the hook's command. */
export function automationEnv(e: AutomationEvent): Record<string, string> {
  const env: Record<string, string> = { UNIMUX_EVENT: e.event, UNIMUX_WORKSPACE: e.workspace, UNIMUX_WORKSPACE_ID: e.workspaceId };
  if (e.surfaceId) env.UNIMUX_SURFACE_ID = e.surfaceId;
  if (e.paneTitle) env.UNIMUX_PANE_TITLE = e.paneTitle;
  if (e.agent) env.UNIMUX_AGENT = e.agent;
  if (e.state) env.UNIMUX_STATE = e.state;
  if (e.message) env.UNIMUX_MESSAGE = e.message;
  if (e.port !== undefined) {
    env.UNIMUX_PORT = String(e.port);
    env.UNIMUX_URL = `http://localhost:${e.port}`;
  }
  return env;
}

/** What the Test button sends. */
export function sampleAutomationEvent(event: AutomationEventName): AutomationEvent {
  return event === 'port'
    ? { event, workspace: 'test', workspaceId: 'test', port: 5173 }
    : { event, workspace: 'test', workspaceId: 'test', surfaceId: 'test', paneTitle: 'test pane', agent: 'claude', state: event === 'done' ? 'idle' : event, message: 'This is a test from Settings' };
}
