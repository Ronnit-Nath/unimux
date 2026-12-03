import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-agents-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  agentDetectionNames,
  agentIdFor,
  commandProgram,
  DEFAULT_AGENTS,
  findAgentByName,
  migrateAgentProcessNames,
  sanitizeAgentDefs,
  type AgentDef,
} from '../src/shared/agents';
import { exitBarModel } from '../src/shared/exitBar';
import { SessionStore, sanitizeSettingsPatch } from '../electron/main/sessionStore';
import { MuxStateManager } from '../electron/main/muxState';
import { restartSurface, type RestartDeps } from '../electron/main/restartSurface';
import { findOnPath, installedAgents } from '../electron/main/agentInstall';
import {
  AgentHookInstaller,
  hasGeminiHooks,
  installGeminiHooks,
  uninstallGeminiHooks,
  copilotHooksFile,
  type HookCli,
} from '../electron/main/agentHooks';
import { createWorktreeAgent, type WorktreeActionDeps } from '../electron/host/worktreeActions';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';
import { findPane } from '../src/shared/splitTree';
import type { TerminalSurface } from '../src/shared/types';

const CLI: HookCli = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'D:\\Apps\\unimux\\bin\\unimux.js' };

describe('E0: the agent list', () => {
  it('ships Claude Code, Codex, Gemini CLI, Aider, OpenCode and Copilot CLI, each with a command and an install command', () => {
    expect(DEFAULT_AGENTS.map((a) => a.id)).toEqual(['claude', 'codex', 'gemini', 'aider', 'opencode', 'copilot']);
    for (const a of DEFAULT_AGENTS) {
      expect(a.command).toBeTruthy();
      expect(a.installCommand).toBeTruthy();
      expect(a.processNames.length).toBeGreaterThan(0);
    }
    expect(DEFAULT_AGENTS.find((a) => a.id === 'claude')!.resumeCommand).toBe('claude --continue');
  });

  it('sanitizes untrusted entries: bad ids, multi-line commands and duplicates are dropped', () => {
    const out = sanitizeAgentDefs([
      { id: 'qwen', name: 'Qwen Code', command: 'qwen', processNames: ['Qwen.exe', 'qwen', '', 7], color: '#ABCDEF', resumeCommand: 'qwen --continue' },
      { id: 'qwen', name: 'dupe', command: 'x', processNames: [] },
      { id: 'Bad Id', command: 'x', processNames: [] },
      { id: 'evil', command: 'rm -rf /\rcalc', processNames: [] },
      { id: 'shell', command: 'pwsh', processNames: [] },
      { id: 'nocolor', command: 'cursor-agent', processNames: ['cursor-agent'], color: 'red', resumeCommand: 'a\nb' },
      'nope',
    ]);
    expect(out).toEqual([
      { id: 'qwen', name: 'Qwen Code', command: 'qwen', processNames: ['qwen'], color: '#abcdef', resumeCommand: 'qwen --continue' },
      { id: 'nocolor', name: 'cursor-agent', command: 'cursor-agent', processNames: ['cursor-agent'] },
    ]);
    expect(sanitizeAgentDefs('claude')).toBeNull();
  });

  it("detects each agent by its process names and its command's program", () => {
    const agents: AgentDef[] = [
      { id: 'qwen', name: 'Qwen', command: '"C:\\Tools\\qwen-code.exe" --yolo', processNames: ['qwen'] },
    ];
    expect(commandProgram('"C:\\Tools\\qwen-code.exe" --yolo')).toBe('qwen-code');
    expect(agentDetectionNames(agents)).toEqual(['qwen', 'qwen-code']);
    expect(findAgentByName(agents, 'Qwen-Code.exe')?.id).toBe('qwen');
    expect(findAgentByName(DEFAULT_AGENTS, 'copilot')?.name).toBe('GitHub Copilot CLI');
    expect(agentIdFor('My Agent!', ['my-agent'])).toBe('my-agent-2');
  });

  it("keeps an existing user's agentProcessNames: unknown names become custom agents", () => {
    const agents = migrateAgentProcessNames(['claude', 'codex', 'myagent', 'Cursor-Agent.exe']);
    expect(agents.slice(0, DEFAULT_AGENTS.length).map((a) => a.id)).toEqual(DEFAULT_AGENTS.map((a) => a.id));
    expect(agents.slice(DEFAULT_AGENTS.length)).toEqual([
      { id: 'myagent', name: 'myagent', command: 'myagent', processNames: ['myagent'] },
      { id: 'cursor-agent', name: 'cursor-agent', command: 'cursor-agent', processNames: ['cursor-agent'] },
    ]);
  });
});

