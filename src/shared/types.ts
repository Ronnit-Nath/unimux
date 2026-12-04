import type { AgentDef } from './agents';
import type { RecentFolder } from './folders';
import type { SnippetDef } from './snippets';
import type { AutomationDef } from './automations';

export type { AgentDef, RecentFolder, SnippetDef };

export type SplitDirection = 'horizontal' | 'vertical';
export type SplitOrientation = 'left' | 'right' | 'up' | 'down';
export type FocusDirection = 'left' | 'right' | 'up' | 'down';

export type SurfaceType = 'terminal' | 'browser';

/** B1 pane states. Only agent panes have one (see AgentStatus). */
export type PaneState = 'waiting' | 'running' | 'error' | 'idle';

/**
 * Which detector source decided a pane's state (ROADMAP B1, in priority order):
 * 'report' (unimux status / notify from the pane), 'notify' (OSC 9/99/777, BEL),
 * 'process' (agent in front / its exit code), 'prompt' (a prompt pattern on screen),
 * 'quiet' (output stopped after a burst).
 */
export type PaneStateSource = 'report' | 'notify' | 'process' | 'prompt' | 'quiet';

/**
 * An agent pane's state. Holds only a label and a one-line message, never screen content.
 * Not saved: a restored pane starts a new shell.
 */
export interface AgentStatus {
  state: PaneState;
  /** One line, at most 160 characters. */
  message?: string;
  source: PaneStateSource;
  /** The agent program seen in front ("claude"), when known. */
  agentName?: string;
  /** When the pane entered `state`. */
  since: number;
  /** Set while the agent has exited (B4): its exit code, when the shell reported one. */
  exit?: { code?: number; at: number };
}

export interface TerminalSurface {
  id: string;
  type: 'terminal';
  title: string;
  customTitle?: string;
  cwd: string;
  shellProfileId?: string;
  /** Short shell name for the tab title ("powershell", "bash"), from the profile it runs. */
  shellName?: string;
  /**
   * A title the running program set (OSC 0/2), shown instead of "<folder> · <shell>" until the
   * command ends. Titles a shell sets about itself are never stored here. Not saved.
   */
  programTitle?: string;
  hasUnread?: boolean;
  isBusy?: boolean;
  lastExitCode?: number;
  /**
   * The user allowed this pane's UNIMUX_TOKEN to control other panes (A2). Set only from the
   * app's UI, never through update-surface, and not restored from a saved session.
   */
  controlGranted?: boolean;
  /**
   * From shell integration (OSC 133): whether the shell is at its prompt or running a command,
   * and the last finished command's exit code. Absent until the shell reports. Not saved.
   */
  shell?: { phase: 'prompt' | 'running'; lastExitCode?: number; changedAt: number };
  /** B1: set once the pane runs an agent or reports its state. Not saved. */
  agent?: AgentStatus;
  /**
   * C2: the agent that was running in this pane when the session was last saved (Unimux quit,
   * crashed or the PC restarted). The pane offers to resume it; nothing runs by itself.
   */
  restoredAgent?: { agentName: string; savedAt: number };
  /** E3: environment variables a recipe gave this terminal (saved: a restored shell gets them again). */
  env?: Record<string, string>;
  createdAt: number;
}

export interface BrowserSurface {
  id: string;
  type: 'browser';
  title: string;
  customTitle?: string;
  url: string;
  isLoading?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  hasUnread?: boolean;
  createdAt: number;
}

export type Surface = TerminalSurface | BrowserSurface;

