/**
 * Terminal tab titles: "<folder> · <shell>" (e.g. "Jane Doe · powershell"), following the
 * cwd, unless a program running in the terminal sets a title of its own. Titles a shell sets
 * for itself (ConPTY reports the executable path; Git Bash's prompt sets "MINGW64:<cwd>") say
 * nothing the default title doesn't, so they're ignored.
 */

/** "C:\...\powershell.exe" -> "powershell". */
export function shellLabel(executable: string): string {
  const base = executable.split(/[\\/]/).pop() ?? executable;
  return base.replace(/\.exe$/i, '').toLowerCase();
}

/** Last folder of a Windows or POSIX path; a drive or filesystem root is kept as is. */
export function folderLabel(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed) return 'Terminal';
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return trimmed; // "/" or "\\"
  if (parts.length === 1 && /^[a-z]:$/i.test(parts[0])) return `${parts[0]}\\`;
  return parts[parts.length - 1];
}

export function autoTerminalTitle(cwd: string, shellName: string | undefined): string {
  const folder = folderLabel(cwd);
  return shellName ? `${folder} · ${shellName}` : folder;
}

const EXE_PATH = /^(?:[a-z]:[\\/]|\\\\|\/).*\.exe(?:\s|$)/i;
const BARE_EXE = /^[\w.-]+\.exe$/i;
const MSYS_CWD = /^(?:MINGW(?:32|64)|MSYS|UCRT64|CLANG(?:32|64|ARM64)):/;

/** A title the shell set about itself (its exe path, an MSYS cwd title), or an empty one. */
export function isShellDefaultTitle(title: string): boolean {
  const t = title.trim().replace(/^Administrator:\s*/i, '');
  if (!t) return true;
  return EXE_PATH.test(t) || BARE_EXE.test(t) || MSYS_CWD.test(t);
}
