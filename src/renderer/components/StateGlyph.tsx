import React from 'react';
import { STATE_COLORS, STATE_GLYPHS } from '@shared/paneStates';
import type { PaneState } from '@shared/types';

const LABELS: Record<PaneState, string> = {
  waiting: 'Waiting on you',
  running: 'Running',
  error: 'Error',
  idle: 'Idle',
};

export function stateLabel(state: PaneState): string {
  return LABELS[state];
}

/** ● wait, ◐ run, ✕ err, ○ idle, in the state's colour. Static: only the waiting pulse animates. */
export const StateGlyph: React.FC<{ state: PaneState; size?: number }> = ({ state, size }) => (
  <span
    className="state-glyph"
    data-state-glyph={state}
    role="img"
    aria-label={LABELS[state]}
    title={LABELS[state]}
    style={{ color: STATE_COLORS[state], ...(size ? { fontSize: size } : {}) }}
  >
    {STATE_GLYPHS[state]}
  </span>
);
