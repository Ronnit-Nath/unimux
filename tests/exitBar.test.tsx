// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TerminalSurface } from '../src/shared/types';

const api = {
  restartSurface: vi.fn(async () => {}),
  closeSurface: vi.fn(async () => {}),
};
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function mount(surface: TerminalSurface) {
  const { ExitBar } = await import('../src/renderer/components/ExitBar');
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<ExitBar surface={surface} />));
  return container;
}

const click = (el: Element | null) =>
  act(() => {
    (el as HTMLElement).click();
  });

describe('B4: exit bar in the pane', () => {
  it('shows the exit code with Restart, Resume and Close, which do what they say', async () => {
    const el = await mount({
      id: 's1', type: 'terminal', title: 't', cwd: '', createdAt: 0, lastExitCode: 3,
      agent: { state: 'error', source: 'process', since: 0, agentName: 'claude', exit: { code: 3, at: 0 } },
    });
    expect(el.textContent).toContain('Process exited with code 3');
    await click(el.querySelector('[data-action="restart"]'));
    expect(api.restartSurface).toHaveBeenLastCalledWith('s1', 'restart');
    await click(el.querySelector('[data-action="resume"]'));
    expect(api.restartSurface).toHaveBeenLastCalledWith('s1', 'resume');
    expect(el.querySelector('[data-action="resume"]')!.getAttribute('title')).toContain('claude --continue');
    await click(el.querySelector('[data-action="close"]'));
    expect(api.closeSurface).toHaveBeenCalledWith('s1');
  });

  it('has no Resume button when the agent has no resume command, and no bar while running', async () => {
    const el = await mount({ id: 's2', type: 'terminal', title: 't', cwd: '', createdAt: 0, lastExitCode: 0 });
    expect(el.querySelector('[data-action="resume"]')).toBeNull();
    act(() => root?.unmount());
    const running = await mount({ id: 's3', type: 'terminal', title: 't', cwd: '', createdAt: 0 });
    expect(running.querySelector('[data-exit-bar]')).toBeNull();
  });
});
