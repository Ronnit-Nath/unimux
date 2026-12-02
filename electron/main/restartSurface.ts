import { exitBarModel } from '../../src/shared/exitBar';
import type { AgentStatus, Surface, TerminalSurface } from '../../src/shared/types';

export interface RestartDeps {
  mux: {
    getSurface(surfaceId: string): Surface | undefined;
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
  const model = exitBarModel(surface);
  if (!model) return;
  if (model.kind === 'restored') {
    const command = mode === 'resume' ? model.resumeCommand : surface.restoredAgent!.agentName;
    if (mode !== 'dismiss' && !command) throw new Error('No resume command is known for this agent');
    deps.mux.updateSurface(surfaceId, { restoredAgent: undefined });
    if (mode === 'dismiss') return;
    if (surface.shell?.phase !== 'prompt') await deps.pty.waitForPrompt(surfaceId);
    deps.pty.write(surfaceId, `${command}\r`);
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

  const command = mode === 'resume' ? model.resumeCommand : model.canRestart ? surface.agent?.agentName : undefined;
  if (!command) throw new Error('Nothing to restart: the agent is unknown');
  deps.pty.write(surfaceId, `${command}\r`);
}
