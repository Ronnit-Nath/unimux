import type { AgentDef } from './agents';
import { findAgentById } from './agents';
import { isAllowedBrowserUrl } from './urlPolicy';

/**
 * E3: workspace recipes. An optional `unimux.json` in a repo describes a workspace: its panes
 * and layout, what runs in each terminal (a command or an agent from Settings -> Agents),
 * environment variables and browser URLs. "Open Recipe" sets it up after showing what it will
 * run; "Save Workspace as Recipe" writes one from the current layout.
 *
 * The file is checked against RECIPE_SCHEMA (a JSON Schema, also in docs/unimux.schema.json so
 * editors can complete and check it). `validateAgainstSchema` implements the keywords that
 * schema uses; errors name the field (`layout.second.pane[0].command`) and what's wrong.
 */
export const RECIPE_FILE = 'unimux.json';

export interface RecipeTerminalTab {
  title?: string;
  /** Relative to the recipe's folder; must stay inside it. */
  cwd?: string;
  /** Typed into the shell at its first prompt. */
  command?: string;
  /** An agent id from Settings -> Agents; its command is typed at the first prompt. */
  agent?: string;
  env?: Record<string, string>;
  /** A shell profile id (e.g. "pwsh", "gitbash"); the default shell when left out. */
  shell?: string;
}
export interface RecipeBrowserTab {
  title?: string;
  url: string;
}
export type RecipeTab = RecipeTerminalTab | RecipeBrowserTab;
export type RecipeNode = { pane: RecipeTab[] } | { split: 'right' | 'down'; ratio?: number; first: RecipeNode; second: RecipeNode };
export interface Recipe {
  $schema?: string;
  name?: string;
  /** For every terminal in the recipe (a tab's own env adds to it). */
  env?: Record<string, string>;
  layout?: RecipeNode;
  /** A browser split on the right, after the layout. */
  browser?: string;
}

export interface RecipeError {
  path: string;
  message: string;
}

const ENV_SCHEMA = {
  type: 'object',
  description: 'Environment variables for the terminals.',
  propertyNames: {
    pattern: '^(?!UNIMUX_)[A-Za-z_][A-Za-z0-9_]{0,127}$',
    errorMessage: 'is not a usable variable name (letters, digits and _, not starting with a digit; UNIMUX_* are set by Unimux)',
  },
  additionalProperties: { type: 'string', maxLength: 32767 },
  maxProperties: 64,
};

const URL_SCHEMA = { type: 'string', pattern: '^https?://', maxLength: 8192, errorMessage: 'must be an http:// or https:// address' };

export const RECIPE_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://github.com/Ronnit-Nath/unimux/blob/main/docs/unimux.schema.json',
  title: 'Unimux workspace recipe (unimux.json)',
  type: 'object',
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    name: { type: 'string', maxLength: 200, description: 'The workspace title.' },
    env: ENV_SCHEMA,
    layout: { $ref: '#/definitions/node' },
    browser: { ...URL_SCHEMA, description: 'Opens a browser split on the right.' },
  },
  definitions: {
    node: {
      description: 'A pane (a list of tabs) or a split of two nodes.',
      oneOf: [{ $ref: '#/definitions/pane' }, { $ref: '#/definitions/split' }],
    },
    pane: {
      type: 'object',
      additionalProperties: false,
      required: ['pane'],
      properties: {
        pane: { type: 'array', minItems: 1, maxItems: 20, items: { $ref: '#/definitions/tab' } },
      },
    },
    split: {
      type: 'object',
      additionalProperties: false,
      required: ['split', 'first', 'second'],
      properties: {
        split: { enum: ['right', 'down'], description: '"right": side by side; "down": one above the other.' },
        ratio: { type: 'number', minimum: 0.1, maximum: 0.9, description: "The first node's share (default 0.5)." },
        first: { $ref: '#/definitions/node' },
        second: { $ref: '#/definitions/node' },
      },
    },
    tab: {
      description: 'A terminal, or a browser when it has a "url".',
      oneOf: [{ $ref: '#/definitions/browserTab' }, { $ref: '#/definitions/terminalTab' }],
    },
    browserTab: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: { title: { type: 'string', maxLength: 200 }, url: URL_SCHEMA },
    },
    terminalTab: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 200 },
        cwd: { type: 'string', maxLength: 1024, description: "Relative to the recipe's folder." },
        command: { type: 'string', minLength: 1, maxLength: 4096, description: 'Typed at the first prompt.' },
        agent: { type: 'string', minLength: 1, maxLength: 64, description: 'An agent id from Settings -> Agents.' },
        env: ENV_SCHEMA,
        shell: { type: 'string', maxLength: 64, description: 'A shell profile id; the default shell when left out.' },
      },
    },
  },
} as const;

