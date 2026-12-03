import type { FocusDirection, LayoutNode, PaneNode, SplitDirection, SplitNode, SplitOrientation } from './types';

let counter = 0;
export function createId(prefix: string): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createPaneNode(surfaceIds: string[], activeSurfaceId?: string, id?: string): PaneNode {
  return {
    kind: 'pane',
    id: id ?? createId('pane'),
    surfaceIds: [...surfaceIds],
    activeSurfaceId: activeSurfaceId ?? surfaceIds[0],
  };
}

export function findPane(root: LayoutNode, paneId: string): PaneNode | null {
  if (root.kind === 'pane') {
    return root.id === paneId ? root : null;
  }
  return findPane(root.first, paneId) ?? findPane(root.second, paneId);
}

export function findPaneBySurfaceId(root: LayoutNode, surfaceId: string): PaneNode | null {
  if (root.kind === 'pane') {
    return root.surfaceIds.includes(surfaceId) ? root : null;
  }
  return findPaneBySurfaceId(root.first, surfaceId) ?? findPaneBySurfaceId(root.second, surfaceId);
}

export function collectPanes(root: LayoutNode): PaneNode[] {
  if (root.kind === 'pane') {
    return [root];
  }
  return [...collectPanes(root.first), ...collectPanes(root.second)];
}

export function collectSurfaceIds(root: LayoutNode): string[] {
  return collectPanes(root).flatMap((p) => p.surfaceIds);
}

export function splitPane(
  root: LayoutNode,
  targetPaneId: string,
  orientation: SplitOrientation,
  newSurfaceId: string,
  newPaneId?: string,
): { root: LayoutNode; newPane: PaneNode } | null {
  const newPane = createPaneNode([newSurfaceId], newSurfaceId, newPaneId);
  const direction: SplitDirection = orientation === 'left' || orientation === 'right' ? 'horizontal' : 'vertical';
  const putNewFirst = orientation === 'left' || orientation === 'up';

  let didSplit = false;
  const transform = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'pane') {
      if (node.id !== targetPaneId) return node;
      didSplit = true;
      return {
        kind: 'split',
        id: createId('split'),
        direction,
        ratio: 0.5,
        first: putNewFirst ? newPane : node,
        second: putNewFirst ? node : newPane,
      };
    }
    const nextFirst = transform(node.first);
    if (didSplit) {
      return { ...node, first: nextFirst };
    }
    const nextSecond = transform(node.second);
    if (didSplit) {
      return { ...node, second: nextSecond };
    }
    return node;
  };

  const nextRoot = transform(root);
  return didSplit ? { root: nextRoot, newPane } : null;
}

export function updateSplitRatio(root: LayoutNode, splitId: string, ratio: number): LayoutNode {
  const clamped = Math.min(0.88, Math.max(0.12, ratio));
  if (root.kind === 'pane') return root;
  if (root.id === splitId) {
    return { ...root, ratio: clamped };
  }
  const nextFirst = updateSplitRatio(root.first, splitId, clamped);
  if (nextFirst !== root.first) return { ...root, first: nextFirst };
  const nextSecond = updateSplitRatio(root.second, splitId, clamped);
  if (nextSecond !== root.second) return { ...root, second: nextSecond };
  return root;
}

export function equalizeSplits(root: LayoutNode): LayoutNode {
  if (root.kind === 'pane') return root;
  return {
    ...root,
    ratio: 0.5,
    first: equalizeSplits(root.first),
    second: equalizeSplits(root.second),
  };
}

export function addSurfaceToPane(
  root: LayoutNode,
  paneId: string,
  surfaceId: string,
  activate = true,
  index?: number,
): LayoutNode {
  if (root.kind === 'pane') {
    if (root.id !== paneId) return root;
    const nextIds = [...root.surfaceIds];
    if (typeof index === 'number' && index >= 0 && index <= nextIds.length) {
      nextIds.splice(index, 0, surfaceId);
    } else {
      nextIds.push(surfaceId);
    }
    return {
      ...root,
      surfaceIds: nextIds,
      activeSurfaceId: activate ? surfaceId : root.activeSurfaceId,
    };
  }
  const first = addSurfaceToPane(root.first, paneId, surfaceId, activate, index);
  if (first !== root.first) return { ...root, first };
  const second = addSurfaceToPane(root.second, paneId, surfaceId, activate, index);
  if (second !== root.second) return { ...root, second };
  return root;
}

export function setActiveSurfaceInPane(root: LayoutNode, paneId: string, surfaceId: string): LayoutNode {
  if (root.kind === 'pane') {
    if (root.id !== paneId || !root.surfaceIds.includes(surfaceId)) return root;
    return { ...root, activeSurfaceId: surfaceId };
  }
  const first = setActiveSurfaceInPane(root.first, paneId, surfaceId);
  if (first !== root.first) return { ...root, first };
  const second = setActiveSurfaceInPane(root.second, paneId, surfaceId);
  if (second !== root.second) return { ...root, second };
  return root;
}

