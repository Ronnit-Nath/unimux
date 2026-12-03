// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { MuxStateSnapshot } from '../src/shared/types';
import type { RecipeReadResult } from '../src/shared/recipe';
import { RecipeDialog } from '../src/renderer/components/RecipeDialog';
import { openRecipePicker, saveWorkspaceRecipe } from '../src/renderer/services/recipeActions';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const PREVIEW: RecipeReadResult = {
  exists: true,
  path: 'D:\\code\\shop\\unimux.json',
  name: 'shop',
  errors: [],
  steps: [
    { kind: 'agent', tab: 'agent', text: 'claude', cwd: '.' },
    { kind: 'command', tab: 'web', text: 'npm run dev', cwd: 'web', env: ['PORT'] },
    { kind: 'browser', tab: 'Browser', text: 'http://localhost:5173' },
    { kind: 'env', tab: 'all terminals', text: 'NODE_ENV' },
  ],
};

const api = {
  pickFolder: vi.fn(async (): Promise<string | null> => 'D:\\code\\shop'),
  readRecipe: vi.fn(async (): Promise<RecipeReadResult> => PREVIEW),
  openRecipe: vi.fn(async () => ({ workspaceId: 'w2' })),
  saveRecipe: vi.fn(async (_ws: string, _overwrite: boolean): Promise<string> => 'D:\\code\\shop\\unimux.json'),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

const snap = (): MuxStateSnapshot => ({
  workspaces: [{ id: 'w', title: 'shop', color: '#fff', cwd: 'D:\\code\\shop\\web', folder: 'D:\\code\\shop', root: { kind: 'pane', id: 'p', surfaceIds: [], activeSurfaceId: '' }, focusedPaneId: 'p', zoomedPaneId: null, statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0 }],
  surfaces: {}, activeWorkspaceId: 'w', notifications: [], metadata: {}, settings: { ...DEFAULT_SETTINGS }, shellProfiles: [], socketPath: '', recentFolders: [],
});

let root: Root | null = null;
let host: HTMLDivElement;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const text = () => host.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);

beforeEach(async () => {
  vi.clearAllMocks();
  useMuxStore.setState({ snapshot: snap(), recipeDialog: null, notice: null });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<RecipeDialog />));
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe('E3: Open Recipe', () => {
  it('picks a folder (the workspace folder first) and previews what will run before anything does', async () => {
    await act(async () => openRecipePicker());
    await flush();
    expect(api.pickFolder).toHaveBeenCalledWith('D:\\code\\shop', 'Open Recipe');
    expect(api.readRecipe).toHaveBeenCalledWith('D:\\code\\shop');
    expect(text()).toContain('shop');
    expect(text()).toContain('npm run dev');
    expect(text()).toContain('claude');
    expect(text()).toContain('http://localhost:5173');
    expect(text()).toContain('NODE_ENV');
    expect(text()).toMatch(/only open recipes you trust/i);
    expect(api.openRecipe).not.toHaveBeenCalled();
    await act(async () => button('Open')!.click());
    await flush();
    expect(api.openRecipe).toHaveBeenCalledWith('D:\\code\\shop');
    expect(useMuxStore.getState().recipeDialog).toBeNull();
  });

  it("shows each error with where it is, and can't be opened", async () => {
    api.readRecipe.mockResolvedValueOnce({ ...PREVIEW, steps: [], errors: [{ path: 'layout.pane[0].command', message: 'must be a string' }] });
    await act(async () => useMuxStore.getState().setRecipeDialog({ mode: 'open', folder: 'D:\\code\\shop' }));
    await flush();
    expect(text()).toContain('layout.pane[0].command');
    expect(text()).toContain('must be a string');
    expect(button('Open')?.disabled).toBe(true);
  });

  it('says when the folder has no unimux.json', async () => {
    api.readRecipe.mockResolvedValueOnce({ exists: false, path: 'D:\\x\\unimux.json', steps: [], errors: [] });
    await act(async () => useMuxStore.getState().setRecipeDialog({ mode: 'open', folder: 'D:\\x' }));
    await flush();
    expect(text()).toContain('No unimux.json in D:\\x');
  });

  it('an error while opening is shown in the dialog', async () => {
    api.openRecipe.mockRejectedValueOnce(new Error("Error invoking remote method 'recipe:open': Error: boom"));
    await act(async () => useMuxStore.getState().setRecipeDialog({ mode: 'open', folder: 'D:\\code\\shop' }));
    await flush();
    await act(async () => button('Open')!.click());
    await flush();
    expect(text()).toContain('boom');
  });
});

describe('E3: Save Workspace as Recipe', () => {
  it('writes unimux.json and says where', async () => {
    await act(async () => saveWorkspaceRecipe());
    expect(api.saveRecipe).toHaveBeenCalledWith('w', false);
    expect(useMuxStore.getState().notice?.text).toContain('D:\\code\\shop\\unimux.json');
  });

  it('asks before replacing an existing one', async () => {
    api.saveRecipe.mockRejectedValueOnce(new Error("Error invoking remote method 'recipe:save': Error: D:\\code\\shop already has a unimux.json"));
    await act(async () => saveWorkspaceRecipe());
    await flush();
    expect(text()).toContain('already has a unimux.json');
    await act(async () => button('Replace')!.click());
    await flush();
    expect(api.saveRecipe).toHaveBeenLastCalledWith('w', true);
    expect(useMuxStore.getState().recipeDialog).toBeNull();
  });
});
