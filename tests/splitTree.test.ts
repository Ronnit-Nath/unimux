import { describe, expect, it } from 'vitest';
import {
  addSurfaceToPane,
  collectPanes,
  createPaneNode,
  equalizeSplits,
  findAdjacentPane,
  findPane,
  removePaneFromTree,
  removeSurfaceFromTree,
  setActiveSurfaceInPane,
  splitPane,
  swapPanesInTree,
  updateSplitRatio,
} from '../src/shared/splitTree';

describe('splitTree', () => {
  it('splits panes in all four orientations and tracks pane rects', () => {
    const p1 = createPaneNode(['s1'], 's1', 'p1');
    const r1 = splitPane(p1, 'p1', 'right', 's2', 'p2')!;
    expect(r1).not.toBeNull();
    expect(collectPanes(r1.root).map((p) => p.id)).toEqual(['p1', 'p2']);

    const r2 = splitPane(r1.root, 'p2', 'down', 's3', 'p3')!;
    expect(collectPanes(r2.root).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);

    // Spatial focus navigation across [p1 | (p2 / p3)]
    expect(findAdjacentPane(r2.root, 'p1', 'right')).toBe('p2');
    expect(findAdjacentPane(r2.root, 'p2', 'left')).toBe('p1');
    expect(findAdjacentPane(r2.root, 'p2', 'down')).toBe('p3');
    expect(findAdjacentPane(r2.root, 'p3', 'up')).toBe('p2');
    expect(findAdjacentPane(r2.root, 'p3', 'left')).toBe('p1');
  });

  it('places left and up splits before the target pane', () => {
    const p1 = createPaneNode(['s1'], 's1', 'p1');
    const leftSplit = splitPane(p1, 'p1', 'left', 's0', 'p0')!;
    expect(collectPanes(leftSplit.root).map((p) => p.id)).toEqual(['p0', 'p1']);

    const upSplit = splitPane(p1, 'p1', 'up', 'sTop', 'pTop')!;
    expect(collectPanes(upSplit.root).map((p) => p.id)).toEqual(['pTop', 'p1']);
  });

  it('collapses parent split when closing the last surface or pane', () => {
    const p1 = createPaneNode(['s1', 's1b'], 's1', 'p1');
    const r1 = splitPane(p1, 'p1', 'right', 's2', 'p2')!;

    // Removing one surface from p1 keeps p1 alive and selects remaining surface
    const afterS1 = removeSurfaceFromTree(r1.root, 's1');
    expect(afterS1.root).not.toBeNull();
    const p1After = findPane(afterS1.root!, 'p1')!;
    expect(p1After.surfaceIds).toEqual(['s1b']);
    expect(p1After.activeSurfaceId).toBe('s1b');

    // Removing s2 collapses the split back to single pane p1
    const afterS2 = removeSurfaceFromTree(afterS1.root!, 's2');
    expect(afterS2.root?.kind).toBe('pane');
    expect(collectPanes(afterS2.root!).map((p) => p.id)).toEqual(['p1']);

    // Removing last pane returns null root
    const afterPane = removePaneFromTree(afterS2.root!, 'p1');
    expect(afterPane.root).toBeNull();
  });

  it('clamps split ratios, equalizes, manages tabs, and swaps panes', () => {
    const p1 = createPaneNode(['s1'], 's1', 'p1');
    let root = addSurfaceToPane(p1, 'p1', 's2', true);
    expect(findPane(root, 'p1')?.activeSurfaceId).toBe('s2');

    root = setActiveSurfaceInPane(root, 'p1', 's1');
    expect(findPane(root, 'p1')?.activeSurfaceId).toBe('s1');

    const split = splitPane(root, 'p1', 'right', 's3', 'p2')!;
    if (split.root.kind !== 'split') throw new Error('Expected split');

    const clampedHigh = updateSplitRatio(split.root, split.root.id, 0.99);
    expect(clampedHigh.kind === 'split' && clampedHigh.ratio).toBe(0.88);

    const clampedLow = updateSplitRatio(clampedHigh, split.root.id, 0.01);
    expect(clampedLow.kind === 'split' && clampedLow.ratio).toBe(0.12);

    const eq = equalizeSplits(clampedLow);
    expect(eq.kind === 'split' && eq.ratio).toBe(0.5);

    const swapped = swapPanesInTree(eq, 'p1', 'p2');
    expect(collectPanes(swapped).map((p) => p.id)).toEqual(['p2', 'p1']);
  });
});
