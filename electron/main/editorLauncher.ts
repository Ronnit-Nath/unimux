import { spawn } from 'node:child_process';
import { commandProgram } from '../../src/shared/agents';
import { findOnPath } from './agentInstall';

/**
 * E13/E6: open a file (optionally at a line) in the configured editor (`settings.editorCommand`,
 * default "code"). VS Code-family editors get `-g file:line:col`; others get the file; a command
 * with `{file}` (and `{line}`, `{col}`) is used as a template. No shell parses file names: an
 * .exe is started directly, and a .cmd shim (code.cmd) runs through cmd.exe with every special
 * character escaped (cross-spawn's method), so a file named `a&b %PATH%.ts` can't run anything.
 */

export interface EditorTarget {
  path: string;
  line?: number;
  col?: number;
}

const GOTO_EDITORS = new Set(['code', 'code-insiders', 'cursor', 'windsurf', 'codium', 'vscodium']);

/** Splits a command line on spaces, keeping "quoted parts" together (quotes removed). */
export function splitCommandLine(command: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(command))) out.push(m[1] ?? m[2]);
  return out;
}

export function editorInvocation(editorCommand: string, target: EditorTarget): { program: string; args: string[] } {
  const tokens = splitCommandLine(editorCommand.trim() || 'code');
  const [program, ...rest] = tokens;
  if (rest.some((t) => t.includes('{file}'))) {
    const fill = (t: string) => {
      let s = t;
      if (target.line === undefined) s = s.replace(/:\{line\}/g, '').replace(/:\{col\}/g, '');
      if (target.col === undefined) s = s.replace(/:\{col\}/g, '');
      return s
        .replace(/\{file\}/g, target.path)
        .replace(/\{line\}/g, String(target.line ?? 1))
        .replace(/\{col\}/g, String(target.col ?? 1));
    };
    return { program, args: rest.map(fill) };
  }
  if (target.line !== undefined && GOTO_EDITORS.has(commandProgram(`"${program}"`))) {
    return { program, args: [...rest, '-g', `${target.path}:${target.line}${target.col !== undefined ? `:${target.col}` : ''}`] };
  }
  return { program, args: [...rest, target.path] };
}

const META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument for `cmd.exe /d /s /c "..."` (cross-spawn's escaping). */
export function cmdEscapeArgument(arg: string, doubleEscape: boolean): string {
  let s = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');
  s = `"${s}"`.replace(META, '^$1');
  return doubleEscape ? s.replace(META, '^$1') : s;
}

export function spawnPlan(
  resolved: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) {
    // A batch file passes its arguments on with %*, which cmd parses a second time: escape twice.
    const line = [resolved.replace(META, '^$1'), ...args.map((a) => cmdEscapeArgument(a, true))].join(' ');
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
  }
  return { file: resolved, args, windowsVerbatimArguments: false };
}

/** Starts the editor (detached); throws when its program isn't found. */
export function openInEditor(editorCommand: string, target: EditorTarget, env: NodeJS.ProcessEnv = process.env): void {
  const { program, args } = editorInvocation(editorCommand, target);
  const resolved = findOnPath(`"${program}"`, env);
  if (!resolved) {
    throw new Error(`${program} wasn't found on PATH. Set the editor in Settings -> Folders (e.g. code, cursor, or a full path).`);
  }
  const plan = spawnPlan(resolved, args);
  const child = spawn(plan.file, plan.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  });
  child.on('error', () => {});
  child.unref();
}
