import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-hooks-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  AgentHookInstaller,
  hasClaudeHooks,
  hasCodexNotify,
  installClaudeHooks,
  installCodexNotify,
  lineDiff,
  uninstallClaudeHooks,
  uninstallCodexNotify,
  type HookCli,
} from '../electron/main/agentHooks';
import { ControlAuth } from '../electron/main/controlAuth';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';
import { findPane } from '../src/shared/splitTree';

const cliPath = path.resolve(__dirname, '..', 'bin', 'unimux.js');
const CLI: HookCli = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'D:\\Apps\\unimux\\bin\\unimux.js' };

/** A user's settings with their own hooks on the same events. */
function userSettings(): Record<string, unknown> {
  return {
    model: 'opus',
    hooks: {
      Notification: [{ matcher: '', hooks: [{ type: 'command', command: 'say "ding"' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'audit.sh' }] }],
    },
  };
}

describe('B2: Claude Code hooks', () => {
  it('install adds Notification, Stop and UserPromptSubmit hooks that run the CLI by absolute path', () => {
    const out = installClaudeHooks({}, CLI) as { hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>>; matcher?: string }>> };
    const cmd = (event: string) => out.hooks[event][0].hooks[0];
    expect(cmd('Notification')).toEqual({
      type: 'command',
      command: CLI.node,
      args: [CLI.script, 'hook', 'claude', 'notification'],
    });
    expect(cmd('Stop').args).toEqual([CLI.script, 'hook', 'claude', 'stop']);
    expect(cmd('UserPromptSubmit').args).toEqual([CLI.script, 'hook', 'claude', 'user-prompt-submit']);
    // Events without matcher support get no matcher.
    expect(out.hooks.Stop[0]).not.toHaveProperty('matcher');
    expect(out.hooks.UserPromptSubmit[0]).not.toHaveProperty('matcher');
    expect(hasClaudeHooks(out)).toBe(true);
  });

  it('keeps the user\'s settings and hooks', () => {
    const before = userSettings();
    const out = installClaudeHooks(before, CLI) as { model: string; hooks: Record<string, unknown[]> };
    expect(out.model).toBe('opus');
    expect(out.hooks.PreToolUse).toEqual(userSettings().hooks && (userSettings().hooks as Record<string, unknown>).PreToolUse);
    expect(out.hooks.Notification).toHaveLength(2);
    expect(out.hooks.Notification[0]).toEqual((userSettings().hooks as Record<string, unknown[]>).Notification[0]);
    // Pure: the input object isn't modified.
    expect(before).toEqual(userSettings());
  });

  it('re-installing does not duplicate (also after the CLI moved)', () => {
    const once = installClaudeHooks(userSettings(), CLI);
    const twice = installClaudeHooks(once, CLI);
    expect(twice).toEqual(once);
    const moved = installClaudeHooks(once, { ...CLI, script: 'E:\\new\\bin\\unimux.js' }) as { hooks: Record<string, unknown[]> };
    expect(moved.hooks.Stop).toHaveLength(1);
    expect(moved.hooks.Notification).toHaveLength(2);
  });

  it('uninstall removes exactly what was added', () => {
    expect(uninstallClaudeHooks(installClaudeHooks(userSettings(), CLI))).toEqual(userSettings());
    expect(uninstallClaudeHooks(installClaudeHooks({ model: 'x' }, CLI))).toEqual({ model: 'x' });
    expect(hasClaudeHooks(uninstallClaudeHooks(installClaudeHooks({}, CLI)))).toBe(false);
  });

  it('never treats a user hook that merely mentions unimux as its own', () => {
    const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'unimux status done' }] }] } };
    expect(hasClaudeHooks(mine)).toBe(false);
    expect(uninstallClaudeHooks(mine)).toEqual(mine);
  });
});

describe('B2: Codex notify', () => {
  it('adds one top-level notify line before any table, and undo removes exactly it', () => {
    const user = 'model = "o3"\n\n[tui]\nnotifications = true\n';
    const res = installCodexNotify(user, CLI);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const firstLine = res.text.split('\n')[0];
    expect(firstLine).toContain("notify = ['C:\\Program Files\\nodejs\\node.exe', 'D:\\Apps\\unimux\\bin\\unimux.js', 'hook', 'codex']");
    expect(res.text.indexOf('notify =')).toBeLessThan(res.text.indexOf('[tui]'));
    expect(res.text.endsWith(user)).toBe(true);
    expect(hasCodexNotify(res.text)).toBe(true);
    expect(uninstallCodexNotify(res.text)).toBe(user);
  });

  it('re-installing does not duplicate', () => {
    const once = installCodexNotify('', CLI);
    const twice = once.ok ? installCodexNotify(once.text, CLI) : once;
    expect(twice.ok && once.ok && twice.text).toBe(once.ok && once.text);
    expect(once.ok && once.text.match(/notify =/g)).toHaveLength(1);
  });

  it('refuses to replace a notify program the user already set', () => {
    const res = installCodexNotify('notify = ["python3", "notify.py"]\n', CLI);
    expect(res.ok).toBe(false);
    // A notify key inside a table is something else.
    expect(installCodexNotify('[profiles.x]\nnotify = ["a"]\n', CLI).ok).toBe(true);
  });
});

