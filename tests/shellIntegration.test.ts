import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OscStreamParser, type OscEvent } from '../electron/main/oscParser';
import { PtyManager } from '../electron/main/ptyManager';
import {
  ShellTracker,
  applyShellIntegration,
  shellKind,
  SHELL_INTEGRATION_DIR_NAME,
} from '../electron/main/shellIntegration';
import { detectShellProfiles } from '../electron/main/shellProfiles';
import type { ShellProfile } from '../src/shared/types';

const ESC = '\x1b';
const BEL = '\x07';
const scriptsDir = path.resolve(__dirname, '..', SHELL_INTEGRATION_DIR_NAME);

describe('A4: OSC 133 / 633 parsing', () => {
  it('parses prompt, command start and command finished with exit codes', () => {
    const p = new OscStreamParser();
    const events = p.push(
      `${ESC}]133;A${BEL}PS> ${ESC}]133;B${BEL}ls${ESC}]133;C${BEL}out\r\n${ESC}]133;D;2${BEL}` +
        `${ESC}]133;D${ESC}\\`,
    );
    expect(events).toEqual([
      { type: 'shell', mark: 'prompt-start' },
      { type: 'shell', mark: 'prompt-end' },
      { type: 'shell', mark: 'command-start' },
      { type: 'shell', mark: 'command-finished', exitCode: 2 },
      { type: 'shell', mark: 'command-finished' },
    ]);
  });

  it('parses the VS Code 633 variant, including its cwd property', () => {
    const p = new OscStreamParser();
    const events = p.push(
      `${ESC}]633;A${BEL}${ESC}]633;B${BEL}${ESC}]633;E;npm test${BEL}${ESC}]633;C${BEL}` +
        `${ESC}]633;D;0${BEL}${ESC}]633;P;Cwd=C:\\work\\app${BEL}`,
    );
    expect(events).toEqual([
      { type: 'shell', mark: 'prompt-start' },
      { type: 'shell', mark: 'prompt-end' },
      { type: 'shell', mark: 'command-start' },
      { type: 'shell', mark: 'command-finished', exitCode: 0 },
      { type: 'cwd', cwd: 'C:\\work\\app' },
    ]);
  });

  it('handles markers split across chunks and ignores extra options', () => {
    const p = new OscStreamParser();
    expect(p.push(`${ESC}]133;D;1`)).toEqual([]);
    expect(p.push(`27;aid=5${BEL}${ESC}]133;A;cl=m${BEL}`)).toEqual([
      { type: 'shell', mark: 'command-finished', exitCode: 127 },
      { type: 'shell', mark: 'prompt-start' },
    ]);
  });
});

describe('B1: command name with the command-start marker', () => {
  it('reads only a clean program name from 133;C;unimux-cmd=<name>', () => {
    const p = new OscStreamParser();
    expect(p.push(`${ESC}]133;C;unimux-cmd=claude${BEL}`)).toEqual([
      { type: 'shell', mark: 'command-start', command: 'claude' },
    ]);
    // Anything but a plain name is dropped, never stored.
    expect(p.push(`${ESC}]133;C;unimux-cmd=rm -rf /${BEL}`)).toEqual([
      { type: 'shell', mark: 'command-start' },
    ]);
    expect(p.push(`${ESC}]133;C;unimux-cmd=${BEL}`)).toEqual([{ type: 'shell', mark: 'command-start' }]);
  });

  it('the shell tracker passes the name on with the running change', () => {
    const t = new ShellTracker();
    expect(t.push({ type: 'shell', mark: 'command-start', command: 'codex' })).toEqual({ phase: 'running', command: 'codex' });
  });
});

