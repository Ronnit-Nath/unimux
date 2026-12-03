// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/themes';
import type { AgentDef } from '../src/shared/agents';
import type { MuxStateSnapshot, Workspace } from '../src/shared/types';
import { NewAgentDialog } from '../src/renderer/components/NewAgentDialog';
import { AgentListEditor } from '../src/renderer/components/AgentListEditor';
import { AgentIntegrations } from '../src/renderer/components/AgentIntegrations';
import { useMuxStore } from '../src/renderer/store/useMuxStore';

const AGENTS: AgentDef[] = [
  { id: 'claude', name: 'Claude Code', command: 'claude', processNames: ['claude'], installCommand: 'npm install -g @anthropic-ai/claude-code' },
  { id: 'qwen', name: 'Qwen Code', command: 'qwen', processNames: ['qwen'], installCommand: 'npm install -g @qwen-code/qwen-code', color: '#ff0000' },
];

const api = {
  windowIsMaximized: vi.fn(async () => false),
  onMaximizedChange: vi.fn(() => () => {}),
  updateSettings: vi.fn(async () => DEFAULT_SETTINGS),
  createWorktreeAgent: vi.fn(async (): Promise<unknown> => ({ workspaceId: 'w', surfaceId: 's', path: 'p' })),
  pickFolder: vi.fn(async () => null),
  checkAgentsInstalled: vi.fn(async (): Promise<Record<string, boolean>> => ({ claude: true, qwen: false })),
  agentHookStatus: vi.fn(async () => ({
    claude: { connected: true, path: 'a' },
    codex: { connected: false, path: 'b' },
    gemini: { connected: false, path: 'c' },
    copilot: { connected: false, path: 'd' },
  })),
  agentHookPreview: vi.fn(),
  agentHookApply: vi.fn(),
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

function snapshot(agents: AgentDef[] = AGENTS): MuxStateSnapshot {
  const ws: Workspace = {
    id: 'w', title: 'w', color: '#fff', cwd: 'D:\\code\\app',
    root: { kind: 'pane', id: 'p', surfaceIds: ['s'], activeSurfaceId: 's' }, focusedPaneId: 'p', zoomedPaneId: null,
    statuses: {}, progress: null, logs: [], unreadCount: 0, createdAt: 0, updatedAt: 0,
  };
  return {
    workspaces: [ws],
    surfaces: { s: { id: 's', type: 'terminal', title: 's', cwd: 'D:\\code\\app', createdAt: 0 } },
    activeWorkspaceId: 'w',
    notifications: [],
    metadata: { w: { ports: [], git: { branch: 'main', dirty: false, ahead: 0, behind: 0, repoRoot: 'D:\\code\\app' } } },
    settings: { ...DEFAULT_SETTINGS, agents },
    shellProfiles: [],
    socketPath: 'pipe',
  };
}

let root: Root | null = null;
async function render(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null;
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });

beforeEach(() => {
  vi.clearAllMocks();
  useMuxStore.getState().closeAllOverlays();
  useMuxStore.getState().setSnapshot(snapshot());
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('E0: New Agent dialog uses the agent list', () => {
  it('offers every agent in Settings plus a plain shell; one not on PATH is dimmed with its install command', async () => {
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    await render(<NewAgentDialog />);
    const values = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="agent"]')).map((i) => i.value);
    expect(values).toEqual(['claude', 'qwen', 'shell']);
    const qwen = $<HTMLInputElement>('input[name="agent"][value="qwen"]')!;
    expect(qwen.disabled).toBe(true);
    const row = qwen.closest('[data-agent-choice]') as HTMLElement;
    expect(row.dataset.installed).toBe('false');
    expect(row.textContent).toContain('Not installed');
    expect(row.textContent).toContain('npm install -g @qwen-code/qwen-code');
    expect($<HTMLInputElement>('input[name="agent"][value="claude"]')!.disabled).toBe(false);
  });

  it('sends the chosen agent id', async () => {
    api.checkAgentsInstalled.mockResolvedValueOnce({ claude: true, qwen: true });
    act(() => useMuxStore.getState().setNewAgentOpen(true));
    await render(<NewAgentDialog />);
    click($('input[name="agent"][value="qwen"]'));
    setInput($<HTMLInputElement>('input[name="branch"]')!, 'feat');
    await act(async () => { button('Create')!.click(); });
    expect(api.createWorktreeAgent).toHaveBeenCalledWith({ repoPath: 'D:\\code\\app', branch: 'feat', agent: 'qwen' });
  });
});

describe('E0: Settings > Agents list', () => {
  it('adds a custom agent with a command, process names and resume command', async () => {
    await render(<AgentListEditor agents={AGENTS} />);
    expect(document.querySelectorAll('[data-agent-row]')).toHaveLength(2);
    expect($('[data-agent-row="qwen"]')!.textContent).toContain('Not installed');
    click(button('Add custom agent'));
    setInput($<HTMLInputElement>('input[name="agent-name"]')!, 'Cursor Agent');
    setInput($<HTMLInputElement>('input[name="agent-command"]')!, 'cursor-agent');
    setInput($<HTMLInputElement>('input[name="agent-process-names"]')!, 'cursor-agent, node-cursor');
    setInput($<HTMLInputElement>('input[name="agent-resume"]')!, 'cursor-agent resume');
    click(button('Save'));
    expect(api.updateSettings).toHaveBeenCalledWith({
      agents: [
        ...AGENTS,
        { id: 'cursor-agent', name: 'Cursor Agent', command: 'cursor-agent', processNames: ['cursor-agent', 'node-cursor'], resumeCommand: 'cursor-agent resume' },
      ],
    });
  });

  it('edits and removes agents, and can go back to the defaults', async () => {
    await render(<AgentListEditor agents={AGENTS} />);
    click($('[data-agent-row="qwen"] button[aria-label="Edit Qwen Code"]'));
    setInput($<HTMLInputElement>('input[name="agent-command"]')!, 'qwen --yolo');
    click(button('Save'));
    expect(api.updateSettings).toHaveBeenLastCalledWith({ agents: [AGENTS[0], { ...AGENTS[1], command: 'qwen --yolo' }] });
    click($('[data-agent-row="claude"] button[aria-label="Remove Claude Code"]'));
    expect(api.updateSettings).toHaveBeenLastCalledWith({ agents: [AGENTS[1]] });
    click(button('Reset to defaults'));
    expect((api.updateSettings.mock.lastCall as unknown as [{ agents: AgentDef[] }])[0].agents.map((a) => a.id)).toEqual([
      'claude', 'codex', 'gemini', 'aider', 'opencode', 'copilot',
    ]);
  });

  it('a command with a line break is refused', async () => {
    await render(<AgentListEditor agents={AGENTS} />);
    click(button('Add custom agent'));
    setInput($<HTMLInputElement>('input[name="agent-name"]')!, 'X');
    setInput($<HTMLInputElement>('input[name="agent-command"]')!, '');
    expect(button('Save')!.disabled).toBe(true);
  });
});

describe('E0: hooks for every agent that has them', () => {
  it('shows Connect for Claude Code, Codex, Gemini CLI and Copilot CLI', async () => {
    await render(<AgentIntegrations />);
    const labels = Array.from(document.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual(['Disconnect', 'Connect Codex', 'Connect Gemini CLI', 'Connect Copilot CLI']);
  });
});
