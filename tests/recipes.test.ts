import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }));

import { defaultAgents } from '../src/shared/agents';
import { RECIPE_FILE, RECIPE_SCHEMA, parseRecipe, recipeSteps, validateRecipe } from '../src/shared/recipe';
import { collectPanes } from '../src/shared/splitTree';
import { MuxStateManager } from '../electron/main/muxState';
import { SessionStore } from '../electron/main/sessionStore';
import { buildPtyEnv } from '../electron/main/ptyManager';
import { terminalSurfaceEntries } from '../electron/main/surfaceLifecycle';
import { openRecipe, readRecipe, saveRecipe } from '../electron/main/recipes';
import type { LayoutNode, TerminalSurface } from '../src/shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-recipe-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function repo(name: string, recipe?: unknown): string {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
  if (recipe !== undefined) fs.writeFileSync(path.join(dir, RECIPE_FILE), typeof recipe === 'string' ? recipe : JSON.stringify(recipe, null, 2));
  return dir;
}
const mux = () => new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');

const FULL = {
  $schema: './node_modules/unimux/unimux.schema.json',
  name: 'shop',
  env: { NODE_ENV: 'development' },
  layout: {
    split: 'right',
    ratio: 0.6,
    first: { pane: [{ title: 'agent', agent: 'claude' }] },
    second: {
      split: 'down',
      first: { pane: [{ title: 'web', cwd: 'web', command: 'npm run dev', env: { PORT: '5173' } }, { title: 'tests', command: 'npm test -- --watch' }] },
      second: { pane: [{ url: 'http://localhost:5173' }] },
    },
  },
};

describe('E3: the recipe schema', () => {
  it('accepts a full recipe', () => {
    expect(validateRecipe(FULL).errors).toEqual([]);
  });

  it('ships as docs/unimux.schema.json for editors', () => {
    const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'unimux.schema.json'), 'utf8'));
    expect(file).toEqual(RECIPE_SCHEMA);
  });

  it('says where each error is and what is wrong', () => {
    const { errors } = validateRecipe({
      name: 5,
      colour: 'red',
      layout: { split: 'sideways', first: { pane: [] }, second: { pane: [{ command: 1 }] } },
      env: { UNIMUX_TOKEN: 'x', 'bad key': 'y' },
    });
    const text = errors.map((e) => `${e.path}: ${e.message}`);
    expect(text).toContain('name: must be a string');
    expect(text).toContain('colour: is not a recipe field');
    expect(text).toContain('layout.split: must be one of "right", "down"');
    expect(text).toContain('layout.first.pane: must have at least 1 item');
    expect(text).toContain('layout.second.pane[0].command: must be a string');
    expect(text.some((t) => t.startsWith('env.UNIMUX_TOKEN:'))).toBe(true);
    expect(text.some((t) => t.startsWith('env.bad key:'))).toBe(true);
  });

  it('a browser tab needs an http(s) address', () => {
    const { errors } = validateRecipe({ layout: { pane: [{ url: 'file:///C:/x' }] } });
    expect(errors.map((e) => e.path)).toContain('layout.pane[0].url');
  });

  it('a file saved with a UTF-8 byte order mark (PowerShell 5, older Notepad) reads fine', () => {
    expect(parseRecipe('﻿{ "name": "x" }').errors).toEqual([]);
  });

  it('broken JSON says so with the parser message', () => {
    const r = parseRecipe('{ "name": "x", }');
    expect(r.recipe).toBeUndefined();
    expect(r.errors[0].path).toBe(RECIPE_FILE);
    expect(r.errors[0].message).toMatch(/JSON/);
  });

  it('lists what opening it would run, for the preview', () => {
    const steps = recipeSteps(validateRecipe(FULL).recipe!, [{ id: 'claude', name: 'Claude Code', command: 'claude', processNames: ['claude'] }]);
    expect(steps).toEqual([
      { kind: 'agent', tab: 'agent', text: 'claude', cwd: '.' },
      { kind: 'command', tab: 'web', text: 'npm run dev', cwd: 'web', env: ['PORT'] },
      { kind: 'command', tab: 'tests', text: 'npm test -- --watch', cwd: '.' },
      { kind: 'browser', tab: 'Browser', text: 'http://localhost:5173' },
      { kind: 'env', tab: 'all terminals', text: 'NODE_ENV' },
    ]);
  });
});

