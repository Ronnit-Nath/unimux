import fs from 'node:fs';
import path from 'node:path';

/**
 * B2: connect Claude Code and Codex to Unimux pane states.
 *
 * Claude Code (~/.claude/settings.json) gets three command hooks:
 *   Notification     -> unimux hook claude notification        (waiting, with its message)
 *   Stop             -> unimux hook claude stop                (done = idle)
 *   UserPromptSubmit -> unimux hook claude user-prompt-submit  (running)
 * Codex (~/.codex/config.toml) gets `notify = [...]` -> unimux hook codex <json>.
 * E0, Gemini CLI (~/.gemini/settings.json) gets three command hooks:
 *   BeforeAgent -> running, AfterAgent -> done, Notification -> waiting (with its message).
 *   Gemini CLI has no args form: `command` is one line its shell runs (see geminiCommand).
 * E0, GitHub Copilot CLI gets its own file, ~/.copilot/hooks/unimux.json ($COPILOT_HOME/hooks),
 *   in the exec form (`exec` + `args`, no shell): userPromptSubmitted -> running,
 *   agentStop -> done, notification -> waiting (or done for an idle notification).
 *
 * Hooks use the exec form (`command` + `args`): an absolute node.exe and an absolute
 * bin/unimux.js. No shell parses them, so they work whichever shell Claude Code uses for
 * hooks on Windows (Git Bash or PowerShell), and `unimux` needn't be on PATH. The `hook`
 * subcommand exits 0 at once, printing nothing, when UNIMUX_SOCKET isn't set (outside
 * Unimux).
 *
 * Every function here is pure; AgentHookInstaller does the file work (diff, backup, write).
 */

export interface HookCli {
  /**
   * Absolute path of the program that runs the CLI: node.exe from PATH, or in a packaged build
   * without Node.js, Unimux.exe (G1: it runs `<exe> <bin/unimux.js> hook ...` itself, see
   * entryMode.ts).
   */
  node: string;
  /** Absolute path of bin/unimux.js (in app.asar.unpacked in a packaged build). */
  script: string;
  /** G1: a packaged build. */
  packaged?: boolean;
}

export type HookAgent = 'claude' | 'codex' | 'gemini' | 'copilot';
export const HOOK_AGENTS: readonly HookAgent[] = ['claude', 'codex', 'gemini', 'copilot'];
export type HookAction = 'install' | 'uninstall';

const CLAUDE_EVENTS: Array<{ event: string; arg: string; matcher: boolean }> = [
  // Notification supports matchers; '' matches every notification type.
  { event: 'Notification', arg: 'notification', matcher: true },
  { event: 'Stop', arg: 'stop', matcher: false },
  { event: 'UserPromptSubmit', arg: 'user-prompt-submit', matcher: false },
];

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One of ours: `args` = [<.../unimux.js>, 'hook', 'claude', ...]. A user's own unimux hook isn't. */
function isUnimuxClaudeHook(hook: unknown): boolean {
  if (!isRecord(hook) || !Array.isArray(hook.args)) return false;
  const [script, sub, agent] = hook.args as unknown[];
  return (
    typeof script === 'string' &&
    /^unimux(\.js)?$/i.test(path.win32.basename(script)) &&
    sub === 'hook' &&
    agent === 'claude'
  );
}

export function hasClaudeHooks(settings: unknown): boolean {
  if (!isRecord(settings) || !isRecord(settings.hooks)) return false;
  return Object.values(settings.hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some((g) => isRecord(g) && Array.isArray(g.hooks) && g.hooks.some(isUnimuxClaudeHook)),
  );
}

/** Removes our hooks, and only the groups, events and `hooks` object that removing them empties. */
export function uninstallClaudeHooks(settings: Json): Json {
  if (!isRecord(settings.hooks)) return structuredClone(settings);
  const out = structuredClone(settings);
  const hooks = out.hooks as Json;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    let touched = false;
    const kept = [];
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks) || !group.hooks.some(isUnimuxClaudeHook)) {
        kept.push(group);
        continue;
      }
      touched = true;
      const rest = group.hooks.filter((h) => !isUnimuxClaudeHook(h));
      if (rest.length > 0) kept.push({ ...group, hooks: rest });
    }
    if (!touched) continue;
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

