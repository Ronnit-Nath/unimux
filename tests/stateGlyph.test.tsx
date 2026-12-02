// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { StateGlyph } from '../src/renderer/components/StateGlyph';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function render(el: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  act(() => createRoot(host).render(el));
  return host;
}

describe('StateGlyph', () => {
  it('draws running as a spinner element, not a text glyph', () => {
    const host = render(<StateGlyph state="running" />);
    const glyph = host.querySelector('[data-state-glyph="running"]')!;
    expect(glyph.getAttribute('aria-label')).toBe('Running');
    expect(glyph.querySelector('.state-spinner')).not.toBeNull();
    expect(glyph.textContent).toBe('');
  });

  it('keeps text glyphs for the other states', () => {
    expect(render(<StateGlyph state="waiting" />).textContent).toBe('●');
    expect(render(<StateGlyph state="error" />).textContent).toBe('✕');
    expect(render(<StateGlyph state="idle" />).textContent).toBe('○');
    expect(render(<StateGlyph state="idle" />).querySelector('.state-spinner')).toBeNull();
  });

  it('spins with transform only and stops with reduced motion', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/global.css'), 'utf8');
    const spinner = /\.state-spinner\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(spinner).toMatch(/animation:\s*stateSpin/);
    const keyframes = /@keyframes stateSpin\s*\{[\s\S]*?\}\s*\}/.exec(css)?.[0] ?? '';
    expect(keyframes).toMatch(/transform:\s*rotate/);
    expect(keyframes).not.toMatch(/opacity|width|height/);
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
    expect(reduced).toMatch(/\.state-spinner[\s\S]*animation:\s*none/);
  });
});