describe('E3: opening a recipe', () => {
  it('builds the layout, sets env and cwd, and types each command at its prompt', async () => {
    const dir = repo('shop', FULL);
    const m = mux();
    const typed: [string, string][] = [];
    const { workspaceId } = await openRecipe({ mux: m, typeAtPrompt: async (sid, cmd) => void typed.push([sid, cmd]) }, dir);
    const snap = m.getSnapshot();
    const ws = snap.workspaces.find((w) => w.id === workspaceId)!;
    expect(snap.activeWorkspaceId).toBe(workspaceId);
    expect(ws.title).toBe('shop');
    expect(ws.folder).toBe(dir);
    const root = ws.root as Extract<LayoutNode, { kind: 'split' }>;
    expect(root.kind).toBe('split');
    expect(root.direction).toBe('horizontal');
    expect(root.ratio).toBe(0.6);
    const panes = collectPanes(ws.root);
    expect(panes.map((p) => p.surfaceIds.length)).toEqual([1, 2, 1]);
    const [agent, web, tests] = [panes[0].surfaceIds[0], ...panes[1].surfaceIds].map((id) => snap.surfaces[id] as TerminalSurface);
    expect(agent.customTitle).toBe('agent');
    expect(web.cwd).toBe(path.join(dir, 'web'));
    expect(web.env).toEqual({ NODE_ENV: 'development', PORT: '5173' });
    expect(tests.env).toEqual({ NODE_ENV: 'development' });
    const browser = snap.surfaces[panes[2].surfaceIds[0]];
    expect(browser).toMatchObject({ type: 'browser', url: 'http://localhost:5173' });
    await vi.waitFor(() => expect(typed).toHaveLength(3));
    expect(typed).toEqual(expect.arrayContaining([[agent.id, 'claude'], [web.id, 'npm run dev'], [tests.id, 'npm test -- --watch']]));
    // The host spawns each terminal with its env.
    const entry = terminalSurfaceEntries(snap).find((e) => e.surfaceId === web.id)!;
    expect(entry.env).toEqual({ NODE_ENV: 'development', PORT: '5173' });
  });

  it('a top-level browser URL opens as a split on the right', async () => {
    const m = mux();
    const { workspaceId } = await openRecipe({ mux: m, typeAtPrompt: async () => {} }, repo('b', { browser: 'https://example.com/' }));
    const ws = m.getSnapshot().workspaces.find((w) => w.id === workspaceId)!;
    const panes = collectPanes(ws.root);
    expect(panes).toHaveLength(2);
    expect(m.getSnapshot().surfaces[panes[1].surfaceIds[0]]).toMatchObject({ type: 'browser', url: 'https://example.com/' });
  });

  it('refuses a recipe with errors, a cwd outside the folder, or an agent not in Settings', async () => {
    const m = mux();
    const before = m.getSnapshot().workspaces.length;
    const deps = { mux: m, typeAtPrompt: async () => {} };
    await expect(openRecipe(deps, repo('e1', { layout: { pane: [{ command: 5 }] } }))).rejects.toThrow(/layout\.pane\[0\]\.command: must be a string/);
    await expect(openRecipe(deps, repo('e2', { layout: { pane: [{ cwd: '..\\..\\Windows' }] } }))).rejects.toThrow(/layout\.pane\[0\]\.cwd: must stay inside/);
    await expect(openRecipe(deps, repo('e3', { layout: { pane: [{ agent: 'nope' }] } }))).rejects.toThrow(/layout\.pane\[0\]\.agent: "nope" isn't in Settings/);
    await expect(openRecipe(deps, repo('e4'))).rejects.toThrow(/No unimux\.json in/);
    expect(m.getSnapshot().workspaces.length).toBe(before);
  });

  it('readRecipe gives the preview or the errors without opening anything', () => {
    expect(readRecipe(repo('r1', FULL), defaultAgents()).errors).toEqual([]);
    expect(readRecipe(repo('r2', '{'), []).errors[0].message).toMatch(/JSON/);
    expect(readRecipe(repo('r3'), []).exists).toBe(false);
  });
});

describe('E3: saving the current workspace as a recipe', () => {
  it('writes the layout, titles, folders, env, agents and browser URLs, and opens back the same', async () => {
    const dir = repo('save', FULL);
    const m = mux();
    const deps = { mux: m, typeAtPrompt: async () => {} };
    const { workspaceId } = await openRecipe(deps, dir);
    // The agent pane runs Claude Code now.
    const ws = m.getSnapshot().workspaces.find((w) => w.id === workspaceId)!;
    const agentSid = collectPanes(ws.root)[0].surfaceIds[0];
    m.setSurfaceAgent(agentSid, { state: 'running', source: 'process', agentName: 'claude', since: 1 });
    fs.rmSync(path.join(dir, RECIPE_FILE));
    const file = saveRecipe(deps, workspaceId, false);
    expect(file).toBe(path.join(dir, RECIPE_FILE));
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(validateRecipe(saved).errors).toEqual([]);
    expect(saved.$schema).toBe(RECIPE_SCHEMA.$id);
    expect(saved.layout.first.pane[0]).toEqual({ title: 'agent', agent: 'claude' });
    // Variables every terminal has go back to the top; the rest stay with their tab.
    expect(saved.env).toEqual({ NODE_ENV: 'development' });
    expect(saved.layout.second.first.pane[0]).toEqual({ title: 'web', cwd: 'web', env: { PORT: '5173' } });
    expect(saved.layout.second.second.pane[0]).toEqual({ url: 'http://localhost:5173' });
    // Commands typed in a shell aren't known: they're left out, not guessed.
    expect(saved.layout.second.first.pane[1].command).toBeUndefined();
  });

  it('never overwrites an existing unimux.json unless asked', async () => {
    const dir = repo('keep', FULL);
    const m = mux();
    const deps = { mux: m, typeAtPrompt: async () => {} };
    const { workspaceId } = await openRecipe(deps, dir);
    expect(() => saveRecipe(deps, workspaceId, false)).toThrow(/already has a unimux\.json/);
    expect(saveRecipe(deps, workspaceId, true)).toBe(path.join(dir, RECIPE_FILE));
  });
});

describe('E3: recipe env in the shell', () => {
  it('is added to the pane environment, but never replaces the UNIMUX_* ids', () => {
    const env = buildPtyEnv(
      { PATH: 'C:\\bin' },
      { socketPath: 's', binDir: 'b', workspaceId: 'w', paneId: 'p', surfaceId: 'x', token: 't', extraEnv: { NODE_ENV: 'dev', UNIMUX_SURFACE_ID: 'evil' } },
    );
    expect(env.NODE_ENV).toBe('dev');
    expect(env.UNIMUX_SURFACE_ID).toBe('x');
  });
});
