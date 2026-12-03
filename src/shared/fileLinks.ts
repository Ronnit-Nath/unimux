import { commandProgram } from './agents';

/**
 * E6: smart links. File paths with a line number in terminal output (`src/a.ts:42:7`,
 * `D:\code\b.ts:10`, TypeScript's `src/a.ts(12,5)`); Ctrl+click opens them in the editor.
 * Pure: bundled into the renderer.
 */

export interface FileLink {
  /** Character range in the line (end exclusive). */
  start: number;
  end: number;
  path: string;
  line: number;
  col?: number;
}

// A path: an optional drive or ./ ../ start, then name parts joined by / or \, ending in a name
// with an extension that starts with a letter (so 1.2.3 and 12:30 aren't paths).
const PATH = String.raw`(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\\/])?(?:[\w@.$~+\-]+[\\/])*[\w@$~+\-][\w@.$~+\-]*\.[A-Za-z][A-Za-z0-9]{0,9}`;
const LINK_RE = new RegExp(String.raw`(${PATH})(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))`, 'g');

export function findFileLinks(text: string): FileLink[] {
  const out: FileLink[] = [];
  LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINK_RE.exec(text))) {
    const start = m.index;
    const before = text.slice(Math.max(0, start - 3), start);
    // Part of a URL (scheme://host/... or a longer word): not a file path.
    if (/:\/\/?$/.test(before) || /[\w/\\.:]$/.test(text.slice(start - 1, start))) continue;
    const rest = text.slice(0, start);
    if (/[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(rest)) continue;
    const line = Number(m[2] ?? m[4]);
    const colText = m[3] ?? m[5];
    if (!line) continue;
    out.push({ start, end: start + m[0].length, path: m[1], line, ...(colText ? { col: Number(colText) } : {}) });
  }
  return out;
}

const isAbsolute = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/');

/** An absolute path for a link: relative ones against the pane's folder, `.` and `..` resolved. */
export function resolveLinkPath(p: string, cwd: string): string {
  const windows = /^[A-Za-z]:/.test(cwd) || /^[A-Za-z]:/.test(p) || cwd.includes('\\');
  const sep = windows ? '\\' : '/';
  const full = isAbsolute(p) ? p : `${cwd.replace(/[\\/]+$/, '')}${sep}${p}`;
  const prefix = /^[A-Za-z]:/.test(full) ? full.slice(0, 2) : full.startsWith('/') ? '' : '';
  const parts: string[] = [];
  for (const part of full.slice(prefix.length).split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return windows ? `${prefix}\\${parts.join('\\')}` : `/${parts.join('/')}`;
}

const EDITOR_NAMES: Record<string, string> = {
  code: 'VS Code',
  'code-insiders': 'VS Code Insiders',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  codium: 'VSCodium',
  vscodium: 'VSCodium',
};

/** "VS Code" for `code`, else the editor's program name (pane menu: "Open in VS Code"). */
export function editorLabel(editorCommand: string): string {
  const program = commandProgram(editorCommand || 'code');
  return EDITOR_NAMES[program] ?? program;
}