describe('A4: shell tracker', () => {
  const ev = (mark: string, exitCode?: number): OscEvent =>
    ({ type: 'shell', mark, ...(exitCode === undefined ? {} : { exitCode }) }) as OscEvent;

  it('reports running and finished-with-exit-code transitions', () => {
    const t = new ShellTracker();
    expect(t.phase).toBe('unknown');
    expect(t.push(ev('prompt-start'))).toEqual({ phase: 'prompt' });
    expect(t.push(ev('prompt-end'))).toBeNull();
    expect(t.push(ev('command-start'))).toEqual({ phase: 'running' });
    expect(t.push(ev('command-finished', 3))).toEqual({ phase: 'prompt', finished: true, exitCode: 3 });
    expect(t.lastExitCode).toBe(3);
    expect(t.push(ev('prompt-start'))).toBeNull();
  });

  it('ignores a finish marker without a command (empty Enter, cmd.exe prompts)', () => {
    const t = new ShellTracker();
    t.push(ev('prompt-start'));
    expect(t.push(ev('command-finished', 1))).toBeNull();
    expect(t.lastExitCode).toBeUndefined();
  });

  it('a new prompt after a command without a finish marker still ends it', () => {
    const t = new ShellTracker();
    t.push(ev('command-start'));
    expect(t.push(ev('prompt-start'))).toEqual({ phase: 'prompt', finished: true });
  });

  it('ignores other OSC events', () => {
    const t = new ShellTracker();
    expect(t.push({ type: 'title', title: 'x' })).toBeNull();
  });
});

