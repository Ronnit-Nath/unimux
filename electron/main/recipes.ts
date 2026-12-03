import fs from 'node:fs';
import path from 'node:path';
import { findAgentById, findAgentByName, type AgentDef } from '../../src/shared/agents';
import { explorerRoot, isInsideFolder } from '../../src/shared/fileTree';
import {
  RECIPE_FILE,
  RECIPE_SCHEMA,
  forEachTab,
  parseRecipe,
  recipeSteps,
  validateRecipe,
  type Recipe,
  type RecipeError,
  type RecipeNode,
  type RecipeReadResult,
  type RecipeTab,
} from '../../src/shared/recipe';
import type { LayoutNode, Surface } from '../../src/shared/types';
import type { MuxStateManager, RecipePlanNode, RecipePlanTab } from './muxState';

/**
 * E3: opening and saving workspace recipes (unimux.json), in the host. The renderer asks
 * `recipe:read` for the preview, then `recipe:open` once the user confirmed what will run.
 */

export interface RecipeDeps {
  mux: Pick<MuxStateManager, 'getSettings' | 'getWorkspace' | 'getSnapshot' | 'createWorkspaceFromPlan' | 'getShellProfiles'>;
  /** Types `command` + Enter into the surface's shell at its first prompt. */
  typeAtPrompt(surfaceId: string, command: string): Promise<void>;
  log?(message: string): void;
}


function recipePath(folder: string): string {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Pick a folder (a full path)');
  return path.join(folder, RECIPE_FILE);
}

/** The recipe in `folder` with everything that's wrong with it: the schema, plus cwd / agent / shell checks. */
function loadRecipe(folder: string, agents: readonly AgentDef[], shellIds: readonly string[]): { exists: boolean; file: string; recipe?: Recipe; errors: RecipeError[] } {
  const file = recipePath(folder);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { exists: false, file, errors: [] };
  }
  const { recipe, errors } = parseRecipe(text);
  if (!recipe) return { exists: true, file, errors };
  forEachTab(recipe, (tab, at) => {
    if ('url' in tab) return;
    if (tab.cwd !== undefined && !isInsideFolder(folder, path.resolve(folder, tab.cwd))) {
      errors.push({ path: `${at}.cwd`, message: `must stay inside ${folder}` });
    }
    if (tab.agent !== undefined && !findAgentById(agents, tab.agent)) {
      errors.push({ path: `${at}.agent`, message: `"${tab.agent}" isn't in Settings -> Agents (${agents.map((a) => a.id).join(', ')})` });
    }
    if (tab.shell !== undefined && !shellIds.includes(tab.shell)) {
      errors.push({ path: `${at}.shell`, message: `"${tab.shell}" isn't a shell profile (${shellIds.join(', ')})` });
    }
  });
  return errors.length ? { exists: true, file, errors } : { exists: true, file, recipe, errors };
}

const shellIdsOf = (deps: RecipeDeps) => deps.mux.getShellProfiles().map((p) => p.id);

/** The preview: what opening the recipe would run, or why it can't be opened. */
export function readRecipe(folder: string, agents: readonly AgentDef[], shellIds: readonly string[] = []): RecipeReadResult {
  const { exists, file, recipe, errors } = loadRecipe(folder, agents, shellIds);
  return { exists, path: file, name: recipe?.name, steps: recipe ? recipeSteps(recipe, agents) : [], errors };
}

export function readRecipeFor(deps: RecipeDeps, folder: string): RecipeReadResult {
  return readRecipe(folder, deps.mux.getSettings().agents, shellIdsOf(deps));
}

/** Sets up the recipe's workspace and types each tab's command (or agent) at its first prompt. */
export async function openRecipe(deps: RecipeDeps, folder: string): Promise<{ workspaceId: string }> {
  const agents = deps.mux.getSettings().agents;
  const { exists, file, recipe, errors } = loadRecipe(folder, agents, shellIdsOf(deps));
  if (!exists) throw new Error(`No ${RECIPE_FILE} in ${folder}`);
  if (!recipe) throw new Error(`${file} has errors:\n${errors.map((e) => `${e.path}: ${e.message}`).join('\n')}`);

  const commands: (string | undefined)[] = [];
  const planTab = (tab: RecipeTab): RecipePlanTab => {
    if ('url' in tab) {
      commands.push(undefined);
      return { type: 'browser', url: tab.url, title: tab.title };
    }
    commands.push(tab.agent ? findAgentById(agents, tab.agent)!.command : tab.command);
    const env = { ...recipe.env, ...tab.env };
    return {
      type: 'terminal',
      cwd: tab.cwd ? path.resolve(folder, tab.cwd) : folder,
      title: tab.title,
      shellProfileId: tab.shell,
      ...(Object.keys(env).length ? { env } : {}),
    };
  };
  const planNode = (node: RecipeNode): RecipePlanNode =>
    'pane' in node
      ? { pane: node.pane.map(planTab) }
      : { split: node.split === 'right' ? 'horizontal' : 'vertical', ratio: node.ratio ?? 0.5, first: planNode(node.first), second: planNode(node.second) };

  let plan: RecipePlanNode = recipe.layout ? planNode(recipe.layout) : { pane: [planTab({})] };
  if (recipe.browser) {
    commands.push(undefined);
    plan = { split: 'horizontal', ratio: 0.5, first: plan, second: { pane: [{ type: 'browser', url: recipe.browser }] } };
  }
  const { workspace, surfaceIds } = deps.mux.createWorkspaceFromPlan({ title: recipe.name, folder, plan });
  surfaceIds.forEach((sid, i) => {
    const command = commands[i];
    if (command) deps.typeAtPrompt(sid, command).catch((err) => deps.log?.(`recipe: couldn't run ${command}: ${String(err)}`));
  });
  return { workspaceId: workspace.id };
}

