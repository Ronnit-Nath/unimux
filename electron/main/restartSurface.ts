import { exitBarModel, startCommandFor } from '../../src/shared/exitBar';
import type { AgentStatus, AppSettings, Surface, TerminalSurface } from '../../src/shared/types';

export interface RestartDeps {
  mux: {
    getSurface(surfaceId: string): Surface | undefined;
    /** E0: the agent list (resume and start commands). */
    getSettings(): Pick<AppSettings, 'agents'>;
    setSurfaceAgent(surfaceId: string, agent: AgentStatus | undefined): void;
    updateSurface(surfaceId: string, patch: Partial<TerminalSurface>): void;
  };
  pty: {
    isRunning(surfaceId: string): boolean;
    kill(surfaceId: string): void;
    write(surfaceId: string, data: string): boolean;
    /** Resolves when the (new) shell first reaches its prompt, or after a timeout. */
    waitForPrompt(surfaceId: string): Promise<void>;
  };
  /** Drop the pane-state detector's memory of this pane (a new shell starts fresh). */
  forgetState(surfaceId: string): void;
  /** Tell the renderer the PTY was replaced (it clears the terminal and re-attaches). */
  notifyReset(surfaceId: string): void;
}

/**
 * B4 exit bar actions.
 *  - The pane's process exited: start a new shell in the same pane (main spawns it as soon as
 *    the surface has no exit code: wireSurfacesToPtys). Resume then types the agent's resume
 *    command once the shell is at its prompt.
 *  - An agent exited in a live shell: type the agent's name (Restart) or its resume command
 *    (Resume) into that shell.
 *  - C2, an agent was running here before Unimux restarted: Resume / Start type its resume
 *    command / name into the pane's new shell once it's at its prompt; Dismiss drops the offer.
 */
export async function restartSurface(
  deps: RestartDeps,
  surfaceId: string,
  mode: 'restart' | 'resume' | 'dismiss',
): Promise<void> {
  const surface = deps.mux.getSurface(surfaceId);
  if (!surface || surface.type !== 'terminal') throw new Error(`Not a terminal pane: ${surfaceId}`);
  const agents = deps.mux.getSettings().agents;
  const model = exitBarModel(surface, agents);
  if (!model) return;
  if (model.kind === 'restored') {
    const command = mode === 'resume' ? model.resumeCommand : startCommandFor(surface.restoredAgent!.agentName, agents);
    if (mode === 'dismiss') {
      deps.mux.updateSurface(surfaceId, { restoredAgent: undefined });
      return;
    }
    if (!command) throw new Error('No resume command is known for this agent');
    // Typed only at the shell's prompt, never into a program the user started meanwhile. Without
    // shell integration the phase stays unknown and the command is typed after the wait.
    const phase = () => {
      const s = deps.mux.getSurface(surfaceId);
      return s?.type === 'terminal' ? s.shell?.phase : undefined;
    };
    const busy = 'A command is running in this pane: try again once it has finished';
    if (phase() === 'running') throw new Error(busy);
    if (phase() !== 'prompt') await deps.pty.waitForPrompt(surfaceId);
    if (phase() === 'running') throw new Error(busy);
    if (!deps.pty.write(surfaceId, `${command}\r`)) throw new Error("This pane's shell isn't running");
    // Cleared only once it ran, so a failure leaves the offer to try again.
    deps.mux.updateSurface(surfaceId, { restoredAgent: undefined });
    return;
  }
  if (mode === 'dismiss') return;
  if (mode === 'resume' && !model.resumeCommand) {
    throw new Error('No resume command is known for this agent');
  }

  if (model.kind === 'process' || !deps.pty.isRunning(surfaceId)) {
    const resume = mode === 'resume' ? model.resumeCommand : undefined;
    deps.pty.kill(surfaceId);
    deps.forgetState(surfaceId);
    deps.mux.setSurfaceAgent(surfaceId, undefined);
    deps.mux.updateSurface(surfaceId, { lastExitCode: undefined });
    deps.notifyReset(surfaceId);
    if (resume) {
      await deps.pty.waitForPrompt(surfaceId);
      deps.pty.write(surfaceId, `${resume}\r`);
    }
    return;
  }

  const command =
    mode === 'resume' ? model.resumeCommand : model.canRestart ? startCommandFor(surface.agent?.agentName, agents) : undefined;
  if (!command) throw new Error('Nothing to restart: the agent is unknown');
  deps.pty.write(surfaceId, `${command}\r`);
}