/** Adds our hooks (replacing any earlier ones of ours), keeping everything else as it is. */
export function installClaudeHooks(settings: Json, cli: HookCli): Json {
  const out = uninstallClaudeHooks(settings);
  const hooks: Json = isRecord(out.hooks) ? out.hooks : {};
  for (const { event, arg, matcher } of CLAUDE_EVENTS) {
    const group: Json = {
      ...(matcher ? { matcher: '' } : {}),
      hooks: [{ type: 'command', command: cli.node, args: [cli.script, 'hook', 'claude', arg] }],
    };
    const existing = hooks[event];
    hooks[event] = Array.isArray(existing) ? [...existing, group] : [group];
  }
  out.hooks = hooks;
  return out;
}

// ---------------------------------------------------------------------------
// Codex

export const CODEX_MARKER = '# added by Unimux: unimux hook codex';

function tomlString(s: string): string {
  // Literal strings keep Windows backslashes as they are.
  return /['\r\n]/.test(s) ? JSON.stringify(s) : `'${s}'`;
}

function topLevelLines(text: string): string[] {
  const lines = text.split('\n');
  const end = lines.findIndex((l) => /^\s*\[/.test(l));
  return end === -1 ? lines : lines.slice(0, end);
}

export function hasCodexNotify(toml: string): boolean {
  return toml.split('\n').some((l) => l.includes(CODEX_MARKER));
}

/** A top-level `notify` that isn't ours: Codex runs one notify program, so we won't replace it. */
export function userCodexNotify(toml: string): boolean {
  return topLevelLines(toml).some((l) => /^\s*notify\s*=/.test(l) && !l.includes(CODEX_MARKER));
}

export function uninstallCodexNotify(toml: string): string {
  return toml
    .split('\n')
    .filter((l) => !l.includes(CODEX_MARKER))
    .join('\n');
}

export function installCodexNotify(
  toml: string,
  cli: HookCli,
): { ok: true; text: string } | { ok: false; reason: string } {
  const base = uninstallCodexNotify(toml);
  if (userCodexNotify(base)) {
    return {
      ok: false,
      reason: 'Codex already runs a notify program (notify = ... in config.toml). Unimux won\'t replace it.',
    };
  }
  const value = [cli.node, cli.script, 'hook', 'codex'].map(tomlString).join(', ');
  // Top of the file: always before any [table], so it's a top-level key.
  return { ok: true, text: `notify = [${value}]  ${CODEX_MARKER}\n${base}` };
}

// ---------------------------------------------------------------------------
// Gemini CLI (E0)

const GEMINI_EVENTS: Array<{ event: string; arg: string }> = [
  { event: 'BeforeAgent', arg: 'before-agent' },
  { event: 'AfterAgent', arg: 'after-agent' },
  { event: 'Notification', arg: 'notification' },
];

/**
 * One command line that cmd, PowerShell and Bash all run the same way. A quoted first word is
 * a string, not a command, in PowerShell, so node.exe is named unquoted: by its full path when
 * that has no spaces, else as `node` from PATH (Gemini CLI itself runs on Node).
 */
export function geminiCommand(cli: HookCli, event: string): string {
  // G1: a packaged build's CLI wrapper is on every pane's PATH (Gemini runs in a pane, and hooks
  // do nothing outside one), and its install folder usually has a space in it.
  if (cli.packaged) return `unimux hook gemini ${event}`;
  const node = /[\s"'&|<>^%$`]/.test(cli.node) ? 'node' : cli.node;
  return `${node} "${cli.script}" hook gemini ${event}`;
}

function isUnimuxGeminiHook(hook: unknown): boolean {
  return isRecord(hook) && typeof hook.command === 'string' && /unimux(\.js)?"?\s+hook\s+gemini\b/i.test(hook.command);
}

export function hasGeminiHooks(settings: unknown): boolean {
  if (!isRecord(settings) || !isRecord(settings.hooks)) return false;
  return Object.values(settings.hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some((g) => isRecord(g) && Array.isArray(g.hooks) && g.hooks.some(isUnimuxGeminiHook)),
  );
}

/** Same shape as Claude Code's hooks: removes ours, and only what removing them empties. */
export function uninstallGeminiHooks(settings: Json): Json {
  if (!isRecord(settings.hooks)) return structuredClone(settings);
  const out = structuredClone(settings);
  const hooks = out.hooks as Json;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    let touched = false;
    const kept = [];
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks) || !group.hooks.some(isUnimuxGeminiHook)) {
        kept.push(group);
        continue;
      }
      touched = true;
      const rest = group.hooks.filter((h) => !isUnimuxGeminiHook(h));
      if (rest.length > 0) kept.push({ ...group, hooks: rest });
    }
    if (!touched) continue;
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

export function installGeminiHooks(settings: Json, cli: HookCli): Json {
  const out = uninstallGeminiHooks(settings);
  const hooks: Json = isRecord(out.hooks) ? out.hooks : {};
  for (const { event, arg } of GEMINI_EVENTS) {
    const group: Json = {
      matcher: '*',
      hooks: [{ name: 'unimux', type: 'command', command: geminiCommand(cli, arg), timeout: 5000 }],
    };
    const existing = hooks[event];
    hooks[event] = Array.isArray(existing) ? [...existing, group] : [group];
  }
  out.hooks = hooks;
  return out;
}

// ---------------------------------------------------------------------------
// GitHub Copilot CLI (E0)

const COPILOT_EVENTS: Array<{ event: string; arg: string }> = [
  { event: 'userPromptSubmitted', arg: 'user-prompt-submitted' },
  { event: 'agentStop', arg: 'agent-stop' },
  { event: 'notification', arg: 'notification' },
];

/** The whole of ~/.copilot/hooks/unimux.json: Unimux owns that file, so Disconnect deletes it. */
export function copilotHooksFile(cli: HookCli): Json {
  const hooks: Json = {};
  for (const { event, arg } of COPILOT_EVENTS) {
    hooks[event] = [{ type: 'command', exec: cli.node, args: [cli.script, 'hook', 'copilot', arg], timeoutSec: 10 }];
  }
  return { version: 1, hooks };
}

// ---------------------------------------------------------------------------
// Diff

/** Line diff (LCS): " same", "-removed", "+added". */
export function lineDiff(before: string, after: string): string {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push(`-${a[i++]}`);
    } else {
      out.push(`+${b[j++]}`);
    }
  }
  while (i < n) out.push(`-${a[i++]}`);
  while (j < m) out.push(`+${b[j++]}`);
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Files