// ---- A validator for the JSON Schema keywords RECIPE_SCHEMA uses ----

type Schema = Record<string, unknown>;

const typeName: Record<string, string> = { object: 'an object', array: 'a list', string: 'a string', number: 'a number', boolean: 'true or false' };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keyPath = (base: string, key: string) => (base ? `${base}.${key}` : key);

function resolveRef(root: Schema, ref: string): Schema {
  const name = ref.replace(/^#\/definitions\//, '');
  return ((root.definitions as Record<string, Schema>)[name] ?? {}) as Schema;
}

function hasType(value: unknown, type: string): boolean {
  switch (type) {
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    default:
      return typeof value === type;
  }
}

export function validateAgainstSchema(root: Schema, value: unknown, schema: Schema = root, at = '', out: RecipeError[] = []): RecipeError[] {
  if (typeof schema.$ref === 'string') return validateAgainstSchema(root, value, resolveRef(root, schema.$ref), at, out);
  const custom = typeof schema.errorMessage === 'string' ? schema.errorMessage : undefined;
  if (Array.isArray(schema.oneOf)) {
    // The branch whose required fields are there (a tab with "url" is a browser tab); errors are
    // reported against that branch, which reads better than "matches none of".
    const branches = (schema.oneOf as Schema[]).map((b) => (typeof b.$ref === 'string' ? resolveRef(root, b.$ref) : b));
    const pick = isObject(value)
      ? branches.find((b) => ((b.required as string[] | undefined) ?? []).every((k) => k in value))
      : undefined;
    if (!pick) {
      const keys = branches.flatMap((b) => (b.required as string[] | undefined)?.slice(0, 1) ?? []);
      out.push({ path: at || '(file)', message: `must be an object with ${keys.map((k) => `"${k}"`).join(' or ')}` });
      return out;
    }
    return validateAgainstSchema(root, value, pick, at, out);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    out.push({ path: at, message: `must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}` });
    return out;
  }
  if (typeof schema.type === 'string' && !hasType(value, schema.type)) {
    out.push({ path: at || '(file)', message: `must be ${typeName[schema.type] ?? schema.type}` });
    return out;
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) out.push({ path: at, message: 'must not be empty' });
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) out.push({ path: at, message: `must be at most ${schema.maxLength} characters` });
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) out.push({ path: at, message: custom ?? `must match ${schema.pattern}` });
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) out.push({ path: at, message: `must be at least ${schema.minimum}` });
    if (typeof schema.maximum === 'number' && value > schema.maximum) out.push({ path: at, message: `must be at most ${schema.maximum}` });
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      out.push({ path: at, message: `must have at least ${schema.minItems} item${schema.minItems === 1 ? '' : 's'}` });
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) out.push({ path: at, message: `must have at most ${schema.maxItems} items` });
    if (isObject(schema.items)) value.forEach((item, i) => validateAgainstSchema(root, item, schema.items as Schema, `${at}[${i}]`, out));
  }
  if (isObject(value)) {
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (!(key in value)) out.push({ path: keyPath(at, key), message: 'is required' });
    }
    if (typeof schema.maxProperties === 'number' && Object.keys(value).length > schema.maxProperties) {
      out.push({ path: at, message: `must have at most ${schema.maxProperties} entries` });
    }
    for (const [key, v] of Object.entries(value)) {
      const where = keyPath(at, key);
      const names = schema.propertyNames as Schema | undefined;
      if (names && typeof names.pattern === 'string' && !new RegExp(names.pattern).test(key)) {
        out.push({ path: where, message: (names.errorMessage as string) ?? `must match ${names.pattern}` });
        continue;
      }
      if (props[key]) validateAgainstSchema(root, v, props[key], where, out);
      else if (schema.additionalProperties === false) out.push({ path: where, message: 'is not a recipe field' });
      else if (isObject(schema.additionalProperties)) validateAgainstSchema(root, v, schema.additionalProperties as Schema, where, out);
    }
  }
  return out;
}

