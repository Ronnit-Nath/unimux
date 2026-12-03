import { migrateAgentProcessNames } from './agents';
import { DEFAULT_SETTINGS } from './themes';
import type { AppSettings, MuxStateSnapshot } from './types';

/**
 * A snapshot as the current code expects it, whichever host sent it.
 *
 * The background host (C1) outlives the app: after an update or a rebuild the app reconnects
 * to a host still running older code, whose snapshots lack fields added since (E0's
 * `settings.agents`, E14's `recentFolders`, ...). Reading one of those crashed the renderer
 * (a blank window when Settings or the Explorer opened). Every missing setting gets its
 * default; settings saved before E0 turn B1's `agentProcessNames` into the agent list, as
 * `SessionStore.loadSettings` does. A snapshot that lacks nothing is returned as is.
 */
export function normalizeSnapshot(snapshot: MuxStateSnapshot): MuxStateSnapshot {
  const raw = (snapshot.settings ?? {}) as Partial<AppSettings> & { agentProcessNames?: unknown };
  const settingsOk = !('agentProcessNames' in raw) && (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]).every((k) => raw[k] != null);
  const listsOk =
    Array.isArray(snapshot.workspaces) &&
    Array.isArray(snapshot.notifications) &&
    Array.isArray(snapshot.shellProfiles) &&
    Array.isArray(snapshot.recentFolders) &&
    snapshot.surfaces != null &&
    snapshot.metadata != null;
  if (settingsOk && listsOk) return snapshot;

  let settings = snapshot.settings;
  if (!settingsOk) {
    const { agentProcessNames, ...rest } = raw;
    const filled: Record<string, unknown> = { ...rest };
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) if (filled[k] == null) filled[k] = v;
    if (!Array.isArray(rest.agents)) {
      filled.agents = agentProcessNames !== undefined ? migrateAgentProcessNames(agentProcessNames) : DEFAULT_SETTINGS.agents;
    }
    settings = filled as unknown as AppSettings;
  }
  return {
    ...snapshot,
    workspaces: Array.isArray(snapshot.workspaces) ? snapshot.workspaces : [],
    surfaces: snapshot.surfaces ?? {},
    notifications: Array.isArray(snapshot.notifications) ? snapshot.notifications : [],
    metadata: snapshot.metadata ?? {},
    shellProfiles: Array.isArray(snapshot.shellProfiles) ? snapshot.shellProfiles : [],
    recentFolders: Array.isArray(snapshot.recentFolders) ? snapshot.recentFolders : [],
    settings,
  };
}
