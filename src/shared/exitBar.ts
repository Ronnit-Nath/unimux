import type { TerminalSurface } from './types';

/**
 * Resume commands (B4), only for agents whose command is known to continue the last session.
 * Others get Restart only.
 */
const RESUME_COMMANDS: Record<string, string> = {
  claude: 'claude --continue',
  codex: 'codex resume --last',
  aider: 'aider --restore-chat-history',
};

export function resumeCommandFor(agentName: string | undefined): string | undefined {
  return agentName ? RESUME_COMMANDS[agentName] : undefined;
}

export interface ExitBarModel {
  /** 'process': the pane's own process (its shell) exited. 'agent': an agent exited in the shell. */
  kind: 'process' | 'agent';
  code?: number;
  label: string;
  /** Restart: a new shell ('process'), or the agent again ('agent', needs its name). */
  canRestart: boolean;
  resumeCommand?: string;
}

/** What the B4 exit bar shows for a terminal pane, or null when nothing has exited. */
export function exitBarModel(surface: TerminalSurface): ExitBarModel | null {
  const agentName = surface.agent?.agentName;
  const resumeCommand = resumeCommandFor(agentName);
  if (surface.lastExitCode !== undefined) {
    return {
      kind: 'process',
      code: surface.lastExitCode,
      label: `Process exited with code ${surface.lastExitCode}`,
      canRestart: true,
      resumeCommand,
    };
  }
  const exit = surface.agent?.exit;
  if (!exit) return null;
  return {
    kind: 'agent',
    code: exit.code,
    label: `${agentName ?? 'Agent'} exited${exit.code !== undefined ? ` with code ${exit.code}` : ''}`,
    canRestart: Boolean(agentName),
    resumeCommand,
  };
}
