import { collectPanes } from './splitTree';
import type { MuxStateSnapshot, TerminalSurface } from './types';
import { paneStateCounts } from './paneStates';

type LayoutSnapshot = Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>;

/** C1 tray tooltip and menu line: "2 running, 1 waiting". */
export function trayStatus(snapshot: LayoutSnapshot): string {
  const counts = paneStateCounts(snapshot);
  return `${counts.running} running, ${counts.waiting} waiting`;
}

function terminals(snapshot: LayoutSnapshot): TerminalSurface[] {
  const out: TerminalSurface[] = [];
  for (const ws of snapshot.workspaces) {
    for (const pane of collectPanes(ws.root)) {
      for (const sid of pane.surfaceIds) {
        const s = snapshot.surfaces[sid];
        if (s?.type === 'terminal') out.push(s);
      }
    }
  }
  return out;
}

/** What would stop if the background host stopped: live agents, and commands running in a shell. */
export function backgroundWork(snapshot: LayoutSnapshot): { agents: number; commands: number } {
  let agents = 0;
  let commands = 0;
  for (const t of terminals(snapshot)) {
    if (t.lastExitCode !== undefined) continue; // the pane's process is gone
    if (t.agent && !t.agent.exit) agents++;
    else if (t.shell?.phase === 'running') commands++;
  }
  return { agents, commands };
}

export interface QuitPromptModel {
  count: number;
  keepLabel: string;
  stopLabel: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * C1 quit question: "Keep N agents running in the background" or "Stop all". Null when nothing
 * is running, so quitting doesn't ask.
 */
export function quitPromptModel(snapshot: LayoutSnapshot): QuitPromptModel | null {
  const { agents, commands } = backgroundWork(snapshot);
  if (agents + commands === 0) return null;
  const what =
    agents > 0 && commands > 0
      ? `${plural(agents, 'agent')} and ${plural(commands, 'command')}`
      : agents > 0
        ? plural(agents, 'agent')
        : plural(commands, 'command');
  return { count: agents + commands, keepLabel: `Keep ${what} running in the background`, stopLabel: 'Stop all' };
}
