import fs from 'node:fs';
import { sanitizeSnippets } from '../../src/shared/snippets';
import { sanitizeAutomations } from '../../src/shared/automations';
import path from 'node:path';
import { sanitizeShortcutOverrides } from '../../src/shared/shortcuts';
import { DEFAULT_SETTINGS } from '../../src/shared/themes';
import type { AppSettings, LayoutNode, Surface, TerminalSurface, Workspace, WorktreeInfo } from '../../src/shared/types';
import { isWorktreeAgent } from '../../src/shared/worktrees';
import { defaultAgents, migrateAgentProcessNames, sanitizeAgentDefs } from '../../src/shared/agents';
import { sanitizeRecentFolders, type RecentFolder } from '../../src/shared/folders';

export interface PersistedSession {
  version: number;
  activeWorkspaceId: string;
  workspaces: Workspace[];
  surfaces: Record<string, Surface>;
}

function writeAtomicJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export class SessionStore {
  private readonly userDataDir: string;
  private readonly settingsPath: string;
  private readonly sessionPath: string;
  private readonly recentFoldersPath: string;

  /** `baseDir` is the user data folder (the host gets it from the app; C1). */
  constructor(baseDir: string) {
    this.userDataDir = baseDir;
    this.settingsPath = path.join(this.userDataDir, 'settings.json');
    this.sessionPath = path.join(this.userDataDir, 'session.json');
    this.recentFoldersPath = path.join(this.userDataDir, 'recent-folders.json');
  }

  loadSettings(): AppSettings {
    try {
      if (!fs.existsSync(this.settingsPath)) {
        return { ...DEFAULT_SETTINGS };
      }
      // The file may be hand-edited or damaged: the same checks as a renderer patch (types,
      // enums, clamped numbers), so e.g. "restoreScrollback": "false" can't count as on.
      const raw: unknown = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      const loaded = sanitizeSettingsPatch(raw);
      // E0: settings saved before the agent list only had B1's agentProcessNames.
      const legacy = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).agentProcessNames : undefined;
      if (!loaded.agents && legacy !== undefined) loaded.agents = migrateAgentProcessNames(legacy);
      return {
        ...DEFAULT_SETTINGS,
        shortcuts: {},
        agents: defaultAgents(),
        ...loaded,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  /** E14: Open Recent's list (a damaged file gives an empty list). */
  loadRecentFolders(): RecentFolder[] {
    try {
      return sanitizeRecentFolders(JSON.parse(fs.readFileSync(this.recentFoldersPath, 'utf8')));
    } catch {
      return [];
    }
  }

  saveRecentFolders(list: RecentFolder[]): void {
    try {
      writeAtomicJson(this.recentFoldersPath, list);
    } catch {
      // Ignore transient write errors
    }
  }

  saveSettings(settings: AppSettings): void {
    try {
      writeAtomicJson(this.settingsPath, settings);
    } catch {
      // Ignore transient write errors
    }
  }

  loadSession(): PersistedSession | null {
    try {
      if (!fs.existsSync(this.sessionPath)) {
        return null;
      }
      const raw = JSON.parse(fs.readFileSync(this.sessionPath, 'utf8')) as Partial<PersistedSession>;
      if (!raw || !Array.isArray(raw.workspaces) || raw.workspaces.length === 0 || !raw.surfaces) {
        return null;
      }

      const validSurfaces: Record<string, Surface> = {};
      for (const [id, surface] of Object.entries(raw.surfaces)) {
        if (surface && typeof surface === 'object' && (surface.type === 'terminal' || surface.type === 'browser')) {
          const restored = { ...surface, hasUnread: false } as Surface & { controlGranted?: boolean };
          // C2: an agent still running when the session was saved is offered for resuming.
          if (surface.type === 'terminal') {
            const offer = restoredAgentOffer(surface as TerminalSurface);
            if (offer) (restored as TerminalSurface).restoredAgent = offer;
            else delete (restored as TerminalSurface).restoredAgent;
          }
          // Control grants and shell state are per run: a restored pane starts a new shell.
          delete restored.controlGranted;
          delete (restored as { shell?: unknown }).shell;
          delete (restored as { programTitle?: unknown }).programTitle;
          delete (restored as { agent?: unknown }).agent;
          // A restored pane runs a new shell: no exit bar from the last run (B4).
          delete (restored as { lastExitCode?: unknown }).lastExitCode;
          validSurfaces[id] = restored;
        }
      }

      const validWorkspaces: Workspace[] = [];
      for (const ws of raw.workspaces) {
        if (!ws || typeof ws.id !== 'string' || !ws.root || !isValidLayoutNode(ws.root, validSurfaces)) {
          continue;
        }
        const restoredWs: Workspace = {
          ...ws,
          unreadCount: 0,
          statuses: ws.statuses ?? {},
          progress: null,
          logs: Array.isArray(ws.logs) ? ws.logs.slice(-50) : [],
        };
        // D1: only a well-formed worktree record (it decides what a close may remove).
        if (!isValidWorktreeInfo(ws.worktree)) delete restoredWs.worktree;
        validWorkspaces.push(restoredWs);
      }

      if (validWorkspaces.length === 0) return null;

      const activeWorkspaceId = validWorkspaces.some((w) => w.id === raw.activeWorkspaceId)
        ? (raw.activeWorkspaceId as string)
        : validWorkspaces[0].id;

      return {
        version: 1,
        activeWorkspaceId,
        workspaces: validWorkspaces,
        surfaces: validSurfaces,
      };
    } catch {
      return null;
    }
  }

  saveSession(session: PersistedSession): void {
    try {
      writeAtomicJson(this.sessionPath, session);
    } catch {
      // Ignore transient write errors
    }
  }
}

/**
 * C2: what a restored pane offers to resume. The agent's name is typed into a shell when the
 * user picks Start, so only plain program names are kept.
 */
function restoredAgentOffer(saved: TerminalSurface): TerminalSurface['restoredAgent'] {
  const agent = saved.agent;
  const live = agent?.agentName && !agent.exit && saved.lastExitCode === undefined ? agent.agentName : undefined;
  const pending = saved.restoredAgent;
  const name = live ?? pending?.agentName;
  if (typeof name !== 'string' || !/^[\w.@+-]{1,64}$/.test(name)) return undefined;
  return live ? { agentName: name, savedAt: Date.now() } : { agentName: name, savedAt: Number(pending?.savedAt) || 0 };
}

function isValidWorktreeInfo(v: unknown): v is WorktreeInfo {
  if (!v || typeof v !== 'object') return false;
  const w = v as Record<string, unknown>;
  return (
    typeof w.repoRoot === 'string' &&
    typeof w.path === 'string' &&
    typeof w.branch === 'string' &&
    (w.baseBranch === undefined || typeof w.baseBranch === 'string') &&
    isWorktreeAgent(w.agent)
  );
}

function isValidLayoutNode(node: LayoutNode, surfaces: Record<string, Surface>): boolean {
  if (!node || typeof node !== 'object') return false;
  if (node.kind === 'pane') {
    return (
      typeof node.id === 'string' &&
      Array.isArray(node.surfaceIds) &&
      node.surfaceIds.length > 0 &&
      node.surfaceIds.every((id) => Boolean(surfaces[id]))
    );
  }
  if (node.kind === 'split') {
    return (
      typeof node.id === 'string' &&
      (node.direction === 'horizontal' || node.direction === 'vertical') &&
      typeof node.ratio === 'number' &&
      isValidLayoutNode(node.first, surfaces) &&
      isValidLayoutNode(node.second, surfaces)
    );
  }
  return false;
}

const NUMBER_LIMITS: Partial<Record<keyof AppSettings, [number, number]>> = {
  fontSize: [9, 28],
  lineHeight: [1.0, 2.2],
  scrollback: [500, 100000],
  sidebarWidth: [180, 520],
  escalationMinutes: [1, 120],
};
const ENUM_SETTINGS: Partial<Record<keyof AppSettings, readonly string[]>> = {
  cursorStyle: ['block', 'underline', 'bar'],
  uiFont: ['default', 'jetbrains-mono'],
};

/**
 * Keeps only known settings with the right type (enums checked, numbers clamped) from an
 * untrusted patch, e.g. one sent by the renderer.
 */
export function sanitizeSettingsPatch(patch: unknown): Partial<AppSettings> {
  const out: Record<string, unknown> = {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const k = key as keyof AppSettings;
    if (k === 'shortcuts') {
      out.shortcuts = sanitizeShortcutOverrides(value);
      continue;
    }
    if (k === 'agents') {
      const agents = sanitizeAgentDefs(value);
      if (agents) out.agents = agents;
      continue;
    }
    if (k === 'automations') {
      const automations = sanitizeAutomations(value);
      if (automations) out.automations = automations;
      continue;
    }
    if (k === 'snippets') {
      const snippets = sanitizeSnippets(value);
      if (snippets) out.snippets = snippets;
      continue;
    }
    const expected = typeof DEFAULT_SETTINGS[k];
    if (typeof value !== expected) continue;
    if (typeof value === 'string' && value.length > 1000) continue;
    const allowed = ENUM_SETTINGS[k];
    if (allowed && !allowed.includes(value as string)) continue;
    const limits = NUMBER_LIMITS[k];
    out[k] = limits ? clampNumber(value, limits[0], limits[1], DEFAULT_SETTINGS[k] as number) : value;
  }
  return out as Partial<AppSettings>;
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}
