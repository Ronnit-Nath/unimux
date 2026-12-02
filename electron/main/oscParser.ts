export type ShellMark = 'prompt-start' | 'prompt-end' | 'command-start' | 'command-finished';

export interface OscEvent {
  type: 'title' | 'cwd' | 'notify' | 'progress' | 'bell' | 'shell';
  /** Shell integration (OSC 133 / 633) marker, for type 'shell'. */
  mark?: ShellMark;
  /** Exit code reported with 'command-finished', when the shell knows it. */
  exitCode?: number;
  /**
   * With 'command-start': the program's name only ("claude"), from Unimux's own shell
   * integration (133;C;unimux-cmd=<name>). Never the command line.
   */
  command?: string;
  title?: string;
  body?: string;
  cwd?: string;
  progress?: number | null; // 0..1, or null to clear
  level?: 'info' | 'warn' | 'error';
}

function decodeFileUriToPath(uri: string): string | null {
  try {
    const trimmed = uri.trim();
    if (!trimmed.startsWith('file://')) {
      return trimmed || null;
    }
    const url = new URL(trimmed);
    let pathname = decodeURIComponent(url.pathname);
    // On Windows file:///C:/Users/... -> /C:/Users/...
    if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1).replace(/\//g, '\\');
    }
    return pathname || null;
  } catch {
    return null;
  }
}

/**
 * Stateful streaming parser for OSC (0, 2, 7, 9, 99, 777) and standalone BEL events
 * across arbitrary PTY chunk boundaries.
 */
export class OscStreamParser {
  private buffer = '';

  push(chunk: string): OscEvent[] {
    const events: OscEvent[] = [];
    this.buffer += chunk;

    // Prevent unbounded growth if an unclosed OSC sequence appears.
    if (this.buffer.length > 65536) {
      this.buffer = this.buffer.slice(-8192);
    }

    let i = 0;
    while (i < this.buffer.length) {
      const ch = this.buffer[i];

      // Check for ESC ] (OSC start)
      if (ch === '\x1b' && i + 1 < this.buffer.length && this.buffer[i + 1] === ']') {
        const start = i + 2;
        let end = -1;
        let termLen = 0;

        for (let j = start; j < this.buffer.length; j++) {
          const c = this.buffer[j];
          if (c === '\x07') {
            end = j;
            termLen = 1;
            break;
          }
          if (c === '\x1b' && j + 1 < this.buffer.length && this.buffer[j + 1] === '\\') {
            end = j;
            termLen = 2;
            break;
          }
        }

        if (end === -1) {
          // Incomplete OSC sequence; preserve from ESC ] onwards for next chunk.
          this.buffer = this.buffer.slice(i);
          return events;
        }

        const payload = this.buffer.slice(start, end);
        const parsed = this.parseOscPayload(payload);
        if (parsed) events.push(parsed);
        i = end + termLen;
        continue;
      }

      // If ESC is at the very end of the chunk, wait for the next character.
      if (ch === '\x1b' && i === this.buffer.length - 1) {
        this.buffer = '\x1b';
        return events;
      }

      // Standalone BEL (outside OSC)
      if (ch === '\x07') {
        events.push({ type: 'bell' });
      }

      i++;
    }

    this.buffer = '';
    return events;
  }

  private parseOscPayload(payload: string): OscEvent | null {
    const semiIdx = payload.indexOf(';');
    if (semiIdx === -1) return null;

    const code = payload.slice(0, semiIdx);
    const rest = payload.slice(semiIdx + 1);

    if (code === '133' || code === '633') {
      return parseShellIntegration(code, rest);
    }

    if (code === '0' || code === '2') {
      const title = rest.trim();
      if (!title) return null;
      return { type: 'title', title };
    }

    if (code === '7') {
      const cwd = decodeFileUriToPath(rest);
      if (!cwd) return null;
      return { type: 'cwd', cwd };
    }

    if (code === '9') {
      // ConEmu / Windows Terminal OSC 9;4;state;progress
      if (rest.startsWith('4;')) {
        const parts = rest.split(';');
        const state = Number(parts[1] ?? '0');
        const pct = Number(parts[2] ?? '0');
        if (state === 0) {
          return { type: 'progress', progress: null };
        }
        if (state === 1 || state === 2 || state === 4) {
          const clamped = Math.max(0, Math.min(1, (Number.isFinite(pct) ? pct : 0) / 100));
          return {
            type: 'progress',
            progress: clamped,
            level: state === 2 ? 'error' : state === 4 ? 'warn' : 'info',
          };
        }
        if (state === 3) {
          return { type: 'progress', progress: 0.5, level: 'info' };
        }
        return null;
      }
      // Windows Terminal OSC 9;9;"C:\path" (current working directory)
      if (rest.startsWith('9;')) {
        const rawPath = rest.slice(2).trim().replace(/^"(.*)"$/, '$1');
        if (rawPath) {
          return { type: 'cwd', cwd: rawPath };
        }
        return null;
      }
      // iTerm2 OSC 9;message
      const body = rest.trim();
      if (!body) return null;
      return { type: 'notify', title: 'Terminal Notification', body };
    }

    if (code === '99') {
      // Kitty notification: OSC 99;meta;body
      const secondSemi = rest.indexOf(';');
      if (secondSemi === -1) {
        const body = rest.trim();
        return body ? { type: 'notify', title: 'Notification', body } : null;
      }
      const metaStr = rest.slice(0, secondSemi);
      const body = rest.slice(secondSemi + 1).trim();
      let title = 'Notification';
      for (const pair of metaStr.split(':')) {
        const [k, v] = pair.split('=');
        if (k === 'p' && v === 'title' && body) {
          return { type: 'title', title: body };
        }
        if (k === 't' && v) {
          title = v;
        }
      }
      return body ? { type: 'notify', title, body } : null;
    }

    if (code === '777') {
      // rxvt / Ghostty: OSC 777;notify;title;body
      const parts = rest.split(';');
      if (parts[0] === 'notify') {
        const title = (parts[1] ?? 'Notification').trim() || 'Notification';
        const body = parts.slice(2).join(';').trim();
        return { type: 'notify', title, body };
      }
    }

    return null;
  }
}

const SHELL_MARKS: Record<string, ShellMark> = {
  A: 'prompt-start',
  B: 'prompt-end',
  C: 'command-start',
  D: 'command-finished',
};

/**
 * FinalTerm / VS Code shell integration: OSC 133;A|B|C|D[;exit] and OSC 633 (same letters,
 * plus 633;P;Cwd=<path>). Command lines (633;E) are deliberately not kept.
 */
function parseShellIntegration(code: string, rest: string): OscEvent | null {
  const parts = rest.split(';');
  const letter = parts[0];
  if (code === '633' && letter === 'P') {
    const prop = parts.slice(1).join(';');
    if (prop.startsWith('Cwd=') && prop.length > 4) return { type: 'cwd', cwd: prop.slice(4) };
    return null;
  }
  const mark = SHELL_MARKS[letter];
  if (!mark) return null;
  if (mark === 'command-finished' && parts[1] !== undefined && /^-?\d+$/.test(parts[1])) {
    return { type: 'shell', mark, exitCode: Number(parts[1]) };
  }
  if (mark === 'command-start') {
    const opt = parts.slice(1).find((p) => p.startsWith('unimux-cmd='));
    const name = opt?.slice('unimux-cmd='.length);
    if (name && /^[a-z0-9._-]{1,64}$/.test(name)) return { type: 'shell', mark, command: name };
  }
  return { type: 'shell', mark };
}

const ANSI_REGEX =
  // eslint-disable-next-line no-control-regex
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}
