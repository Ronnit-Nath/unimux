import { findPane } from '@shared/splitTree';
import { terminalRegistry } from './terminalRegistry';
import { useMuxStore } from '@renderer/store/useMuxStore';

/**
 * E12: F6 / Shift+F6 move the keyboard between the window's regions (Tab inside a terminal
 * belongs to the shell). Each region's root has `data-region`.
 */
export const REGIONS = ['titlebar', 'sidebar', 'panes', 'statusbar'] as const;
export type Region = (typeof REGIONS)[number];

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

function focusRegion(region: Region, el: HTMLElement): boolean {
  if (region === 'panes') {
    const snap = useMuxStore.getState().snapshot;
    const ws = snap?.workspaces.find((w) => w.id === snap.activeWorkspaceId);
    const pane = ws ? findPane(ws.root, ws.zoomedPaneId ?? ws.focusedPaneId) : null;
    if (pane && snap?.surfaces[pane.activeSurfaceId]?.type === 'terminal') {
      terminalRegistry.focus(pane.activeSurfaceId);
      if (el.contains(document.activeElement)) return true;
    }
  }
  // The selected item first (the active workspace, the active tab), else the first focusable one.
  const visible = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null || x.getClientRects().length > 0 || x.closest('[data-region]') === el);
  const target =
    visible.find((x) => x.getAttribute('aria-current') === 'true') ??
    visible.find((x) => x.getAttribute('aria-selected') === 'true') ??
    visible[0];
  // A region with nothing to press (the status bar with every count at 0) takes the focus itself.
  const goal = target ?? (el.hasAttribute('tabindex') ? el : null);
  if (!goal) return false;
  goal.focus();
  return document.activeElement === goal;
}

/** Focuses the next (1) or previous (-1) region that can take the focus; returns its name. */
export function cycleRegion(step: 1 | -1): Region | null {
  const present = REGIONS.map((r) => [r, document.querySelector<HTMLElement>(`[data-region="${r}"]`)] as const).filter(([, el]) => el);
  if (!present.length) return null;
  const current = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-region]')?.dataset.region;
  let i = present.findIndex(([r]) => r === current);
  for (let n = 0; n < present.length; n++) {
    i = (i + step + present.length) % present.length;
    const [region, el] = present[i];
    if (focusRegion(region, el!)) return region;
  }
  return null;
}