describe('E0: settings', () => {
  function load(raw: Record<string, unknown>) {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'settings-'));
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(raw));
    return new SessionStore(dir).loadSettings();
  }

  it('settings.json from before E0 (agentProcessNames only) loads as the defaults plus custom agents', () => {
    const s = load({ agentProcessNames: ['claude', 'myagent'] });
    expect(s.agents.map((a) => a.id)).toEqual([...DEFAULT_AGENTS.map((a) => a.id), 'myagent']);
    expect('agentProcessNames' in s).toBe(false);
  });

  it('a saved agent list is kept (sanitized); no file gives the defaults', () => {
    const s = load({ agents: [{ id: 'qwen', name: 'Qwen', command: 'qwen', processNames: ['qwen'] }, { id: '!!' }] });
    expect(s.agents).toEqual([{ id: 'qwen', name: 'Qwen', command: 'qwen', processNames: ['qwen'] }]);
    const fresh = new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'none-'))).loadSettings();
    expect(fresh.agents.map((a) => a.id)).toEqual(DEFAULT_AGENTS.map((a) => a.id));
  });

  it('a renderer patch can replace the list, only with valid entries', () => {
    expect(sanitizeSettingsPatch({ agents: [{ id: 'x', command: 'x', processNames: [] }, { id: 'y', command: 'a\nb' }] })).toEqual({
      agents: [{ id: 'x', name: 'x', command: 'x', processNames: [] }],
    });
    expect(sanitizeSettingsPatch({ agents: 'claude' })).toEqual({});
  });
});

describe('E0: exit bar and restart use the list', () => {
  const custom: AgentDef[] = [
    { id: 'qwen', name: 'Qwen Code', command: 'qwen --yolo', processNames: ['qwen'], resumeCommand: 'qwen --continue' },
  ];
  const term = (extra: Partial<TerminalSurface>): TerminalSurface => ({ id: 's', type: 'terminal', title: 't', cwd: '', createdAt: 0, ...extra });

  it("Resume is the agent's resume command; agents without one only get Restart", () => {
    const exited = term({ agent: { state: 'idle', source: 'process', since: 0, agentName: 'qwen', exit: { at: 0 } } });
    expect(exitBarModel(exited, custom)).toMatchObject({ kind: 'agent', resumeCommand: 'qwen --continue', canRestart: true, label: 'Qwen Code exited' });
    expect(exitBarModel(exited, [])).toMatchObject({ resumeCommand: undefined, canRestart: true });
    expect(exitBarModel(term({ restoredAgent: { agentName: 'qwen', savedAt: 0 } }), custom)).toMatchObject({
      kind: 'restored',
      resumeCommand: 'qwen --continue',
    });
  });

  it("Restart types the agent's command (from the list), not just the detected name", async () => {
    const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
    mux.updateSettings({ agents: custom });
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    mux.setSurfaceAgent(sid, { state: 'idle', source: 'process', since: 0, agentName: 'qwen', exit: { at: 0 } });
    const writes: string[] = [];
    const deps: RestartDeps = {
      mux,
      pty: { isRunning: () => true, kill: () => {}, write: (_s, d) => (writes.push(d), true), waitForPrompt: async () => {} },
      forgetState: () => {},
      notifyReset: () => {},
    };
    await restartSurface(deps, sid, 'restart');
    await restartSurface(deps, sid, 'resume');
    expect(writes).toEqual(['qwen --yolo\r', 'qwen --continue\r']);
  });
});