describe('A4: injecting shell integration', () => {
  const profile = (id: string, executable: string, args: string[] = []): ShellProfile => ({
    id,
    name: id,
    executable,
    args,
  });

  it('knows the supported shells', () => {
    expect(shellKind(profile('pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'))).toBe('powershell');
    expect(shellKind(profile('x', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'))).toBe('powershell');
    expect(shellKind(profile('git-bash', 'C:\\Program Files\\Git\\bin\\bash.exe'))).toBe('bash');
    expect(shellKind(profile('cmd', 'C:\\Windows\\System32\\cmd.exe'))).toBe('cmd');
    expect(shellKind(profile('wsl', 'C:\\Windows\\System32\\wsl.exe'))).toBeNull();
  });

  it('PowerShell runs the script inline (no execution-policy problems) and stays open', () => {
    const r = applyShellIntegration(profile('pwsh', 'pwsh.exe', ['-NoLogo']), { enabled: true, scriptsDir, env: {} });
    expect(r.args.slice(0, 2)).toEqual(['-NoLogo', '-NoExit']);
    const i = r.args.indexOf('-EncodedCommand');
    expect(i).toBeGreaterThan(0);
    const script = Buffer.from(r.args[i + 1], 'base64').toString('utf16le');
    expect(script).toContain('133;A');
    expect(script).toContain('133;D');
    expect(r.args).not.toContain('-NoProfile'); // the user's profile still loads
  });

  it('Git Bash loads the init file (which emulates a login shell)', () => {
    const r = applyShellIntegration(profile('git-bash', 'bash.exe', ['--login', '-i']), {
      enabled: true,
      scriptsDir,
      env: {},
    });
    expect(r.args[0]).toBe('--init-file');
    expect(r.args[1]).toMatch(/unimux\.bash$/);
    expect(r.args[1]).not.toContain('\\');
    expect(r.args).toContain('-i');
    expect(r.args).not.toContain('--login');
    expect(fs.readFileSync(path.join(scriptsDir, 'unimux.bash'), 'utf8')).toContain('/etc/profile');
  });

  it('cmd gets markers in PROMPT, keeping the user prompt', () => {
    const r = applyShellIntegration(profile('cmd', 'cmd.exe'), { enabled: true, scriptsDir, env: { PROMPT: '$N$G' } });
    expect(r.env.PROMPT).toContain('$E]133;A$E\\');
    expect(r.env.PROMPT).toContain('$N$G');
    expect(r.env.PROMPT).toContain('$E]133;B$E\\');
    const plain = applyShellIntegration(profile('cmd', 'cmd.exe'), { enabled: true, scriptsDir, env: {} });
    expect(plain.env.PROMPT).toContain('$P$G');
  });

  it('changes nothing when disabled or for unknown shells', () => {
    const p = profile('pwsh', 'pwsh.exe', ['-NoLogo']);
    expect(applyShellIntegration(p, { enabled: false, scriptsDir, env: { A: '1' } })).toEqual({
      executable: 'pwsh.exe',
      args: ['-NoLogo'],
      env: { A: '1' },
    });
    const wsl = profile('wsl', 'wsl.exe');
    expect(applyShellIntegration(wsl, { enabled: true, scriptsDir, env: {} }).args).toEqual([]);
  });
});

// Real shells: run a failing and a succeeding command and read the exit codes back. Every
// shell must be installed: these never skip on Windows.
const winProfiles = process.platform === 'win32' ? detectShellProfiles() : [];

/** Text PowerShell prints for any error record, whatever the message language. */
const POWERSHELL_ERROR = /FullyQualifiedErrorId|CategoryInfo|ParameterBindingException|\+ ~~~|At line:\d+ char:\d+/;

describe.skipIf(process.platform !== 'win32')('A4: shell integration in real shells', () => {
  let pty: PtyManager | null = null;
  afterEach(() => {
    pty?.killAll();
    pty = null;
  });

  interface ShellRun {
    commands: Array<string | undefined>;
    codes: number[];
    marks: string[];
    output: string;
  }

  async function runShell(profileId: string, commands: string[]): Promise<ShellRun> {
    expect(winProfiles.map((p) => p.id), `${profileId} must be installed`).toContain(profileId);
    pty = new PtyManager();
    pty.configure({
      socketPath: 'unused',
      binDir: '',
      shellProfiles: winProfiles,
      defaultShellId: profileId,
      shellIntegration: { enabled: true, scriptsDir },
    });
    const run: ShellRun = { commands: [], codes: [], marks: [], output: '' };
    pty.on('data', (_sid: string, data: string) => {
      run.output += data;
    });
    pty.on('osc', (_sid: string, _ws: string, e: OscEvent) => {
      if (e.type === 'shell' && e.mark) run.marks.push(e.mark);
      if (e.type === 'shell' && e.mark === 'command-start') run.commands.push(e.command);
    });
    pty.on('shell', (_sid: string, change: { finished?: boolean; exitCode?: number }) => {
      if (change.finished && change.exitCode !== undefined) run.codes.push(change.exitCode);
    });
    pty.spawn({ surfaceId: 's1', workspaceId: 'w', paneId: 'p', cols: 120, rows: 30, shellProfileId: profileId });

    const waitFor = async (cond: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    };
    await waitFor(() => run.marks.includes('prompt-start'), 15000);
    for (const cmd of commands) {
      const before = run.codes.length;
      pty.write('s1', `${cmd}\r`);
      await waitFor(() => run.codes.length > before, 10000);
    }
    return run;
  }

  const powershells: Array<[string, string]> = [
    ['powershell', 'Windows PowerShell 5.1'],
    ['pwsh', 'PowerShell 7'],
  ];

  for (const [id, name] of powershells) {
    it(
      `${name}: starts without printing errors, emits every marker and reports real exit codes`,
      async () => {
        const run = await runShell(id, ['cmd /c exit 3', 'Write-Output ok']);
        expect(run.output).not.toMatch(POWERSHELL_ERROR);
        expect(run.output).not.toContain('PSReadLine');
        expect(run.marks).toContain('prompt-start');
        expect(run.marks).toContain('prompt-end');
        // Command start comes from the PSReadLine hook; it must work on every PSReadLine version.
        expect(run.marks.filter((m) => m === 'command-start')).toHaveLength(2);
        expect(run.codes).toEqual([3, 0]);
        // B1: the program name (only) comes with command start, so npm-installed agents
        // (running as node.exe) are still recognised.
        expect(run.commands).toEqual(['cmd', 'write-output']);
      },
      40000,
    );
  }

  it(
    'PowerShell: a quoted program path with spaces gives the program name',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux dir with spaces '));
      fs.writeFileSync(path.join(dir, 'claude.cmd'), '@exit /b 0\r\n');
      const exe = path.join(dir, 'claude.cmd');
      const run = await runShell('powershell', [`& "${exe}" --version`, `& '${exe}'`]);
      expect(run.commands).toEqual(['claude', 'claude']);
    },
    40000,
  );

  it(
    'Git Bash reports real exit codes',
    async () => {
      expect((await runShell('git-bash', ['(exit 4)', 'true'])).codes).toEqual([4, 0]);
    },
    40000,
  );
});
