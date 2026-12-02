// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const BLOCKED = 'Codex already runs its own notify program.';
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = {
    agentHookStatus: vi.fn(async () => ({
      claude: { connected: false, path: 'C:\h\.claude\settings.json' },
      codex: { connected: false, path: 'C:\h\.codex\config.toml', blocked: BLOCKED },
    })),
    agentHookPreview: vi.fn(),
    agentHookApply: vi.fn(),
  };
});

describe('B2: Settings > Agents', () => {
  it('a blocked Connect button looks disabled and says why', async () => {
    const { AgentIntegrations } = await import('../src/renderer/components/AgentIntegrations');
    const host = document.createElement('div');
    await act(async () => createRoot(host).render(<AgentIntegrations />));
    const buttons = [...host.querySelectorAll('button')];
    const codex = buttons.find((b) => b.textContent === 'Connect Codex')!;
    const claude = buttons.find((b) => b.textContent === 'Connect Claude Code')!;
    expect(codex.disabled).toBe(true);
    expect(codex.title).toBe(BLOCKED);
    expect(codex.style.cursor).toBe('not-allowed');
    expect(Number(codex.style.opacity)).toBeLessThan(1);
    expect(claude.disabled).toBe(false);
    expect(claude.style.cursor).toBe('pointer');
    expect(claude.style.opacity).toBe('');
  });
});
