import type { AppSettings, FocusDirection, PaneState, SplitOrientation, WorktreeAgent } from '../../src/shared/types';
import type { HostCore } from './hostCore';
import { sanitizeRendererSurfacePatch } from '../main/muxState';
import { restartSurface } from '../main/restartSurface';
import type { ControlConnection } from '../main/controlServer';
import { closeWorktreeWorkspace, createWorktreeAgent, worktreeWorkspaceStatus } from './worktreeActions';
import { installedAgents } from '../main/agentInstall';
import { refreshPathFromRegistry } from '../main/registryPath';
import { reviewCommit, reviewDiff, reviewDiscard, reviewOpenPr, reviewPush } from '../main/reviewGit';
import { explorerRoot } from '../../src/shared/fileTree';
import { detectChoices, promptLines } from '../../src/shared/quickReply';
import { searchPanes } from '../main/searchPanes';
import { openRecipe, readRecipeFor, saveRecipe, type RecipeDeps } from '../main/recipes';
import { runAutomationCommand } from '../main/automations';
import { automationEnv, sampleAutomationEvent, type AutomationEventName } from '../../src/shared/automations';
import type { SearchOptions } from '../../src/shared/searchAll';

export { HOST_METHOD_NAMES } from './methodNames';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Method = (conn: ControlConnection, ...params: any[]) => unknown;

