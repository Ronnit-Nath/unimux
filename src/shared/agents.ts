/**
 * E0: the one list of agent CLIs. Pane-state detection (B1), the exit bar's Resume / Restart
 * (B4, C2), the New Agent dialog (D1) and the fleet view (D2) all read `settings.agents`.
 * Pure: bundled into the renderer and compiled into the host.
 */

export interface AgentDef {
  /** Stable key: saved in worktree workspaces and sent by the New Agent dialog. */
  id: string;
  /** Shown in the UI ("Claude Code"). */
  name: string;
  /** Typed into a shell to start it ("claude"). Its first word is also detected. */
  command: string;
  /**
   * Program names that make a terminal this agent's pane, lowercase without ".exe". npm
   * installs run as node.exe; those are found by the command PowerShell's integration sends
   * with each command start, which is matched against the same names.
   */
  processNames: string[];
  /** Typed to continue the last session (B4 Resume). */
  resumeCommand?: string;
  /** Shown when the command isn't on PATH. */
  installCommand?: string;
  /** "#rrggbb" for the agent's dot in cards and lists. */
  color?: string;
}

export const DEFAULT_AGENTS: readonly AgentDef[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    processNames: ['claude'],
    resumeCommand: 'claude --continue',
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    color: '#d97757',
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    processNames: ['codex'],
    resumeCommand: 'codex resume --last',
    installCommand: 'npm install -g @openai/codex',
    color: '#10a37f',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    processNames: ['gemini'],
    resumeCommand: 'gemini --resume latest',
    installCommand: 'npm install -g @google/gemini-cli',
    color: '#4285f4',
  },
  {
    id: 'aider',
    name: 'Aider',
    command: 'aider',
    processNames: ['aider'],
    resumeCommand: 'aider --restore-chat-history',
    installCommand: 'python -m pip install aider-install && aider-install',
    color: '#14b8a6',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    processNames: ['opencode'],
    resumeCommand: 'opencode --continue',
    installCommand: 'npm install -g opencode-ai',
    color: '#f59e0b',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    command: 'copilot',
    processNames: ['copilot'],
    resumeCommand: 'copilot --continue',
    installCommand: 'npm install -g @github/copilot',
    color: '#8957e5',
  },
];

export function defaultAgents(): AgentDef[] {
  return DEFAULT_AGENTS.map((a) => ({ ...a, processNames: [...a.processNames] }));
}

/** The "plain shell" choice of the New Agent dialog (no agent typed). Never an agent id. */
export const SHELL_AGENT_ID = 'shell';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const NAME_RE = /^[\w.@+-]{1,64}$/;
const MAX_AGENTS = 32;

export function isAgentId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v) && v !== SHELL_AGENT_ID;
}

/** Program names: lowercase, no ".exe", 1-64 word characters, at most 32. Null when not a list. */
export function sanitizeProcessNames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== 'string') continue;
    const name = v.trim().toLowerCase().replace(/\.exe$/, '');
    if (NAME_RE.test(name) && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 32);
}

/** A command typed into a shell: one line, no control characters, at most `max` characters. */
function cleanCommand(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s || s.length > max || /[\x00-\x1f\x7f]/.test(s)) return undefined;
  return s;
}

/** An id made from a name ("My Agent!" -> "my-agent"), unique among `taken`. */
export function agentIdFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .replace(/-+$/, '')
      .slice(0, 28) || 'agent';
  let id = base === SHELL_AGENT_ID ? `${base}-agent` : base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** One entry from untrusted input (settings.json, a renderer patch), or null when unusable. */
export function sanitizeAgentDef(value: unknown): AgentDef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isAgentId(v.id)) return null;
  const command = cleanCommand(v.command, 200);
  if (!command) return null;
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 64) : command;
  const processNames = sanitizeProcessNames(v.processNames) ?? [];
  const out: AgentDef = { id: v.id, name, command, processNames };
  const resume = cleanCommand(v.resumeCommand, 200);
  if (resume) out.resumeCommand = resume;
  const install = cleanCommand(v.installCommand, 300);
  if (install) out.installCommand = install;
  if (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)) out.color = v.color.toLowerCase();
  return out;
}

/** The whole list: bad entries dropped, ids unique, at most 32. Null when not a list. */
export function sanitizeAgentDefs(value: unknown): AgentDef[] | null {
  if (!Array.isArray(value)) return null;
  const out: AgentDef[] = [];
  for (const item of value) {
    const def = sanitizeAgentDef(item);
    if (def && !out.some((a) => a.id === def.id)) out.push(def);
    if (out.length >= MAX_AGENTS) break;
  }
  return out;
}

/** The program a command runs: its first word, without quotes, folder or ".exe"/".cmd". */
export function commandProgram(command: string): string {
  const m = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  const word = m ? (m[1] ?? m[2] ?? m[3]) : '';
  const base = word.split(/[\\/]/).pop() ?? '';
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/** Every name that marks a pane as an agent's: process names plus each command's program. */
export function agentDetectionNames(agents: readonly AgentDef[]): string[] {
  const out: string[] = [];
  for (const a of agents) {
    for (const n of [...a.processNames, commandProgram(a.command)]) {
      if (n && NAME_RE.test(n) && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

/** The agent a detected name ("claude", "Claude.exe") belongs to. */
export function findAgentByName(agents: readonly AgentDef[], name: string | undefined): AgentDef | undefined {
  if (!name) return undefined;
  const n = name.trim().toLowerCase().replace(/\.exe$/, '');
  return (
    agents.find((a) => a.processNames.includes(n)) ??
    agents.find((a) => commandProgram(a.command) === n) ??
    agents.find((a) => a.id === n)
  );
}

export function findAgentById(agents: readonly AgentDef[], id: string | undefined): AgentDef | undefined {
  return id ? agents.find((a) => a.id === id) : undefined;
}

/** "Claude Code" for "claude"; the detected name itself for an agent not in the list. */
export function agentDisplayName(agents: readonly AgentDef[], name: string | undefined): string | undefined {
  return findAgentByName(agents, name)?.name ?? name;
}

/**
 * Settings saved before E0 had only `agentProcessNames`. The defaults stay; every name no
 * default detects becomes a custom agent of that name, so nothing the user added is lost.
 */
export function migrateAgentProcessNames(value: unknown): AgentDef[] {
  const agents = defaultAgents();
  const names = sanitizeProcessNames(value) ?? [];
  const known = new Set(agentDetectionNames(agents));
  for (const name of names) {
    if (known.has(name)) continue;
    const id = agentIdFor(name, agents.map((a) => a.id));
    agents.push({ id, name, command: name, processNames: [name] });
    known.add(name);
  }
  return agents.slice(0, MAX_AGENTS);
}