/** The schema's checks plus the ones it can't express. */
export function validateRecipe(value: unknown): { recipe?: Recipe; errors: RecipeError[] } {
  const errors = validateAgainstSchema(RECIPE_SCHEMA as unknown as Schema, value);
  if (errors.length === 0) {
    const r = value as Recipe;
    if (r.browser !== undefined && !isAllowedBrowserUrl(r.browser)) errors.push({ path: 'browser', message: 'must be an http:// or https:// address' });
    forEachTab(r, (tab, at) => {
      if ('url' in tab) {
        if (!isAllowedBrowserUrl(tab.url)) errors.push({ path: `${at}.url`, message: 'must be an http:// or https:// address' });
      } else if (tab.command !== undefined && tab.agent !== undefined) {
        errors.push({ path: at, message: 'has both "command" and "agent": use one' });
      }
    });
  }
  return errors.length ? { errors } : { recipe: value as Recipe, errors };
}

/** unimux.json's text as a recipe, or what's wrong with it. */
export function parseRecipe(text: string): { recipe?: Recipe; errors: RecipeError[] } {
  let value: unknown;
  try {
    // Windows editors and PowerShell 5's `Set-Content -Encoding utf8` write a byte order mark.
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    return { errors: [{ path: RECIPE_FILE, message: `isn't valid JSON: ${(err as Error).message}` }] };
  }
  return validateRecipe(value);
}

/** Every tab in layout order, with its path in the file (`layout.first.pane[0]`). */
export function forEachTab(recipe: Recipe, fn: (tab: RecipeTab, at: string) => void): void {
  const walk = (node: RecipeNode, at: string) => {
    if ('pane' in node) node.pane.forEach((tab, i) => fn(tab, `${at}.pane[${i}]`));
    else {
      walk(node.first, `${at}.first`);
      walk(node.second, `${at}.second`);
    }
  };
  if (recipe.layout) walk(recipe.layout, 'layout');
}

/** `recipe:read`: the preview of a folder's recipe, or why it can't be opened. */
export interface RecipeReadResult {
  exists: boolean;
  /** The unimux.json path. */
  path: string;
  name?: string;
  steps: RecipeStep[];
  errors: RecipeError[];
}

export interface RecipeStep {
  kind: 'command' | 'agent' | 'browser' | 'env';
  /** The tab it's in ("all terminals" for the shared env). */
  tab: string;
  /** The command typed, the address opened, or the variable names. */
  text: string;
  cwd?: string;
  /** Names of the tab's own variables. */
  env?: string[];
}

/** What opening the recipe runs and opens, for the preview the user confirms. */
export function recipeSteps(recipe: Recipe, agents: readonly AgentDef[]): RecipeStep[] {
  const steps: RecipeStep[] = [];
  forEachTab(recipe, (tab) => {
    if ('url' in tab) {
      steps.push({ kind: 'browser', tab: tab.title ?? 'Browser', text: tab.url });
      return;
    }
    const text = tab.agent ? (findAgentById(agents, tab.agent)?.command ?? tab.agent) : tab.command;
    if (!text) return;
    const step: RecipeStep = { kind: tab.agent ? 'agent' : 'command', tab: tab.title ?? text, text, cwd: tab.cwd || '.' };
    if (tab.env && Object.keys(tab.env).length) step.env = Object.keys(tab.env);
    steps.push(step);
  });
  if (recipe.browser) steps.push({ kind: 'browser', tab: 'Browser', text: recipe.browser });
  if (recipe.env && Object.keys(recipe.env).length) steps.push({ kind: 'env', tab: 'all terminals', text: Object.keys(recipe.env).join(', ') });
  return steps;
}
