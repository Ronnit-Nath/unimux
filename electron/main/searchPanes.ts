import { searchLines, type LineMatch, type SearchOptions } from '../../src/shared/searchAll';
import { collectPanes } from '../../src/shared/splitTree';
import type { MuxStateSnapshot } from '../../src/shared/types';

/**
 * E5: search every terminal pane's scrollback (the host's screen models) across all workspaces,
 * in layout order. Browser panes have no scrollback and are skipped.
 */

export interface PaneResult {
  workspaceId: string;
  paneId: string;
  surfaceId: string;
  matches: LineMatch[];
  total: number;
}

export async function searchPanes(
  snapshot: Pick<MuxStateSnapshot, 'workspaces' | 'surfaces'>,
  readScreen: (surfaceId: string) => Promise<string>,
  query: string,
  opts: SearchOptions,
  maxPerPane = 50,
): Promise<PaneResult[]> {
  if (!query) return [];
  const out: PaneResult[] = [];
  for (const ws of snapshot.workspaces) {
    for (const pane of collectPanes(ws.root)) {
      for (const surfaceId of pane.surfaceIds) {
        if (snapshot.surfaces[surfaceId]?.type !== 'terminal') continue;
        const text = await readScreen(surfaceId);
        const { matches, total } = searchLines(text.split('\n'), query, opts, maxPerPane);
        if (total > 0) out.push({ workspaceId: ws.id, paneId: pane.id, surfaceId, matches, total });
      }
    }
  }
  return out;
}