export function createAppMethods(core: HostCore): Record<string, Method> {
  const { mux, pty, paneStates, hub } = core;
  /** E1: the folder a review runs git in (the worktree, else the workspace's folder) and its base branch. */
  const reviewTarget = (workspaceId: string) => {
    const ws = mux.getWorkspace(workspaceId);
    if (!ws || ws.id !== workspaceId) throw new Error('Workspace not found');
    return { folder: explorerRoot(ws), baseBranch: ws.worktree?.baseBranch };
  };
  // E3: recipes type their commands at each new shell's first prompt, like New Agent (D1).
  const recipeDeps = (): RecipeDeps => ({ mux, typeAtPrompt: core.worktreeDeps().typeAtPrompt, log: (m) => core.log(m) });
  const methods: Record<string, Method> = {
    'mux:get-state': () => mux.getSnapshot(),

    // The host starts PTYs (wireSurfacesToPtys); a mounting terminal only attaches to its screen.
    'pty:attach': (_c, surfaceId: string) => pty.attach(surfaceId),
    'pty:write': (_c, surfaceId: string, data: string) => {
      pty.write(surfaceId, data);
      paneStates.input(surfaceId, data);
    },
    // B4: the exit bar's Restart / Resume.
    'pty:restart': (_c, surfaceId: string, mode: 'restart' | 'resume' | 'dismiss') =>
      restartSurface(
        {
          mux,
          pty: {
            isRunning: (sid) => pty.isRunning(sid),
            kill: (sid) => pty.kill(sid),
            write: (sid, data) => pty.write(sid, data),
            waitForPrompt: (sid) => core.waitForPrompt(sid, 8000),
          },
          forgetState: (sid) => paneStates.forget(sid),
          notifyReset: (sid) => hub.broadcast('pty.reset', { surfaceId: sid }),
        },
        surfaceId,
        mode,
      ),
    'pty:resize': (_c, surfaceId: string, cols: number, rows: number) => {
      paneStates.resized(surfaceId);
      pty.resize(surfaceId, cols, rows);
    },

    'mux:create-workspace': (_c, opts) => void mux.createWorkspace(opts),
    'mux:select-workspace': (_c, workspaceId: string) => void mux.selectWorkspace(workspaceId),
    'mux:select-workspace-index': (_c, index: number) => void mux.selectWorkspaceByIndex(index),
    'mux:cycle-workspace': (_c, step: 1 | -1) => void mux.cycleWorkspace(step),
    'mux:reorder-workspaces': (_c, from: number, to: number) => void mux.reorderWorkspaces(from, to),
    'mux:rename-workspace': (_c, workspaceId: string, title: string) => void mux.renameWorkspace(workspaceId, title),
    'mux:set-workspace-color': (_c, workspaceId: string, color: string) => void mux.setWorkspaceColor(workspaceId, color),
    'mux:close-workspace': (_c, workspaceId: string) => {
      for (const sid of mux.closeWorkspace(workspaceId)) pty.kill(sid);
    },
    'mux:split-pane': (
      _c,
      opts: {
        workspaceId?: string;
        paneId?: string;
        orientation: SplitOrientation;
        surfaceType?: 'terminal' | 'browser';
        url?: string;
        shellProfileId?: string;
      },
    ) => void mux.splitWorkspacePane(opts),
    'mux:create-surface': (
      _c,
      opts: { workspaceId?: string; paneId?: string; surfaceType?: 'terminal' | 'browser'; url?: string; shellProfileId?: string; cwd?: string },
    ) => void mux.createSurfaceInPane(opts),
    'mux:focus-pane': (_c, workspaceId: string, paneId: string) => void mux.focusPane(workspaceId, paneId),
    'mux:focus-direction': (_c, direction: FocusDirection) => void mux.focusDirection(direction),
    'mux:cycle-focus': (_c, step: 1 | -1) => void mux.cycleFocus(step),
    'mux:select-surface': (_c, surfaceId: string) => void mux.selectSurface(surfaceId),
    'mux:cycle-surface': (_c, step: 1 | -1) => void mux.cycleSurfaceInFocusedPane(step),
    'mux:close-surface': (_c, surfaceId: string) => {
      mux.closeSurface(surfaceId);
      pty.kill(surfaceId);
    },
    'mux:close-pane': (_c, workspaceId: string, paneId: string) => {
      for (const sid of mux.closePane(workspaceId, paneId)) pty.kill(sid);
    },
    'mux:set-split-ratio': (_c, workspaceId: string, splitId: string, ratio: number) =>
      void mux.setSplitRatio(workspaceId, splitId, ratio),
    'mux:equalize-splits': (_c, workspaceId?: string) => void mux.equalizeWorkspaceSplits(workspaceId),
    'mux:toggle-zoom': (_c, workspaceId?: string, paneId?: string) => void mux.toggleZoomPane(workspaceId, paneId),
    'mux:swap-panes': (_c, workspaceId: string, a: string, b: string) => void mux.swapPanes(workspaceId, a, b),
    // E11: pane basics.
    'mux:rename-pane': (_c, workspaceId: string, paneId: string, title: string) => void mux.renamePane(workspaceId, paneId, title),
    'mux:set-pane-pinned': (_c, workspaceId: string, paneId: string, pinned: boolean) => void mux.setPanePinned(workspaceId, paneId, pinned),
    'mux:duplicate-pane': (_c, workspaceId: string, paneId: string) => mux.duplicatePane(workspaceId, paneId),
    'mux:move-pane': (_c, workspaceId: string, paneId: string, target: string) => void mux.movePane(workspaceId, paneId, target),
    'mux:resize-pane': (_c, direction: FocusDirection) => void mux.resizePane(direction),
    'mux:focus-pane-index': (_c, index: number) => void mux.focusPaneByIndex(index),
    'pane:scrollback': (_c, surfaceId: string) => pty.readScreen(surfaceId, 100_000),
    // Browser navigation state only; grants and other fields can't be set this way.
    'mux:update-surface': (_c, surfaceId: string, patch: unknown) =>
      void mux.updateSurface(surfaceId, sanitizeRendererSurfacePatch(patch)),
    'mux:set-control-grant': (_c, surfaceId: string, granted: boolean) => void mux.setSurfaceControlGrant(surfaceId, granted),
    'mux:rename-surface': (_c, surfaceId: string, title: string) => void mux.renameSurface(surfaceId, title),
    'mux:mark-read': (_c, workspaceId: string) => void mux.markWorkspaceRead(workspaceId),
    'mux:clear-notifications': (_c, workspaceId?: string) => void mux.clearAllNotifications(workspaceId),
    'mux:jump-unread': () => void mux.jumpToLatestUnread(),
    'mux:focus-next-state': (_c, state: PaneState) => void mux.focusNextInState(state),
    'mux:mark-notification-read': (_c, notificationId: string) => void mux.markNotificationRead(notificationId),
    'mux:mark-all-read': () => void mux.markAllNotificationsRead(),
    'mux:test-notify': () => {
      const item = mux.addNotification({
        title: 'Unimux Notification Test',
        body: 'Workspace alerts, unread rings, and desktop notifications are working.',
        level: 'success',
      });
      if (mux.getSettings().desktopNotifications) core.toast(item.title, item.body);
    },
    'mux:update-settings': (_c, patch: Partial<AppSettings>) => core.applySettings(patch),

    // D1: New Agent + Worktree, and closing such a workspace (keep or remove the worktree).
    'worktree:create': (_c, opts: { repoPath: string; branch: string; agent: WorktreeAgent }) =>
      createWorktreeAgent(core.worktreeDeps(), opts),
    'worktree:status': (_c, workspaceId: string) => worktreeWorkspaceStatus(core.worktreeDeps(), workspaceId),
    'worktree:close-workspace': (_c, workspaceId: string, opts: { remove: boolean; force: boolean }) =>
      closeWorktreeWorkspace(core.worktreeDeps(), workspaceId, opts),

    // E3: workspace recipes (unimux.json). read = the preview; open runs it once confirmed.
    'recipe:read': (_c, folder: string) => readRecipeFor(recipeDeps(), folder),
    'recipe:open': (_c, folder: string) => openRecipe(recipeDeps(), folder),
    'recipe:save': (_c, workspaceId: string, overwrite: boolean) => saveRecipe(recipeDeps(), workspaceId, overwrite),

    // E10: Settings -> Automations' Test button: the command with sample event data.
    'automation:test': (_c, def: { event: AutomationEventName; command: string }) =>
      runAutomationCommand(def.command, automationEnv(sampleAutomationEvent(def.event)), 15_000),

    // E9: a pane's activity timeline.
    'activity:get': (_c, surfaceId: string) => core.activity.get(surfaceId),

    // E4: the dev server offer's Open / Dismiss.
    'ports:open-offer': (_c, workspaceId: string, port: number) => void mux.openPortOffer(workspaceId, port),
    'ports:dismiss-offer': (_c, workspaceId: string, port: number) => void mux.dismissPortOffer(workspaceId, port),

    // E14: Open Folder / Open Recent / Add Folder to Workspace (the host checks the folder exists).
    'folders:open': (_c, folder: string) => mux.openFolder(folder),
    'folders:add-to-workspace': (_c, folder: string) => mux.addFolderToWorkspace(folder),
    'folders:pin-recent': (_c, folder: string, pinned: boolean) => void mux.setRecentFolderPinned(folder, pinned),
    'folders:remove-recent': (_c, folder: string) => void mux.removeRecentFolder(folder),

    // E13: the file explorer (folders an open workspace is in only; see FileTreeService).
    'fs:list': (_c, root: string, rel: string) => core.fileTree.list(root, rel),
    'fs:create': (_c, root: string, relDir: string, name: string, kind: 'file' | 'dir') => core.fileTree.create(root, relDir, name, kind),
    'fs:rename': (_c, root: string, rel: string, newName: string) => core.fileTree.rename(root, rel, newName),
    'fs:watch': (_c, roots: string[]) => core.watchFolders(roots),
    'agents:start-here': (_c, cwd: string, agentId: string) => core.startAgentHere(cwd, agentId),

    // E2: quick reply. The pane's last lines, read only when the reply box opens (never stored).
    'pane:prompt': async (_c, surfaceId: string) => {
      const surface = mux.getSurface(surfaceId);
      if (surface?.type !== 'terminal') throw new Error('Not a terminal pane');
      const lines = promptLines(await pty.readScreen(surfaceId, 60));
      return { lines, choices: detectChoices(lines) };
    },

    // E5: search every terminal's scrollback (the host's screen models, 5000 lines each).
    'search:all': (_c, query: string, opts: SearchOptions | null) =>
      searchPanes(mux.getSnapshot(), (sid) => pty.readScreen(sid, 100000), query, opts ?? {}),

    // E1: review an agent's work (git in the workspace's folder; see reviewGit.ts).
    'review:diff': (_c, workspaceId: string) => {
      const t = reviewTarget(workspaceId);
      return reviewDiff(t.folder, t.baseBranch);
    },
    'review:commit': (_c, workspaceId: string, message: string) => reviewCommit(reviewTarget(workspaceId).folder, message),
    'review:push': (_c, workspaceId: string) => reviewPush(reviewTarget(workspaceId).folder),
    'review:open-pr': (_c, workspaceId: string) => reviewOpenPr(reviewTarget(workspaceId).folder),
    'review:discard': (_c, workspaceId: string) => reviewDiscard(reviewTarget(workspaceId).folder),

    // E0: which agents' commands are on PATH (the New Agent dialog dims the others).
    'agents:check-installed': () => {
      refreshPathFromRegistry(); // an agent installed since the last shell started
      return installedAgents(mux.getSettings().agents);
    },

    'client:focus': (conn, focused: boolean) => {
      hub.setFocused(conn, focused);
    },
  };
  return methods;
}
