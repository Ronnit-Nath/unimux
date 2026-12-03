import { collectPanes, findPane } from '@shared/splitTree';
import { resolveSnippet, snippetText, type SnippetDef } from '@shared/snippets';
import { explorerRoot } from '@shared/fileTree';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E8: where a snippet goes: every pane chosen for broadcast input (E7) while there's a choice,
 * else the focused pane. Terminal panes only.
 */
export function snippetTargets(): string[] {
  const { snapshot, broadcast } = useMuxStore.getState();
  if (!snapshot) return [];
  if (broadcast && broadcast.surfaceIds.length) return broadcast.surfaceIds.filter((id) => snapshot.surfaces[id]?.type === 'terminal');
  const ws = snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
  const pane = ws ? findPane(ws.root, ws.focusedPaneId) : null;
  return pane && snapshot.surfaces[pane.activeSurfaceId]?.type === 'terminal' ? [pane.activeSurfaceId] : [];
}

/**
 * Types the snippet into each target with that pane's own {branch}/{cwd}/{folder}/{workspace}.
 * Written straight to each PTY (never through broadcast routing, which would repeat it). A pane
 * that has no value for a variable the snippet uses gets nothing; a notice says which.
 */
export function sendSnippet(snippet: SnippetDef, targets = snippetTargets()): void {
  const store = useMuxStore.getState();
  const snap = store.snapshot;
  if (!snap) return;
  if (targets.length === 0) {
    store.showNotice(`"${snippet.name}" needs a terminal pane: focus one first.`);
    return;
  }
  const skipped: string[] = [];
  for (const sid of targets) {
    const surface = snap.surfaces[sid];
    if (surface?.type !== 'terminal') continue;
    const ws = snap.workspaces.find((w) => collectPanes(w.root).some((p) => p.surfaceIds.includes(sid)));
    const { text, missing } = resolveSnippet(snippet.text, {
      cwd: surface.cwd,
      branch: ws ? snap.metadata[ws.id]?.git?.branch : undefined,
      folder: ws ? explorerRoot(ws) : undefined,
      workspace: ws ? (ws.customTitle ?? ws.title) : undefined,
    });
    if (missing.length) {
      skipped.push(`no ${missing.map((m) => `{${m}}`).join(', ')} in ${surface.customTitle ?? surface.title}`);
      continue;
    }
    window.unimux.ptyWrite(sid, snippetText(text));
  }
  if (skipped.length) {
    const where = skipped.length === targets.length ? "wasn't sent" : "wasn't sent to every pane";
    store.showNotice(`"${snippet.name}" ${where}: ${skipped.join('; ')}.`);
  }
}
