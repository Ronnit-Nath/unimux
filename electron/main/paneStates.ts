import { EventEmitter } from 'node:events';
import { oneLine } from '../../src/shared/paneStates';
import type { AgentStatus, PaneState, PaneStateSource } from '../../src/shared/types';
import type { ShellChange } from './shellIntegration';

/**
 * B1 pane-state detector. Read-only: it never writes to a pane, and keeps only a state label
 * and a one-line message per pane, never screen content.
 *
 * Sources, strongest first. Each leaves a "claim"; the strongest live claim decides:
 *   1. report  `unimux status|notify` from the pane. Lives until the next report, Enter in a
 *              waiting/idle pane, the agent process exiting, or (running/waiting only) the
 *              shell command it was made in finishing.
 *   2. notify  OSC 9/99/777 or BEL from an agent pane -> waiting. Cleared by Enter or by a
 *              later burst of output (the agent carried on).
 *   3. process an agent in front = running (the baseline). When it exits: exit code != 0 =
 *              error, 0 (or unknown) = idle. An exit beats the heuristics below.
 *   4/5. quiet / prompt  while the agent runs, output stopping ~2 s after a burst = maybe
 *              waiting; a prompt pattern on the last screen lines gives a better label. They
 *              only refine "running" and never override 1-3.
 */

export const DEFAULT_AGENT_NAMES = ['claude', 'codex', 'aider', 'gemini', 'opencode'];

/** "Claude.exe" -> "claude" when it's one of `names`. */
export function matchAgentName(processName: string, names: readonly string[]): string | undefined {
  const base = processName.trim().toLowerCase().replace(/\.exe$/, '');
  return names.some((n) => n.toLowerCase() === base) ? base : undefined;
}

const PROMPT_PATTERNS: Array<{ test: RegExp; label: string }> = [
  { test: /apply this edit\?|do you want to make this edit/i, label: 'Asking to apply an edit' },
  { test: /\[\s*y\s*\/\s*n\s*\]|\(\s*y\s*\/\s*n\s*\)/i, label: 'Waiting for a yes/no answer' },
  { test: /❯\s*(?:\d+\.\s*)?yes\b|do you want to/i, label: 'Asking for confirmation' },
];
const PROMPT_LINES = 15;

/** A fixed label when the last screen lines look like a prompt, else undefined. */
export function detectPromptPattern(screen: string): string | undefined {
  const tail = screen
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(-PROMPT_LINES)
    .join('\n');
  return PROMPT_PATTERNS.find((p) => p.test.test(tail))?.label;
}

export type ReportedState = 'waiting' | 'running' | 'done' | 'error';

interface Claim {
  state: PaneState;
  message?: string;
  at: number;
}

interface PaneRecord {
  /** Ran an agent or reported at least once. */
  isAgent: boolean;
  agentName?: string;
  agentAlive: boolean;
  /**
   * How the running agent was found. Found by command name (npm installs run as node.exe),
   * the process snapshot not naming it doesn't end it; the shell's finish marker does.
   */
  agentVia?: 'process' | 'command';
  /**
   * The shell marks command starts (PowerShell with PSReadLine, Git Bash). Only then does "no
   * command running" mean a process snapshot naming an agent is stale; cmd marks prompts only.
   */
  sendsCommandStart: boolean;
  commandRunning: boolean;
  report?: Claim;
  notify?: Claim;
  exit?: { state: PaneState; code?: number; at: number };
  heuristic?: { message: string; source: 'quiet' | 'prompt' };
  lastOutputAt: number;
  burstBytes: number;
  /** Output until then is the repaint after a resize, not the agent carrying on. */
  repaintUntil?: number;
  status?: AgentStatus;
}

export interface PaneStateTrackerOptions {
  now?: () => number;
  /** Output silence after a burst that counts as "maybe waiting". */
  quietMs?: number;
  /** Plain text of a pane's screen (A4 screen model), for prompt patterns. */
  readScreen: (surfaceId: string) => Promise<string>;
  /** Agent program names (agentDetectionNames(settings.agents), E0), for command names from the shell. */
  agentNames?: () => readonly string[];
}

/** Reported states that a finished command ends; done (idle) and error describe the outcome. */
const STALE_AFTER_FINISH: ReadonlySet<PaneState> = new Set(['running', 'waiting']);
/** A report this close to the command's finish may come from that command (`unimux status ...`). */
const REPORT_GRACE_MS = 2000;

/** How long after a resize output counts as ConPTY's (or a TUI's) repaint of the screen. */
const REPAINT_MS = 1000;

/** Output that clears a notification claim: a real burst, a moment after the notification. */
const NOTIFY_CLEAR_BYTES = 64;
const NOTIFY_CLEAR_AFTER_MS = 1000;

