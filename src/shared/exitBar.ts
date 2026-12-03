import { DEFAULT_AGENTS, findAgentByName, type AgentDef } from './agents';
import type { TerminalSurface } from './types';

/**
 * Resume commands (B4) come from the agent list (E0, `settings.agents`); agents without one
 * get Restart only.
 */
export function resumeCommandFor(agentName: string | undefined, agents: readonly AgentDef[] = DEFAULT_AGENTS): string | undefined {
  return findAgentByName(agents, agentName)?.resumeCommand;
}

/** What Restart / Start types: the agent's command from the list, else the detected name. */
export function startCommandFor(agentName: string | undefined, agents: readonly AgentDef[] = DEFAULT_AGENTS): string | undefined {
  return findAgentByName(agents, agentName)?.command ?? agentName;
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
export function exitBarModel(surface: TerminalSurface, agents: readonly AgentDef[] = DEFAULT_AGENTS): ExitBarModel | null {
  const agentName = surface.agent?.agentName;
  const display = (name: string) => findAgentByName(agents, name)?.name ?? name;
  const resumeCommand = resumeCommandFor(agentName, agents);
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
      label: `${display(restored.agentName)} was running here when Unimux closed`,
      canRestart: true,
      resumeCommand: resumeCommandFor(restored.agentName, agents),
    };
  }
  return {
    kind: 'agent',
    code: exit.code,
    label: `${agentName ? display(agentName) : 'Agent'} exited${exit.code !== undefined ? ` with code ${exit.code}` : ''}`,
    canRestart: Boolean(agentName),
    resumeCommand,
  };
}