/** The first `node` executable on PATH (the CLI is plain Node; Electron itself can't run it as-is). */
export function findNodeExecutable(env: Record<string, string | undefined> = process.env): string | null {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const names = process.platform === 'win32' ? ['node.exe'] : ['node'];
  for (const dir of (env[pathKey] ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir.replace(/^"(.*)"$/, '$1'), name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

export interface HookStatus {
  connected: boolean;
  path: string;
  /** Why connecting isn't possible (e.g. Codex already has its own notify program). */
  blocked?: string;
}

export interface HookPreview {
  path: string;
  diff: string;
  error?: string;
}

export interface HookApplyResult {
  ok: boolean;
  path: string;
  backupPath?: string;
  error?: string;
}

function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.unimux-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/** The file's text without a UTF-8 BOM (PowerShell 5 and older Notepad write one; JSON.parse rejects it). */
function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** JSON settings files Unimux merges its hooks into. */
const JSON_SETTINGS: ReadonlySet<HookAgent> = new Set(['claude', 'gemini']);

/** A config file as plan() writes it when nothing changes: JSON with 2-space indent, LF line ends. */
function normalized(agent: HookAgent, before: string | null): string {
  if (before === null || (agent !== 'codex' && !before.trim())) return '';
  if (agent !== 'codex') return `${JSON.stringify(JSON.parse(before), null, 2)}\n`;
  return before.replace(/\r\n/g, '\n');
}

const AGENT_LABELS: Record<HookAgent, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', copilot: 'Copilot CLI' };

export class AgentHookInstaller {
  private readonly home: string;
  private readonly cli: HookCli | null;
  private readonly env: Record<string, string | undefined>;
  private readonly now: () => Date;

  constructor(opts: { home: string; cli: HookCli | null; env?: Record<string, string | undefined>; now?: () => Date }) {
    this.home = opts.home;
    this.cli = opts.cli;
    this.env = opts.env ?? process.env;
    this.now = opts.now ?? (() => new Date());
  }

  pathFor(agent: HookAgent): string {
    if (agent === 'claude') return path.join(this.home, '.claude', 'settings.json');
    if (agent === 'gemini') return path.join(this.home, '.gemini', 'settings.json');
    if (agent === 'copilot') return path.join(this.env.COPILOT_HOME || path.join(this.home, '.copilot'), 'hooks', 'unimux.json');
    return path.join(this.env.CODEX_HOME || path.join(this.home, '.codex'), 'config.toml');
  }

  private connected(agent: HookAgent): boolean {
    try {
      const text = readIfExists(this.pathFor(agent));
      if (text === null) return false;
      if (agent === 'claude') return hasClaudeHooks(JSON.parse(text));
      if (agent === 'gemini') return hasGeminiHooks(JSON.parse(text));
      if (agent === 'copilot') return text.trim() !== '';
      return hasCodexNotify(text);
    } catch {
      return false;
    }
  }

  status(): Record<HookAgent, HookStatus> {
    const out = {} as Record<HookAgent, HookStatus>;
    for (const agent of HOOK_AGENTS) out[agent] = { connected: this.connected(agent), path: this.pathFor(agent) };
    if (!out.codex.connected) {
      let codexText = '';
      try {
        codexText = readIfExists(out.codex.path) ?? '';
      } catch {
        codexText = '';
      }
      if (userCodexNotify(codexText)) out.codex.blocked = 'Codex already runs its own notify program.';
    }
    return out;
  }

  /** Current text, the text after the change ('' with `remove` deletes the file), or an error. Never writes. */
  private plan(
    agent: HookAgent,
    action: HookAction,
  ): { before: string | null; after: string; remove?: boolean } | { error: string } {
    if (action === 'install' && !this.cli) {
      return { error: `Node.js wasn't found on PATH, and the ${AGENT_LABELS[agent]} hooks need it to run the unimux CLI.` };
    }
    const file = this.pathFor(agent);
    let before: string | null;
    try {
      before = readIfExists(file);
    } catch (err) {
      return { error: `Can't read ${file}: ${(err as Error).message}` };
    }
    if (agent === 'copilot') {
      if (action === 'uninstall') return { before, after: '', remove: true };
      return { before, after: `${JSON.stringify(copilotHooksFile(this.cli!), null, 2)}\n` };
    }
    if (JSON_SETTINGS.has(agent)) {
      let settings: Json = {};
      if (before !== null && before.trim() !== '') {
        try {
          const parsed = JSON.parse(before) as unknown;
          if (!isRecord(parsed)) return { error: `${file} doesn't hold a JSON object; it was left unchanged.` };
          settings = parsed;
        } catch {
          return { error: `${file} isn't valid JSON; it was left unchanged.` };
        }
      }
      const next =
        agent === 'claude'
          ? action === 'install'
            ? installClaudeHooks(settings, this.cli!)
            : uninstallClaudeHooks(settings)
          : action === 'install'
            ? installGeminiHooks(settings, this.cli!)
            : uninstallGeminiHooks(settings);
      return { before, after: `${JSON.stringify(next, null, 2)}\n` };
    }
    const text = (before ?? '').replace(/\r\n/g, '\n');
    if (action === 'uninstall') return { before, after: uninstallCodexNotify(text) };
    const res = installCodexNotify(text, this.cli!);
    return res.ok ? { before, after: res.text } : { error: res.reason };
  }

  preview(agent: HookAgent, action: HookAction): HookPreview {
    const file = this.pathFor(agent);
    const planned = this.plan(agent, action);
    if ('error' in planned) return { path: file, diff: '', error: planned.error };
    // Diff against the same formatting, so only real changes show.
    return { path: file, diff: lineDiff(normalized(agent, planned.before).trimEnd(), planned.after.trimEnd()) };
  }

  apply(agent: HookAgent, action: HookAction): HookApplyResult {
    const file = this.pathFor(agent);
    const planned = this.plan(agent, action);
    if ('error' in planned) return { ok: false, path: file, error: planned.error };
    if (planned.before === null && action === 'uninstall') return { ok: true, path: file };
    // Nothing to add or remove: don't rewrite (reformat) the user's file or back it up.
    if (!planned.remove && planned.before !== null && normalized(agent, planned.before) === planned.after) return { ok: true, path: file };
    try {
      let backupPath: string | undefined;
      // Our own Copilot file is removed, not backed up.
      if (planned.before !== null && agent !== 'copilot') {
        const stamp = this.now().toISOString().replace(/[:.]/g, '-');
        backupPath = `${file}.unimux-backup-${stamp}`;
        fs.writeFileSync(backupPath, planned.before, 'utf8');
      }
      if (planned.remove) fs.rmSync(file, { force: true });
      else writeAtomic(file, planned.after);
      return { ok: true, path: file, ...(backupPath ? { backupPath } : {}) };
    } catch (err) {
      return { ok: false, path: file, error: `Can't write ${file}: ${(err as Error).message}` };
    }
  }
}