/** Emits 'change' (surfaceId, AgentStatus | undefined) whenever a pane's visible state changes. */
export class PaneStateTracker extends EventEmitter {
  private panes = new Map<string, PaneRecord>();
  private readonly now: () => number;
  private readonly quietMs: number;
  private readonly readScreen: (surfaceId: string) => Promise<string>;
  private readonly agentNames: () => readonly string[];

  constructor(opts: PaneStateTrackerOptions) {
    super();
    this.now = opts.now ?? Date.now;
    this.quietMs = opts.quietMs ?? 2000;
    this.readScreen = opts.readScreen;
    this.agentNames = opts.agentNames ?? (() => DEFAULT_AGENT_NAMES);
  }

  private agentStarted(rec: PaneRecord, name: string, via: 'process' | 'command'): void {
    if (!rec.agentAlive) {
      rec.agentAlive = true;
      rec.agentVia = via;
      rec.exit = undefined;
      rec.heuristic = undefined;
      rec.burstBytes = 0;
    }
    rec.isAgent = true;
    rec.agentName = name;
  }

  get(surfaceId: string): AgentStatus | undefined {
    return this.panes.get(surfaceId)?.status;
  }

  private record(surfaceId: string): PaneRecord {
    let rec = this.panes.get(surfaceId);
    if (!rec) {
      rec = { isAgent: false, agentAlive: false, sendsCommandStart: false, commandRunning: false, lastOutputAt: 0, burstBytes: 0 };
      this.panes.set(surfaceId, rec);
    }
    return rec;
  }

  /** Source 1: `unimux status` (or `unimux notify`) from the pane itself. */
  report(surfaceId: string, state: ReportedState, message?: string): void {
    const rec = this.record(surfaceId);
    rec.isAgent = true;
    rec.report = { state: state === 'done' ? 'idle' : state, message: oneLine(message), at: this.now() };
    this.update(surfaceId, rec);
  }

  /** Source 2: an OSC 9/99/777 notification. */
  oscNotify(surfaceId: string, message: string | undefined, _level?: string): void {
    const rec = this.record(surfaceId);
    if (!rec.isAgent) return;
    rec.notify = { state: 'waiting', message: oneLine(message), at: this.now() };
    this.update(surfaceId, rec);
  }

  /** Source 2: BEL. */
  bell(surfaceId: string): void {
    const rec = this.record(surfaceId);
    if (!rec.isAgent) return;
    rec.notify = { state: 'waiting', message: 'Rang the bell', at: this.now() };
    this.update(surfaceId, rec);
  }

  /** Source 3: the known agent in front of this pane's shell, from the process snapshot. */
  foreground(surfaceId: string, agentName: string | undefined): void {
    const rec = this.panes.get(surfaceId) ?? (agentName ? this.record(surfaceId) : undefined);
    if (!rec) return;
    if (agentName) {
      // The shell says no command runs: this snapshot predates the agent's exit.
      if (rec.sendsCommandStart && !rec.commandRunning) return;
      this.agentStarted(rec, agentName, 'process');
    } else if (rec.agentAlive && rec.agentVia === 'process') {
      this.agentExited(rec, undefined);
    }
    this.update(surfaceId, rec);
  }

  /** Source 3: shell integration (OSC 133): command start / finish with exit code. */
  shell(surfaceId: string, change: ShellChange): void {
    const rec = this.record(surfaceId);
    if (change.phase === 'running') {
      rec.sendsCommandStart = true;
      rec.commandRunning = true;
      // A new command: the previous agent's exit no longer describes this pane.
      rec.exit = undefined;
      const name = change.command ? matchAgentName(change.command, this.agentNames()) : undefined;
      if (name) this.agentStarted(rec, name, 'command');
    } else {
      rec.commandRunning = false;
      if (change.finished && rec.agentAlive) this.agentExited(rec, change.exitCode);
      else if (change.finished && rec.report && STALE_AFTER_FINISH.has(rec.report.state)) {
        // An agent found only by its reports (npm installs in Git Bash or cmd) quit without a
        // final report, e.g. Ctrl+C mid-turn: the shell is back at its prompt, so "running" or
        // "waiting" is over. A report from the last moment came from this command itself.
        if (this.now() - rec.report.at > REPORT_GRACE_MS) rec.report = undefined;
      }
    }
    this.update(surfaceId, rec);
  }

  /** The pane's own process (the PTY) exited. */
  exit(surfaceId: string, code: number): void {
    const rec = this.panes.get(surfaceId);
    if (!rec || !rec.isAgent) return;
    rec.commandRunning = false;
    this.agentExited(rec, rec.agentAlive ? code : undefined);
    this.update(surfaceId, rec);
  }

  private agentExited(rec: PaneRecord, code: number | undefined): void {
    rec.agentAlive = false;
    rec.report = undefined;
    rec.notify = undefined;
    rec.heuristic = undefined;
    rec.burstBytes = 0;
    rec.exit = { state: code !== undefined && code !== 0 ? 'error' : 'idle', code, at: this.now() };
  }

