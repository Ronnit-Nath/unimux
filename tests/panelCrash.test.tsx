// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import { defaultAgents } from '../src/shared/agents';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';
import { SettingsModal } from '../src/renderer/components/SettingsModal';
import { ExplorerPanel, forgetExplorerState } from '../src/renderer/components/ExplorerPanel';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

/**
 * The blank window: clicking Settings or opening the Explorer unmounted the whole app.
 * Both read `settings.agents`, which a background host started before E0 doesn't send
 * (it still has B1's `agentProcessNames`, and no `recentFolders`): the app reconnects to
 * the running host after an update or rebuild, and that host keeps its old code (C1).
 */

const ROOT = 'D:\\code\\app';
const api = {
  updateSettings: vi.fn(async () => ({})),
  setShortcutRecording: vi.fn(),
  agentHookStatus: vi.fn(async () => ({})),
  agentHookPreview: vi.fn(async () => ({ path: '', diff: '' })),
  agentHookApply: vi.fn(async () => ({ ok: true, path: '' })),
  checkAgentsInstalled: vi.fn(async () => ({ claude: true, codex: false, myagent: true })),
  pickFolder: vi.fn(async () => null),
  listFolder: vi.fn(async () => ({ entries: [{ name: 'README.md', rel: 'README.md', kind: 'file' as const }] })),
  createEntry: vi.fn(),
  renameEntry: vi.fn(),
  watchFolders: vi.fn(async () => {}),
  onFolderChanged: vi.fn(() => () => {}),
  startAgentHere: vi.fn(),
  trashItem: vi.fn(),
  revealPath: vi.fn(),
  openInEditor: vi.fn(),
  createSurfaceInPane: vi.fn(),
  logRendererError: vi.fn(),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function ws(id: string, folder: string): Workspace {
  return {
    id, title: id, color: '#fff', cwd: folder, folder,
    root: { kind: 'pane', id: `p_${id}`, surfaceIds: [`s_${id}`], activeSurfaceId: `s_${id}` },
    focusedPaneId: `p_${id}`, zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
}

/** What the current host sends: the E0 agent list with custom agents, E14's recent folders. */
function currentSnapshot(): MuxStateSnapshot {
  return {
    workspaces: [ws('app', ROOT)],
    surfaces: {},
    activeWorkspaceId: 'app',
    notifications: [],
    metadata: {},
    settings: {
      ...DEFAULT_SETTINGS,
      themeId: 'gruvbox-dark',
      agents: [
        ...defaultAgents(),
        { id: 'myagent', name: 'myagent', command: 'myagent', processNames: ['myagent'] },
        { id: 'qwen-code', name: 'Qwen Code', command: 'qwen', processNames: ['qwen'], resumeCommand: 'qwen --continue' },
      ],
      defaultFolder: 'D:\\code',
      editorCommand: 'code',
    },
    shellProfiles: [],
    socketPath: 'pipe',
    recentFolders: [
      { path: ROOT, openedAt: 2 },
      { path: 'C:\\', openedAt: 1, pinned: true },
    ],
  };
}

/** What a host started before E0/E14 sends (B1-era settings.json, no recentFolders, no Workspace.folder). */
function oldHostSnapshot(): MuxStateSnapshot {
  const old = currentSnapshot() as unknown as Record<string, unknown>;
  delete old.recentFolders;
  const settings = { ...(old.settings as Record<string, unknown>) };
  for (const k of ['agents', 'defaultFolder', 'explorerContextMenu', 'editorCommand', 'restoreScrollback']) delete settings[k];
  settings.agentProcessNames = ['claude', 'codex', 'aider', 'gemini', 'opencode', 'myagent'];
  old.settings = settings;
  old.workspaces = [{ ...ws('app', ROOT), folder: undefined }];
  return old as unknown as MuxStateSnapshot;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await flush();
}

beforeEach(() => {
  forgetExplorerState();
  useMuxStore.setState({ snapshot: null, settingsOpen: false, sidebarView: 'workspaces' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

describe.each([
  ['the current host', currentSnapshot],
  ['a host started before E0', oldHostSnapshot],
])('with the snapshot from %s', (_label, make) => {
  it('Settings renders the agent list', async () => {
    useMuxStore.getState().setSnapshot(make());
    useMuxStore.getState().setSettingsOpen(true);
    await render(<SettingsModal />);
    expect(host!.textContent).toContain('Unimux Settings');
    expect(host!.textContent).toContain('Claude Code');
    expect(host!.textContent).toContain('myagent');
  });

  it('the Explorer renders the workspace folder', async () => {
    useMuxStore.getState().setSnapshot(make());
    await render(<ExplorerPanel />);
    expect(host!.textContent).toContain('README.md');
  });
});

describe('a snapshot from an older host', () => {
  it('gets every setting it lacks from the defaults, and its agent names as the agent list', () => {
    useMuxStore.getState().setSnapshot(oldHostSnapshot());
    const s = useMuxStore.getState().snapshot!;
    expect(s.recentFolders).toEqual([]);
    expect(s.settings.editorCommand).toBe('code');
    expect(s.settings.defaultFolder).toBe('');
    expect(s.settings.themeId).toBe('gruvbox-dark');
    expect(s.settings.agents.map((a) => a.id)).toContain('myagent');
    expect(s.settings.agents.find((a) => a.id === 'claude')?.name).toBe('Claude Code');
    expect('agentProcessNames' in s.settings).toBe(false);
  });

  it("is used as is when it lacks nothing", () => {
    const snap = currentSnapshot();
    useMuxStore.getState().setSnapshot(snap);
    expect(useMuxStore.getState().snapshot!.settings).toBe(snap.settings);
  });
});