export function removeSurfaceFromTree(
  root: LayoutNode,
  surfaceId: string,
): { root: LayoutNode | null; removedFromPaneId: string | null; fallbackPaneId: string | null } {
  let removedFromPaneId: string | null = null;

  const transform = (node: LayoutNode): LayoutNode | null => {
    if (node.kind === 'pane') {
      const idx = node.surfaceIds.indexOf(surfaceId);
      if (idx === -1) return node;
      removedFromPaneId = node.id;
      const remaining = node.surfaceIds.filter((id) => id !== surfaceId);
      if (remaining.length === 0) {
        return null;
      }
      const nextActive =
        node.activeSurfaceId === surfaceId
          ? remaining[Math.min(idx, remaining.length - 1)]
          : node.activeSurfaceId;
      return {
        ...node,
        surfaceIds: remaining,
        activeSurfaceId: nextActive,
      };
    }

    const nextFirst = transform(node.first);
    if (removedFromPaneId) {
      return nextFirst === null ? node.second : { ...node, first: nextFirst };
    }
    const nextSecond = transform(node.second);
    if (removedFromPaneId) {
      return nextSecond === null ? node.first : { ...node, second: nextSecond };
    }
    return node;
  };

  const nextRoot = transform(root);
  if (!removedFromPaneId) {
    return { root, removedFromPaneId: null, fallbackPaneId: null };
  }
  const fallbackPaneId = nextRoot ? (findPane(nextRoot, removedFromPaneId)?.id ?? collectPanes(nextRoot)[0]?.id ?? null) : null;
  return { root: nextRoot, removedFromPaneId, fallbackPaneId };
}

export function removePaneFromTree(
  root: LayoutNode,
  paneId: string,
): { root: LayoutNode | null; fallbackPaneId: string | null } {
  let removed = false;
  const transform = (node: LayoutNode): LayoutNode | null => {
    if (node.kind === 'pane') {
      if (node.id === paneId) {
        removed = true;
        return null;
      }
      return node;
    }
    const nextFirst = transform(node.first);
    if (removed) {
      return nextFirst === null ? node.second : { ...node, first: nextFirst };
    }
    const nextSecond = transform(node.second);
    if (removed) {
      return nextSecond === null ? node.first : { ...node, second: nextSecond };
    }
    return node;
  };

  const nextRoot = transform(root);
  const fallbackPaneId = nextRoot ? collectPanes(nextRoot)[0]?.id ?? null : null;
  return { root: nextRoot, fallbackPaneId };
}

export function swapPanesInTree(root: LayoutNode, paneAId: string, paneBId: string): LayoutNode {
  if (paneAId === paneBId) return root;
  const paneA = findPane(root, paneAId);
  const paneB = findPane(root, paneBId);
  if (!paneA || !paneB) return root;

  const replace = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'pane') {
      if (node.id === paneAId) return paneB;
      if (node.id === paneBId) return paneA;
      return node;
    }
    return { ...node, first: replace(node.first), second: replace(node.second) };
  };
  return replace(root);
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function computePaneRects(root: LayoutNode, bounds: Rect = { x: 0, y: 0, w: 1, h: 1 }): Map<string, Rect> {
  const result = new Map<string, Rect>();
  const walk = (node: LayoutNode, rect: Rect) => {
    if (node.kind === 'pane') {
      result.set(node.id, rect);
      return;
    }
    if (node.direction === 'horizontal') {
      const w1 = rect.w * node.ratio;
      walk(node.first, { x: rect.x, y: rect.y, w: w1, h: rect.h });
      walk(node.second, { x: rect.x + w1, y: rect.y, w: rect.w - w1, h: rect.h });
    } else {
      const h1 = rect.h * node.ratio;
      walk(node.first, { x: rect.x, y: rect.y, w: rect.w, h: h1 });
      walk(node.second, { x: rect.x, y: rect.y + h1, w: rect.w, h: rect.h - h1 });
    }
  };
  walk(root, bounds);
  return result;
}

/**
 * Spatial navigation between panes using normalized bounding rectangles.
 */