describe('B2: installer on disk', () => {
  function home() {
    return fs.mkdtempSync(path.join(tmpRoot, 'home-'));
  }

  it('previews a diff, backs up the file, writes, and undoes', () => {
    const h = home();
    const settingsPath = path.join(h, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(userSettings(), null, 2));
    const installer = new AgentHookInstaller({ home: h, cli: CLI, env: {} });

    const preview = installer.preview('claude', 'install');
    expect(preview.path).toBe(settingsPath);
    expect(preview.diff).toMatch(/^\+.*"hook"/m);
    // Nothing of the user's is removed: a "-" line only ever gains a comma.
    for (const removed of preview.diff.split('\n').filter((l) => l.startsWith('-'))) {
      expect(preview.diff.split('\n')).toContain(`+${removed.slice(1)},`);
    }
    expect(installer.status().claude.connected).toBe(false);

    const applied = installer.apply('claude', 'install');
    expect(applied.ok).toBe(true);
    expect(fs.readFileSync(applied.backupPath!, 'utf8')).toBe(JSON.stringify(userSettings(), null, 2));
    expect(installer.status().claude.connected).toBe(true);

    expect(installer.apply('claude', 'uninstall').ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual(userSettings());
  });

  it('creates settings.json when there is none, and refuses to touch a file that is not valid JSON', () => {
    const h = home();
    const installer = new AgentHookInstaller({ home: h, cli: CLI, env: {} });
    expect(installer.apply('claude', 'install').ok).toBe(true);
    expect(hasClaudeHooks(JSON.parse(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8')))).toBe(true);

    const bad = home();
    fs.mkdirSync(path.join(bad, '.claude'));
    fs.writeFileSync(path.join(bad, '.claude', 'settings.json'), '{ not json');
    const res = new AgentHookInstaller({ home: bad, cli: CLI, env: {} }).apply('claude', 'install');
    expect(res.ok).toBe(false);
    expect(fs.readFileSync(path.join(bad, '.claude', 'settings.json'), 'utf8')).toBe('{ not json');
  });

  it('previews a settings.json that holds only whitespace like an empty one', () => {
    const h = home();
    fs.mkdirSync(path.join(h, '.claude'));
    fs.writeFileSync(path.join(h, '.claude', 'settings.json'), ' \n');
    const preview = new AgentHookInstaller({ home: h, cli: CLI, env: {} }).preview('claude', 'install');
    expect(preview.error).toBeUndefined();
    expect(preview.diff).toMatch(/^\+.*"hook"/m);
  });

  it('leaves a file alone (no rewrite, no backup) when there is nothing to change', () => {
    const h = home();
    fs.mkdirSync(path.join(h, '.claude'));
    fs.mkdirSync(path.join(h, '.codex'));
    const claudeText = '{\n\t"model": "opus"\n}\n';
    const codexText = 'model = "o3"\r\n\r\n[tui]\r\nx = 1\r\n';
    fs.writeFileSync(path.join(h, '.claude', 'settings.json'), claudeText);
    fs.writeFileSync(path.join(h, '.codex', 'config.toml'), codexText);
    const installer = new AgentHookInstaller({ home: h, cli: CLI, env: {} });
    expect(installer.apply('claude', 'uninstall')).toEqual({ ok: true, path: path.join(h, '.claude', 'settings.json') });
    expect(installer.apply('codex', 'uninstall')).toEqual({ ok: true, path: path.join(h, '.codex', 'config.toml') });
    expect(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8')).toBe(claudeText);
    expect(fs.readFileSync(path.join(h, '.codex', 'config.toml'), 'utf8')).toBe(codexText);
    expect(fs.readdirSync(path.join(h, '.claude')).concat(fs.readdirSync(path.join(h, '.codex')))).toEqual(['settings.json', 'config.toml']);
    // Disconnecting with no config file doesn't create one.
    const empty = home();
    const none = new AgentHookInstaller({ home: empty, cli: CLI, env: {} });
    expect(none.apply('claude', 'uninstall').ok).toBe(true);
    expect(none.apply('codex', 'uninstall').ok).toBe(true);
    expect(fs.readdirSync(empty)).toEqual([]);
  });

  it('uses CODEX_HOME for Codex when set', () => {
    const h = home();
    const codexHome = path.join(h, 'codex-home');
    const installer = new AgentHookInstaller({ home: h, cli: CLI, env: { CODEX_HOME: codexHome } });
    expect(installer.preview('codex', 'install').path).toBe(path.join(codexHome, 'config.toml'));
    expect(installer.apply('codex', 'install').ok).toBe(true);
    expect(installer.status().codex.connected).toBe(true);
  });

  it('lineDiff marks added and removed lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toBe(' a\n-b\n+x\n c');
  });
});

describe('B2: the hook command', () => {
  function run(args: string[], env: Record<string, string | undefined>, stdin = ''): Promise<{ code: number; out: string; err: string }> {
    return new Promise((resolve) => {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('UNIMUX_')) clean[k] = v;
      for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
      const child = spawn(process.execPath, [cliPath, ...args], { env: clean });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
      child.stdin.end(stdin);
    });
  }

  let server: ControlServer | null = null;
  afterEach(() => {
    server?.stop();
    server = null;
  });

  it('does nothing outside Unimux (no UNIMUX_SOCKET), silently, even with control.json present', async () => {
    const controlFile = path.join(tmpRoot, 'control.json');
    fs.writeFileSync(controlFile, JSON.stringify({ socketPath: '\\\\.\\pipe\\nope', token: 'x' }));
    const res = await run(['hook', 'claude', 'stop'], { UNIMUX_CONTROL_FILE: controlFile }, '{}');
    expect(res).toEqual({ code: 0, out: '', err: '' });
  });

  it('reports the pane state from Claude Code and Codex events, printing nothing', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'live-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
    const ws = mux.getActiveWorkspace();
    const sid = findPane(ws.root, ws.focusedPaneId)!.activeSurfaceId;
    const auth = new ControlAuth();
    const reports: Array<[string, string, string | undefined]> = [];
    server = new ControlServer(mux, {} as PtyManager, {
      onKillSurfaces: () => {},
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: async (req) => ({ requestId: req.requestId, ok: true }),
      onPaneReport: (s, state, message) => reports.push([s, state, message]),
    }, { auth });
    await server.start();
    const env = { UNIMUX_SOCKET: server.socketPath, UNIMUX_TOKEN: auth.issuePaneToken(sid), UNIMUX_SURFACE_ID: sid };

    const notif = await run(['hook', 'claude', 'notification'], env, JSON.stringify({
      hook_event_name: 'Notification',
      message: 'Claude needs your permission to use Bash',
      notification_type: 'permission_prompt',
    }));
    expect(notif).toEqual({ code: 0, out: '', err: '' });
    expect((await run(['hook', 'claude', 'user-prompt-submit'], env, '{"prompt":"hi"}')).out).toBe('');
    await run(['hook', 'claude', 'stop'], env, '{}');
    await run(['hook', 'codex', JSON.stringify({ type: 'agent-turn-complete', 'last-assistant-message': 'Done.\nDetails' })], env);
    // E0: Gemini CLI and Copilot CLI.
    expect((await run(['hook', 'gemini', 'before-agent'], env, '{"prompt":"x"}')).out).toBe('{}\n');
    await run(['hook', 'gemini', 'notification'], env, '{"notification_type":"ToolPermission","message":"Allow run_shell_command?"}');
    await run(['hook', 'gemini', 'after-agent'], env, '{"prompt_response":"ok"}');
    expect((await run(['hook', 'copilot', 'user-prompt-submitted'], env, '{}')).out).toBe('');
    await run(['hook', 'copilot', 'notification'], env, '{"notification_type":"permission_prompt","message":"Allow bash?"}');
    await run(['hook', 'copilot', 'notification'], env, '{"notification_type":"agent_idle","message":"Idle"}');
    await run(['hook', 'copilot', 'agent-stop'], env, '{}');

    expect(reports).toEqual([
      [sid, 'waiting', 'Claude needs your permission to use Bash'],
      [sid, 'running', undefined],
      [sid, 'done', undefined],
      [sid, 'done', 'Done.'],
      [sid, 'running', undefined],
      [sid, 'waiting', 'Allow run_shell_command?'],
      [sid, 'done', undefined],
      [sid, 'running', undefined],
      [sid, 'waiting', 'Allow bash?'],
      [sid, 'done', undefined],
      [sid, 'done', undefined],
    ]);
  });

  it('never fails the agent: a dead pipe still exits 0 quietly', async () => {
    const res = await run(['hook', 'claude', 'stop'], { UNIMUX_SOCKET: '\\\\.\\pipe\\unimux-gone', UNIMUX_TOKEN: 't' }, '{}');
    expect(res).toEqual({ code: 0, out: '', err: '' });
  });
});