  /** The pane was resized: what it prints next is a repaint (see output()). */
  resized(surfaceId: string): void {
    const rec = this.panes.get(surfaceId);
    if (rec?.isAgent) rec.repaintUntil = this.now() + REPAINT_MS;
  }

  /** Sources 4/5 input: bytes the pane printed. */
  output(surfaceId: string, bytes: number): void {
    const rec = this.panes.get(surfaceId);
    if (!rec || !rec.isAgent) return;
    const now = this.now();
    // A resize repaints the screen; that's no sign the agent carried on, so a waiting pane
    // stays waiting (and isn't alerted again when it goes quiet).
    if (rec.repaintUntil !== undefined && now < rec.repaintUntil) return;
    rec.lastOutputAt = now;
    rec.burstBytes += bytes;
    let changed = false;
    if (rec.heuristic) {
      rec.heuristic = undefined;
      changed = true;
    }
    if (rec.notify && bytes >= NOTIFY_CLEAR_BYTES && now - rec.notify.at >= NOTIFY_CLEAR_AFTER_MS) {
      rec.notify = undefined;
      changed = true;
    }
    if (changed) this.update(surfaceId, rec);
  }

  /** The user typed into the pane. Enter answers a waiting (or finished) agent. */
  input(surfaceId: string, data: string): void {
    const rec = this.panes.get(surfaceId);
    if (!rec || !rec.isAgent || !/[\r\n]/.test(data)) return;
    if (rec.report && (rec.report.state === 'waiting' || rec.report.state === 'idle')) rec.report = undefined;
    rec.notify = undefined;
    rec.heuristic = undefined;
    rec.burstBytes = 0;
    this.update(surfaceId, rec);
  }

  /** Sources 4/5: call every few hundred ms. Looks for agents that went quiet after a burst. */
  async tick(): Promise<void> {
    const now = this.now();
    for (const [surfaceId, rec] of this.panes) {
      if (!rec.agentAlive || rec.heuristic || rec.burstBytes === 0) continue;
      if (now - rec.lastOutputAt < this.quietMs) continue;
      rec.burstBytes = 0;
      let label: string | undefined;
      try {
        label = detectPromptPattern(await this.readScreen(surfaceId));
      } catch {
        label = undefined;
      }
      // The pane may have changed (or gone) while the screen was read.
      if (this.panes.get(surfaceId) !== rec || !rec.agentAlive || rec.lastOutputAt > now) continue;
      rec.heuristic = label
        ? { source: 'prompt', message: label }
        : { source: 'quiet', message: 'May be waiting for input' };
      this.update(surfaceId, rec);
    }
  }

  /** Whether any pane needs tick() (an agent is running). */
  hasLiveAgents(): boolean {
    for (const rec of this.panes.values()) if (rec.agentAlive) return true;
    return false;
  }

  forget(surfaceId: string): void {
    this.panes.delete(surfaceId);
  }

  /** Drop records for surfaces that no longer exist. */
  retain(surfaceIds: Set<string>): void {
    for (const id of Array.from(this.panes.keys())) if (!surfaceIds.has(id)) this.panes.delete(id);
  }

  private resolve(rec: PaneRecord): { state: PaneState; message?: string; source: PaneStateSource } | undefined {
    if (rec.report) return { state: rec.report.state, message: rec.report.message, source: 'report' };
    if (rec.notify) return { state: 'waiting', message: rec.notify.message, source: 'notify' };
    if (rec.exit && !rec.agentAlive) {
      const code = rec.exit.code;
      const message = code === undefined ? 'Exited' : `Exited with code ${code}`;
      return { state: rec.exit.state, message, source: 'process' };
    }
    if (rec.agentAlive && rec.heuristic) {
      return { state: 'waiting', message: rec.heuristic.message, source: rec.heuristic.source };
    }
    if (rec.agentAlive) return { state: 'running', source: 'process' };
    if (rec.isAgent) return { state: 'idle', source: 'process' };
    return undefined;
  }

  private update(surfaceId: string, rec: PaneRecord): void {
    const r = this.resolve(rec);
    const prev = rec.status;
    let next: AgentStatus | undefined;
    if (r) {
      next = {
        state: r.state,
        source: r.source,
        since: prev && prev.state === r.state ? prev.since : this.now(),
        ...(r.message ? { message: r.message } : {}),
        ...(rec.agentName ? { agentName: rec.agentName } : {}),
        ...(rec.exit && !rec.agentAlive
          ? { exit: { at: rec.exit.at, ...(rec.exit.code !== undefined ? { code: rec.exit.code } : {}) } }
          : {}),
      };
    }
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    rec.status = next;
    this.emit('change', surfaceId, next);
  }
}