export interface PaneNode {
  kind: 'pane';
  id: string;
  surfaceIds: string[];
  activeSurfaceId: string;
  /** E11: a name the user gave the pane (shown in its header). */
  customTitle?: string;
  /** E11: a pinned pane (and its last tab) can't be closed until it's unpinned. */
  pinned?: boolean;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  direction: SplitDirection; // 'horizontal' = left/right columns, 'vertical' = top/bottom rows
  ratio: number; // 0.1 to 0.9
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = PaneNode | SplitNode;

export interface StatusPill {
  key: string;
  label: string;
  color?: string;
  icon?: string;
  updatedAt: number;
}

export interface ProgressState {
  value: number; // 0..1
  label?: string;
  updatedAt: number;
}

export interface LogEntry {
  id: string;
  level: 'info' | 'warn' | 'error' | 'success';
  source?: string;
  message: string;
  timestamp: number;
}

export interface GitStatusInfo {
  branch: string;
  dirty: boolean;
  ahead: number;
  behind: number;
  /** D1: the repo's main worktree folder (the same for all its worktrees), for grouping by repo. */
  repoRoot?: string;
  /** D2: commits on a worktree branch that its base branch doesn't have (worktree workspaces only). */
  aheadOfBase?: number;
}

export interface WorkspaceMetadata {
  git?: GitStatusInfo;
  ports: number[];
  /** E4: the process holding each port (a new one on the same port is a restart). */
  portPids?: Record<number, number>;
  activeProcess?: string;
  /** Known agent program in front per terminal surface (B1), from the same process snapshot. */
  agents?: Record<string, string>;
  /** Foreground process name per terminal surface (absent while the shell itself is in front). */
  foreground?: Record<string, string>;
}

/**
 * D1: what a New Agent + Worktree workspace starts in its first terminal: an agent id from
 * `settings.agents` (E0), or 'shell' for none.
 */
export type WorktreeAgent = string;

/** D1: the git worktree a workspace was created for (Ctrl+Shift+N). Saved with the session. */
export interface WorktreeInfo {
  /** The repo's main worktree. */
  repoRoot: string;
  /** The worktree folder (the workspace's folder when it was created). */
  path: string;
  branch: string;
  /** The branch the repo was on when the worktree was made from it (unless detached). */
  baseBranch?: string;
  agent: WorktreeAgent;
}

export interface Workspace {
  id: string;
  title: string;
  customTitle?: string;
  color: string;
  root: LayoutNode;
  focusedPaneId: string;
  zoomedPaneId: string | null;
  cwd: string;
  pinned?: boolean;
  /**
   * E13: the folder the workspace was created in. Stays put while `cwd` follows the focused
   * shell; the file explorer shows it. Absent in sessions saved before E13 (cwd is used).
   */
  folder?: string;
  /** D1: set when the workspace was created for a git worktree. */
  worktree?: WorktreeInfo;
  /** E4: dev server ports the window offers to open in a browser split (until opened or dismissed). */
  portOffers?: number[];
  /** E4: every port ever offered here, so each is offered only once. Saved. */
  offeredPorts?: number[];
  statuses: Record<string, StatusPill>;
  progress: ProgressState | null;
  logs: LogEntry[];
  unreadCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface NotificationItem {
  id: string;
  workspaceId: string;
  surfaceId?: string;
  title: string;
  subtitle?: string;
  body: string;
  level: 'info' | 'success' | 'warn' | 'error';
  read: boolean;
  createdAt: number;
}

export interface ShellProfile {
  id: string;
  name: string;
  executable: string;
  args: string[];
  icon?: string;
}

export interface AppSettings {
  themeId: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: 'block' | 'underline' | 'bar';
  cursorBlink: boolean;
  scrollback: number;
  defaultShellId: string;
  copyOnSelect: boolean;
  smartCopyPaste: boolean;
  openLinksInEmbeddedBrowser: boolean;
  desktopNotifications: boolean;
  bellTriggersNotification: boolean;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  confirmCloseRunningPane: boolean;
  restoreSessionOnLaunch: boolean;
  /** C2: save each terminal's scrollback and show it again after a restart. */
  restoreScrollback: boolean;
  /** Inject OSC 133 prompt/command markers into PowerShell, Git Bash and cmd (A4). */
  shellIntegration: boolean;
  /** Per-action key overrides (see src/shared/shortcuts.ts). `[]` unbinds an action. */
  shortcuts: Record<string, string[]>;
  /**
   * E0: the agent CLIs Unimux knows (detection, New Agent, Resume, fleet view). Replaces B1's
   * `agentProcessNames`; settings saved with that list are migrated on load.
   */
  agents: AgentDef[];
  /** App font (B1): 'default' keeps today's fonts; 'jetbrains-mono' uses the bundled font everywhere. */
  uiFont: 'default' | 'jetbrains-mono';
  /** B3 alert types: an agent starts waiting / hits an error / is still waiting after a while. */
  alertOnWaiting: boolean;
  alertOnError: boolean;
  alertEscalation: boolean;
  /** Minutes an agent waits before it's alerted once more. */
  escalationMinutes: number;
  /** B3 channels while the window isn't focused (toasts are `desktopNotifications`). */
  alertFlashFrame: boolean;
  alertSound: boolean;
  /** Drawer entries and rings still appear; toasts, flashing and sound don't. */
  doNotDisturb: boolean;
  /** E14: where new workspaces start ('' = the active workspace's folder, else home). */
  defaultFolder: string;
  /** E14: "Open in Unimux" in File Explorer's right-click menu (per user, removed when off). */
  explorerContextMenu: boolean;
  /** E13/E6: the editor for files ("code", "cursor", a full path, or a template with {file} {line} {col}). */
  editorCommand: string;
  /** E4: offer once to open a new dev server port in a browser split. */
  offerDevServers: boolean;
  /** E4: reload browser panes on a port when its server restarts. */
  reloadBrowserOnServerRestart: boolean;
  /** E8: saved commands and prompts for the palette (with {branch} {cwd} {folder} {workspace}). */
  snippets: SnippetDef[];
  /** E10: commands run on agent / port events (empty = none). */
  automations: AutomationDef[];
  /** E12: tell screen readers when an agent waits, fails or finishes. */
  announceStates: boolean;
  /** E12: no animations, even when Windows' animation effects are on. */
  reduceMotion: boolean;
}

/** An error the renderer reports to main.log (a panel's error boundary, or an uncaught error). */
export interface RendererErrorReport {
  /** Where it happened: a panel name ("Settings", "Pane"), or "window" for uncaught errors. */
  source: string;
  message: string;
  stack?: string;
  componentStack?: string;
}

export interface MuxStateSnapshot {
  workspaces: Workspace[];
  surfaces: Record<string, Surface>;
  activeWorkspaceId: string;
  notifications: NotificationItem[];
  metadata: Record<string, WorkspaceMetadata>;
  settings: AppSettings;
  shellProfiles: ShellProfile[];
  socketPath: string;
  /** E14: folders opened with Open Folder / Add Folder, for Open Recent. */
  recentFolders: RecentFolder[];
  /** Set when the host's PTYs are ConPTY: the renderer gives xterm the same option. */
  windowsPty?: { backend: 'conpty'; buildNumber?: number };
}

export interface ThemePalette {
  id: string;
  name: string;
  isDark: boolean;
  ui: {
    bgBase: string;
    bgSidebar: string;
    bgSurface: string;
    bgElevated: string;
    bgHover: string;
    bgActive: string;
    border: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    accent: string;
    accentSoft: string;
    success: string;
    warning: string;
    danger: string;
    unreadRing: string;
    /** Text on a state-coloured background (B1 token "on"). */
    onState: string;
    /** Background of a waiting card (B1 token "wait-tint"). */
    waitTint: string;
    /** Border of a waiting card (B1 token "wait-line"). */
    waitLine: string;
  };
  terminal: {
    background: string;
    foreground: string;
    cursor: string;
    cursorAccent: string;
    selectionBackground: string;
    black: string;
    red: string;
    green: string;
    yellow: string;
    blue: string;
    magenta: string;
    cyan: string;
    white: string;
    brightBlack: string;
    brightRed: string;
    brightGreen: string;
    brightYellow: string;
    brightBlue: string;
    brightMagenta: string;
    brightCyan: string;
    brightWhite: string;
  };
}

export interface PtySpawnOptions {
  surfaceId: string;
  workspaceId: string;
  paneId: string;
  cwd?: string;
  shellProfileId?: string;
  /** E3: a recipe's environment variables. */
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
}

export interface BrowserBridgeRequest {
  requestId: string;
  surfaceId: string;
  action: 'navigate' | 'back' | 'forward' | 'reload' | 'eval' | 'snapshot' | 'url';
  payload?: Record<string, unknown>;
}

export interface BrowserBridgeResponse {
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}
