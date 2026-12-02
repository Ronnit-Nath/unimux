import fs from 'node:fs';
import path from 'node:path';
import { PROTOCOL_VERSION } from './controlProtocol';

/**
 * `control.json` in the user data folder tells a CLI run outside Unimux where the pipe is
 * and holds the app credential. It's created owner-only (0600; on Windows the per-user
 * AppData ACL applies). Panes never read it: inside a pane the CLI uses UNIMUX_TOKEN.
 */
export interface ControlFileContents {
  protocol: number;
  socketPath: string;
  token: string;
  pid: number;
}

export function writeControlFile(
  filePath: string,
  info: { socketPath: string; token: string; pid: number },
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const contents: ControlFileContents = { protocol: PROTOCOL_VERSION, ...info };
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(contents, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function readControlFile(filePath: string): ControlFileContents | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ControlFileContents>;
    if (typeof raw.socketPath !== 'string' || typeof raw.token !== 'string') return null;
    return {
      protocol: typeof raw.protocol === 'number' ? raw.protocol : PROTOCOL_VERSION,
      socketPath: raw.socketPath,
      token: raw.token,
      pid: typeof raw.pid === 'number' ? raw.pid : 0,
    };
  } catch {
    return null;
  }
}

/** Removes the file only if it still belongs to `pid` (a newer instance may own it now). */
export function removeControlFile(filePath: string, pid: number): void {
  const current = readControlFile(filePath);
  if (current && current.pid !== pid) return;
  try {
    fs.unlinkSync(filePath);
  } catch {
    // already gone
  }
}
