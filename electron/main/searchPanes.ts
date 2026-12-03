import { Worker } from 'node:worker_threads';
import { compileSearch, findMatches, matchesFrom, type FoundMatch, type LineMatch, type SearchOptions } from '../../src/shared/searchAll';
import { collectPanes } from '../../src/shared/splitTree';
import type { MuxStateSnapshot } from '../../src/shared/types';

/**
 * E5: search every terminal pane's scrollback (the host's screen models) across all workspaces,
 * in layout order. Browser panes have no scrollback and are skipped.
 *
 * A user's regex can backtrack for minutes ((a+)+$ on a long line). Run on the host's event
 * loop it would stop every PTY, the control pipe and state updates, so regex searches run in a
 * worker thread that is terminated after `timeoutMs`; a newer search cancels one still running.
 * A plain search is an escaped literal, which can't backtrack, and runs in place.
 */

export interface PaneResult {
  workspaceId: string;
  paneId: string;
  surfaceId: string;
  matches: LineMatch[];
  total: number;
}

const DEFAULT_TIMEOUT_MS = 1500;

/** The worker's whole program: findMatches (self-contained) over every pane's lines. */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const findMatches = ${findMatches.toString()};
parentPort.postMessage(workerData.panes.map((lines) => findMatches(lines, workerData.source, workerData.flags)));
`;

let cancelRunning: (() => void) | null = null;

function findInWorker(panes: string[][], source: string, flags: string, timeoutMs: number): Promise<FoundMatch[][]> {
  cancelRunning?.();
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { panes, source, flags } });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (cancelRunning === cancel) cancelRunning = null;
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`The search took too long (over ${timeoutMs} ms): simplify the regular expression`))),
      timeoutMs,
    );
    const cancel = () => finish(() => reject(new Error('Cancelled by a newer search')));
    cancelRunning = cancel;
    worker.once('message', (found: FoundMatch[][]) => finish(() => resolve(found)));
    worker.once('error', (err) => finish(() => reject(err)));
    worker.once('exit', (code) => finish(() => reject(new Error(`The search stopped (exit ${code})`))));
  });
}

export async function searchPanes(
  snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>,
  readScreen: (surfaceId: string) => Promise<string>,
  query: string,
  opts: SearchOptions,
  limits: { maxPerPane?: number; timeoutMs?: number } = {},
): Promise<PaneResult[]> {
  if (!query) return [];
  // Checked first: an invalid regex fails at once with a clear message.
  const re = compileSearch(query, opts);
  const panes: Array<Omit<PaneResult, 'matches' | 'total'> & { lines: string[] }> = [];
  for (const ws of snapshot.workspaces) {
    for (const pane of collectPanes(ws.root)) {
      for (const surfaceId of pane.surfaceIds) {
        if (snapshot.surfaces[surfaceId]?.type !== 'terminal') continue;
        const text = await readScreen(surfaceId);
        panes.push({ workspaceId: ws.id, paneId: pane.id, surfaceId, lines: text.split('\n') });
      }
    }
  }
  const found = opts.regex
    ? await findInWorker(
        panes.map((p) => p.lines),
        re.source,
        re.flags,
        limits.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      )
    : panes.map((p) => findMatches(p.lines, re.source, re.flags));
  const out: PaneResult[] = [];
  panes.forEach((p, i) => {
    const { matches, total } = matchesFrom(p.lines, found[i], limits.maxPerPane ?? 50);
    if (total > 0) out.push({ workspaceId: p.workspaceId, paneId: p.paneId, surfaceId: p.surfaceId, matches, total });
  });
  return out;
}