export function findAdjacentPane(root: LayoutNode, currentPaneId: string, direction: FocusDirection): string | null {
  const rects = computePaneRects(root);
  const current = rects.get(currentPaneId);
  if (!current) return null;

  const cx = current.x + current.w / 2;
  const cy = current.y + current.h / 2;
  const EPS = 1e-5;

  let bestId: string | null = null;
  let bestScore = Infinity;

  for (const [paneId, rect] of rects.entries()) {
    if (paneId === currentPaneId) continue;
    const rx = rect.x + rect.w / 2;
    const ry = rect.y + rect.h / 2;

    let valid = false;
    let primaryDist = 0;
    let overlap = 0;

    if (direction === 'left') {
      valid = rect.x + rect.w <= current.x + EPS || rx < cx - EPS;
      primaryDist = Math.max(0, current.x - (rect.x + rect.w));
      overlap = Math.max(0, Math.min(current.y + current.h, rect.y + rect.h) - Math.max(current.y, rect.y));
    } else if (direction === 'right') {
      valid = rect.x >= current.x + current.w - EPS || rx > cx + EPS;
      primaryDist = Math.max(0, rect.x - (current.x + current.w));
      overlap = Math.max(0, Math.min(current.y + current.h, rect.y + rect.h) - Math.max(current.y, rect.y));
    } else if (direction === 'up') {
      valid = rect.y + rect.h <= current.y + EPS || ry < cy - EPS;
      primaryDist = Math.max(0, current.y - (rect.y + rect.h));
      overlap = Math.max(0, Math.min(current.x + current.w, rect.x + rect.w) - Math.max(current.x, rect.x));
    } else if (direction === 'down') {
      valid = rect.y >= current.y + current.h - EPS || ry > cy + EPS;
      primaryDist = Math.max(0, rect.y - (current.y + current.h));
      overlap = Math.max(0, Math.min(current.x + current.w, rect.x + rect.w) - Math.max(current.x, rect.x));
    }

    if (!valid) continue;

    const secondaryDist =
      direction === 'left' || direction === 'right' ? Math.abs(cy - ry) : Math.abs(cx - rx);
    // Strongly prefer panes that overlap along the perpendicular axis and sit directly adjacent.
    const score = primaryDist * 100 + (overlap > 0 ? 0 : 10) + secondaryDist;
    if (score < bestScore) {
      bestScore = score;
      bestId = paneId;
    }
  }

  return bestId;
}

export function cyclePaneFocus(root: LayoutNode, currentPaneId: string, step: 1 | -1): string | null {
  const panes = collectPanes(root);
  if (panes.length === 0) return null;
  const idx = panes.findIndex((p) => p.id === currentPaneId);
  if (idx === -1) return panes[0].id;
  const nextIdx = (idx + step + panes.length) % panes.length;
  return panes[nextIdx].id;
}

/**
 * E11: Alt+Shift+Arrows. Moves the divider beside the pane toward `direction` by `step`: the
 * one on that side of the pane when there is one, else the nearest one of that orientation.
 * Null when no divider runs that way.
 */
export function resizePaneInTree(root: LayoutNode, paneId: string, direction: FocusDirection, step = 0.05): LayoutNode | null {
  const want: SplitDirection = direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical';
  const towardSecond = direction === 'right' || direction === 'down';
  const path: { split: SplitNode; inFirst: boolean }[] = [];
  const find = (node: LayoutNode): boolean => {
    if (node.kind === 'pane') return node.id === paneId;
    if (find(node.first)) {
      path.push({ split: node, inFirst: true });
      return true;
    }
    if (find(node.second)) {
      path.push({ split: node, inFirst: false });
      return true;
    }
    return false;
  };
  if (!find(root)) return null;
  // path is innermost first.
  const candidates = path.filter((p) => p.split.direction === want);
  const pick = candidates.find((p) => p.inFirst === towardSecond) ?? candidates[0];
  if (!pick) return null;
  const ratio = Math.min(0.88, Math.max(0.12, pick.split.ratio + (towardSecond ? step : -step)));
  return updateSplitRatio(root, pick.split.id, Math.round(ratio * 1000) / 1000);
}

/** E11: puts an existing pane (with its tabs) next to another, like a split. */
export function insertPaneBeside(root: LayoutNode, targetPaneId: string, orientation: SplitOrientation, pane: PaneNode): LayoutNode | null {
  const direction: SplitDirection = orientation === 'left' || orientation === 'right' ? 'horizontal' : 'vertical';
  const putFirst = orientation === 'left' || orientation === 'up';
  let done = false;
  const transform = (node: LayoutNode): LayoutNode => {
    if (done) return node;
    if (node.kind === 'pane') {
      if (node.id !== targetPaneId) return node;
      done = true;
      return { kind: 'split', id: createId('split'), direction, ratio: 0.5, first: putFirst ? pane : node, second: putFirst ? node : pane };
    }
    const first = transform(node.first);
    const second = transform(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  const next = transform(root);
  return done ? next : null;
}

/** E11: changes one pane's own fields (name, pinned). */
export function updatePaneInTree(root: LayoutNode, paneId: string, patch: Partial<Pick<PaneNode, 'customTitle' | 'pinned'>>): LayoutNode {
  if (root.kind === 'pane') {
    if (root.id !== paneId) return root;
    const next: PaneNode = { ...root, ...patch };
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined) delete next[k];
    return next;
  }
  const first = updatePaneInTree(root.first, paneId, patch);
  const second = updatePaneInTree(root.second, paneId, patch);
  return first === root.first && second === root.second ? root : { ...root, first, second };
}