/** The workspace's layout as a recipe: titles, folders, env, running agents, browser URLs. */
export function recipeFromWorkspace(
  ws: { title: string; customTitle?: string; root: LayoutNode },
  surfaces: Record<string, Surface>,
  agents: readonly AgentDef[],
  folder: string,
): Recipe {
  const tab = (sid: string): RecipeTab | null => {
    const s = surfaces[sid];
    if (!s) return null;
    if (s.type === 'browser') return { ...(s.customTitle ? { title: s.customTitle } : {}), url: s.url };
    const out: RecipeTab = {};
    if (s.customTitle) out.title = s.customTitle;
    if (s.cwd && isInsideFolder(folder, s.cwd)) {
      const rel = path.relative(folder, s.cwd).split(path.sep).join('/');
      if (rel) out.cwd = rel;
    }
    // Commands typed in a shell aren't known; a running (or resumable) agent is.
    const agent = findAgentByName(agents, s.agent?.exit ? undefined : (s.agent?.agentName ?? s.restoredAgent?.agentName));
    if (agent) out.agent = agent.id;
    if (s.env && Object.keys(s.env).length) out.env = { ...s.env };
    return out;
  };
  const node = (n: LayoutNode): RecipeNode | null => {
    if (n.kind === 'pane') {
      const tabs = n.surfaceIds.map(tab).filter((t): t is RecipeTab => t !== null);
      return tabs.length ? { pane: tabs } : null;
    }
    const first = node(n.first);
    const second = node(n.second);
    if (!first || !second) return first ?? second;
    const ratio = Math.round(Math.min(0.9, Math.max(0.1, n.ratio)) * 100) / 100;
    return { split: n.direction === 'horizontal' ? 'right' : 'down', ...(ratio !== 0.5 ? { ratio } : {}), first, second };
  };
  const layout = node(ws.root);
  // Variables with the same value in every terminal become the recipe's own env.
  const terminals: { env?: Record<string, string> }[] = [];
  const collect = (n: RecipeNode): void => {
    if ('pane' in n) {
      for (const t of n.pane) if (!('url' in t)) terminals.push(t);
    } else {
      collect(n.first);
      collect(n.second);
    }
  };
  if (layout) collect(layout);
  const shared: Record<string, string> = {};
  for (const [k, v] of Object.entries(terminals[0]?.env ?? {})) if (terminals.every((t) => t.env?.[k] === v)) shared[k] = v;
  for (const t of terminals) {
    if (!t.env) continue;
    for (const k of Object.keys(shared)) delete t.env[k];
    if (!Object.keys(t.env).length) delete t.env;
  }
  return { $schema: RECIPE_SCHEMA.$id, name: ws.customTitle ?? ws.title, ...(Object.keys(shared).length ? { env: shared } : {}), ...(layout ? { layout } : {}) };
}

/** Writes the workspace's recipe into its folder; refuses to replace one unless `overwrite`. */
export function saveRecipe(deps: RecipeDeps, workspaceId: string, overwrite: boolean): string {
  const ws = deps.mux.getWorkspace(workspaceId);
  if (!ws || ws.id !== workspaceId) throw new Error('Workspace not found');
  const folder = explorerRoot(ws);
  const file = recipePath(folder);
  if (!overwrite && fs.existsSync(file)) throw new Error(`${folder} already has a ${RECIPE_FILE}`);
  const recipe = recipeFromWorkspace(ws, deps.mux.getSnapshot().surfaces, deps.mux.getSettings().agents, folder);
  const { errors } = validateRecipe(recipe);
  if (errors.length) throw new Error(`Couldn't make a valid recipe: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
  fs.writeFileSync(file, `${JSON.stringify(recipe, null, 2)}\n`);
  return file;
}
