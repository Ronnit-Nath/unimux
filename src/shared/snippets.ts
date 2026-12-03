/**
 * E8: snippets: saved commands and prompts (Settings -> Snippets), run from the palette into the
 * focused pane or every pane chosen for broadcast (E7). `{branch}`, `{cwd}`, `{folder}` and
 * `{workspace}` are filled in per pane; other braces are left as typed.
 */
export interface SnippetDef {
  id: string;
  name: string;
  text: string;
}

export const MAX_SNIPPETS = 50;
const MAX_TEXT = 8000;

export const DEFAULT_SNIPPETS: SnippetDef[] = [
  { id: 'run-tests', name: 'Run tests', text: 'npm test' },
  { id: 'git-status', name: 'Git status', text: 'git status' },
  {
    id: 'review-diff',
    name: 'Review this diff',
    text: 'Review the uncommitted changes on branch {branch} in {folder}: list bugs, risky changes and missing tests before anything else.',
  },
];

export const SNIPPET_VARIABLES = ['branch', 'cwd', 'folder', 'workspace'] as const;
export type SnippetVariable = (typeof SNIPPET_VARIABLES)[number];

export function snippetIdFor(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'snippet';
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** Settings' snippet list, from settings.json or the renderer: bad entries dropped, ids unique. */
export function sanitizeSnippets(value: unknown): SnippetDef[] | null {
  if (!Array.isArray(value)) return null;
  const out: SnippetDef[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const v = item as Record<string, unknown>;
    if (typeof v.id !== 'string' || !/^[\w-]{1,64}$/.test(v.id) || out.some((s) => s.id === v.id)) continue;
    if (typeof v.text !== 'string' || !v.text.trim() || v.text.length > MAX_TEXT) continue;
    const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 80) : v.text.trim().split(/\r?\n/)[0].slice(0, 80);
    out.push({ id: v.id, name, text: v.text });
    if (out.length >= MAX_SNIPPETS) break;
  }
  return out;
}

/** Fills the variables a pane has; `missing` names the ones it used but the pane has no value for. */
export function resolveSnippet(text: string, values: Partial<Record<SnippetVariable, string>>): { text: string; missing: SnippetVariable[] } {
  const missing: SnippetVariable[] = [];
  const out = text.replace(/\{(branch|cwd|folder|workspace)\}/g, (_m, name: SnippetVariable) => {
    const v = values[name];
    if (v) return v;
    if (!missing.includes(name)) missing.push(name);
    return `{${name}}`;
  });
  return { text: out, missing };
}

/**
 * What the terminal is sent: one line is typed and Entered (CR: PSReadLine reads LF as a new
 * line); several lines are pasted as one block (bracketed paste), then Entered, so neither a
 * shell nor an agent runs them line by line.
 */
export function snippetText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!lines.includes('\n')) return `${lines}\r`;
  return `\x1b[200~${lines.replace(/\n/g, '\r')}\x1b[201~\r`;
}
