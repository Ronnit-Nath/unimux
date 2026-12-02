import fs from 'node:fs';
import path from 'node:path';
import type { ShellProfile } from '../../src/shared/types';
import type { OscEvent } from './oscParser';

/**
 * Shell integration (A4): make shells emit OSC 133 prompt / command markers with exit codes
 * (and OSC 9;9 cwd), so Unimux knows when a command starts and how it ended. The scripts
 * live in <project>/shell-integration/.
 */

export const SHELL_INTEGRATION_DIR_NAME = 'shell-integration';

export type ShellKind = 'powershell' | 'bash' | 'cmd';

export function shellKind(profile: ShellProfile): ShellKind | null {
  const exe = path.win32.basename(profile.executable).toLowerCase();
  if (exe === 'pwsh.exe' || exe === 'powershell.exe' || exe === 'pwsh' || exe === 'powershell') return 'powershell';
  if (exe === 'bash.exe' || (process.platform === 'win32' && exe === 'bash')) return 'bash';
  if (exe === 'cmd.exe') return 'cmd';
  return null;
}

export interface ShellLaunch {
  executable: string;
  args: string[];
  env: Record<string, string>;
}

const scriptCache = new Map<string, string>();
function readScript(file: string): string {
  let text = scriptCache.get(file);
  if (text === undefined) {
    text = fs.readFileSync(file, 'utf8');
    scriptCache.set(file, text);
  }
  return text;
}

/**
 * How to launch `profile` with integration:
 *  - PowerShell: `-NoExit -EncodedCommand <script>`. Inline, so execution policy doesn't
 *    apply, and the user's profile still loads first (the script wraps its prompt).
 *  - Git Bash: `--init-file unimux.bash -i`; the script sources the login files itself.
 *  - cmd: markers in PROMPT (cmd can't report exit codes there).
 * Anything else (WSL, unknown shells), or `enabled: false`, launches unchanged.
 */
export function applyShellIntegration(
  profile: ShellProfile,
  opts: { enabled: boolean; scriptsDir: string; env: Record<string, string> },
): ShellLaunch {
  const plain: ShellLaunch = { executable: profile.executable, args: [...profile.args], env: opts.env };
  if (!opts.enabled) return plain;
  const kind = shellKind(profile);
  try {
    if (kind === 'powershell') {
      const script = readScript(path.join(opts.scriptsDir, 'unimux.ps1'));
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const base = profile.args.filter((a) => a.toLowerCase() !== '-noexit');
      return { ...plain, args: [...base, '-NoExit', '-EncodedCommand', encoded] };
    }
    if (kind === 'bash') {
      const file = path.join(opts.scriptsDir, 'unimux.bash');
      if (!fs.existsSync(file)) return plain;
      const rest = profile.args.filter((a) => a !== '--login' && a !== '-l' && a !== '-i');
      // MSYS bash opens Windows paths reliably with forward slashes.
      return { ...plain, args: ['--init-file', file.replace(/\\/g, '/'), ...rest, '-i'] };
    }
    if (kind === 'cmd') {
      const promptKey = Object.keys(opts.env).find((k) => k.toUpperCase() === 'PROMPT') ?? 'PROMPT';
      const user = opts.env[promptKey] || '$P$G';
      const st = '$E\\';
      const prompt = `$E]133;D${st}$E]9;9;$P${st}$E]133;A${st}${user}$E]133;B${st}`;
      const env = { ...opts.env };
      delete env[promptKey];
      env.PROMPT = prompt;
      return { ...plain, env };
    }
  } catch {
    return plain;
  }
  return plain;
}

export type ShellPhase = 'unknown' | 'prompt' | 'running';

export interface ShellChange {
  phase: 'prompt' | 'running';
  /** With 'running': the program's name, when the shell reported it (PowerShell). */
  command?: string;
  /** A command that had started has now ended. */
  finished?: true;
  exitCode?: number;
}

/**
 * Turns the marker stream into command lifecycle changes. A finish marker only counts after a
 * command-start (pressing Enter on an empty line, or cmd's every-prompt marker, isn't a command).
 */
export class ShellTracker {
  phase: ShellPhase = 'unknown';
  lastExitCode: number | undefined;

  push(ev: OscEvent): ShellChange | null {
    if (ev.type !== 'shell' || !ev.mark) return null;
    switch (ev.mark) {
      case 'command-start':
        if (this.phase === 'running') return null;
        this.phase = 'running';
        return ev.command ? { phase: 'running', command: ev.command } : { phase: 'running' };
      case 'command-finished':
        if (this.phase !== 'running') {
          if (this.phase === 'unknown') {
            this.phase = 'prompt';
            return { phase: 'prompt' };
          }
          return null;
        }
        this.phase = 'prompt';
        if (ev.exitCode === undefined) return { phase: 'prompt', finished: true };
        this.lastExitCode = ev.exitCode;
        return { phase: 'prompt', finished: true, exitCode: ev.exitCode };
      case 'prompt-start':
      case 'prompt-end': {
        if (this.phase === 'prompt') return null;
        const wasRunning = this.phase === 'running';
        this.phase = 'prompt';
        return wasRunning ? { phase: 'prompt', finished: true } : { phase: 'prompt' };
      }
      default:
        return null;
    }
  }
}
