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

/**
 * ● wait, a spinner for run, ✕ err, ○ idle, in the state's colour. The spinner rotates
 * (transform only) and stops with reduced motion; the other glyphs are static.
 */
export const StateGlyph: React.FC<{ state: PaneState; size?: number }> = ({ state, size }) => (
  <span
    className="state-glyph"
    data-state-glyph={state}
    role="img"
    aria-label={LABELS[state]}
    title={LABELS[state]}
    style={{ color: STATE_COLORS[state], ...(size ? { fontSize: size } : {}) }}
  >
    {state === 'running' ? <span className="state-spinner" aria-hidden="true" /> : STATE_GLYPHS[state]}
  </span>
);