describe('E0: not installed', () => {
  it('finds a command on PATH with PATHEXT, and says which agents are missing', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'bin-'));
    fs.writeFileSync(path.join(dir, 'claude.cmd'), '@echo off');
    fs.writeFileSync(path.join(dir, 'gemini'), '#!/bin/sh');
    const env = { PATH: `${dir}${path.delimiter}${path.join(dir, 'missing')}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    expect(findOnPath('claude --continue', env, 'win32')).toBe(path.join(dir, 'claude.cmd'));
    expect(findOnPath('codex', env, 'win32')).toBeNull();
    // An absolute command is checked where it is.
    expect(findOnPath(`"${path.join(dir, 'claude.cmd')}" -p hi`, env, 'win32')).toBe(path.join(dir, 'claude.cmd'));
    const result = installedAgents(DEFAULT_AGENTS, env, 'win32');
    expect(result.claude).toBe(true);
    expect(result.codex).toBe(false);
  });

  it('is a host method the renderer may call', () => {
    expect(HOST_METHOD_NAMES).toContain('agents:check-installed');
    expect(IPC_SCHEMAS['agents:check-installed']).toEqual([]);
  });
});

describe('E0: New Agent starts any agent in the list', () => {
  it("types the chosen agent's command; ids not in the list are refused", async () => {
    const repo = fs.mkdtempSync(path.join(tmpRoot, 'repo-'));
    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init');
    const mux = new MuxStateManager(new SessionStore(fs.mkdtempSync(path.join(tmpRoot, 'm-'))), [], 'sock');
    mux.updateSettings({ agents: [{ id: 'qwen', name: 'Qwen', command: 'qwen --yolo', processNames: ['qwen'] }] });
    const typed: string[] = [];
    const deps: WorktreeActionDeps = { mux, killSurface: () => {}, typeAtPrompt: async (_s, c) => void typed.push(c) };
    const res = await createWorktreeAgent(deps, { repoPath: repo, branch: 'q1', agent: 'qwen' });
    expect(mux.getWorkspace(res.workspaceId)!.worktree!.agent).toBe('qwen');
    await vi.waitFor(() => expect(typed).toEqual(['qwen --yolo']));
    await expect(createWorktreeAgent(deps, { repoPath: repo, branch: 'q2', agent: 'claude' })).rejects.toThrow(/agent/i);
    expect(validateIpcArgs('worktree:create', [{ repoPath: repo, branch: 'b', agent: 'qwen' }])).toBe(true);
    expect(validateIpcArgs('worktree:create', [{ repoPath: repo, branch: 'b', agent: 'rm -rf /' }])).toBe(false);
  });
});

describe('E0: Gemini CLI and Copilot CLI hooks', () => {
  it('Gemini: BeforeAgent, AfterAgent and Notification run the CLI; the user\'s own hooks stay', () => {
    const user = { theme: 'x', hooks: { Notification: [{ matcher: '*', hooks: [{ type: 'command', command: 'say hi' }] }] } };
    const out = installGeminiHooks(user, CLI) as { hooks: Record<string, Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>> };
    expect(out.hooks.Notification).toHaveLength(2);
    const ours = out.hooks.Notification[1].hooks[0];
    // No args form in Gemini CLI: one command line every shell runs. node.exe has a space in
    // its folder here, so `node` from PATH is used (a quoted first word fails in PowerShell).
    expect(ours).toMatchObject({ type: 'command', name: 'unimux', command: `node "${CLI.script}" hook gemini notification` });
    expect(out.hooks.BeforeAgent[0].hooks[0].command).toContain('hook gemini before-agent');
    expect(out.hooks.AfterAgent[0].hooks[0].command).toContain('hook gemini after-agent');
    expect(hasGeminiHooks(out)).toBe(true);
    expect(uninstallGeminiHooks(out)).toEqual(user);
    const noSpace = installGeminiHooks({}, { node: 'C:\\node\\node.exe', script: CLI.script }) as typeof out;
    expect(noSpace.hooks.AfterAgent[0].hooks[0].command).toBe(`C:\\node\\node.exe "${CLI.script}" hook gemini after-agent`);
  });

  it('Copilot: its own hooks file in exec form (no shell), removed whole on Disconnect', () => {
    const file = copilotHooksFile(CLI) as { version: number; hooks: Record<string, Array<Record<string, unknown>>> };
    expect(file.version).toBe(1);
    expect(file.hooks.userPromptSubmitted[0]).toMatchObject({ type: 'command', exec: CLI.node, args: [CLI.script, 'hook', 'copilot', 'user-prompt-submitted'] });
    expect(file.hooks.agentStop[0].args).toEqual([CLI.script, 'hook', 'copilot', 'agent-stop']);
    expect(file.hooks.notification[0].args).toEqual([CLI.script, 'hook', 'copilot', 'notification']);

    const home = fs.mkdtempSync(path.join(tmpRoot, 'home-'));
    const installer = new AgentHookInstaller({ home, cli: CLI, env: {} });
    expect(installer.status().copilot.connected).toBe(false);
    expect(installer.apply('copilot', 'install').ok).toBe(true);
    const p = path.join(home, '.copilot', 'hooks', 'unimux.json');
    expect(installer.status().copilot).toEqual({ connected: true, path: p });
    expect(installer.apply('copilot', 'uninstall').ok).toBe(true);
    expect(fs.existsSync(p)).toBe(false);
    // COPILOT_HOME moves it.
    const moved = new AgentHookInstaller({ home, cli: CLI, env: { COPILOT_HOME: path.join(home, 'ch') } });
    expect(moved.status().copilot.path).toBe(path.join(home, 'ch', 'hooks', 'unimux.json'));

    expect(installer.apply('gemini', 'install').ok).toBe(true);
    expect(installer.status().gemini.connected).toBe(true);
    expect(installer.status().gemini.path).toBe(path.join(home, '.gemini', 'settings.json'));
  });

  it('the hook command maps Gemini and Copilot events to pane states, and stays quiet outside Unimux', async () => {
    const cliPath = path.resolve(__dirname, '..', 'bin', 'unimux.js');
    const run = (args: string[]) =>
      new Promise<{ code: number; out: string }>((resolve) => {
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('UNIMUX_')) env[k] = v;
        const child = spawn(process.execPath, [cliPath, ...args], { env });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.on('close', (code) => resolve({ code: code ?? -1, out }));
        child.stdin.end('{"notification_type":"ToolPermission","message":"Allow shell?"}');
      });
    // Gemini wants JSON on stdout (or nothing); Copilot nothing.
    expect(await run(['hook', 'gemini', 'notification'])).toEqual({ code: 0, out: '{}\n' });
    expect(await run(['hook', 'copilot', 'notification'])).toEqual({ code: 0, out: '' });
  });
});
