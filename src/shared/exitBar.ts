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
  /**
   * 'process': the pane's own process (its shell) exited. 'agent': an agent exited in the shell.
   * 'restored' (C2): an agent was running here when Unimux last closed; offer to resume it.
   */
  kind: 'process' | 'agent' | 'restored';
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
  if (!exit) {
    const restored = surface.restoredAgent;
    // Gone once the agent runs again.
    if (!restored || surface.agent) return null;
    return {
      kind: 'restored',
      label: `${restored.agentName} was running here when Unimux closed`,
      canRestart: true,
      resumeCommand: resumeCommandFor(restored.agentName),
    };
  }
  return {
    kind: 'agent',
    code: exit.code,
    label: `${agentName ?? 'Agent'} exited${exit.code !== undefined ? ` with code ${exit.code}` : ''}`,
    canRestart: Boolean(agentName),
    resumeCommand,
  };
}
