import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { GitStatusInfo, WorkspaceMetadata } from '../../src/shared/types';

const execFileAsync = promisify(execFile);

export function parseGitStatusPorcelain(output: string): GitStatusInfo | undefined {
  const lines = output.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return undefined;

  const header = lines[0];
  if (!header.startsWith('## ')) return undefined;

  const branchPart = header.slice(3).trim();
  let branch = branchPart;
  let ahead = 0;
  let behind = 0;

  // Handle: "## No commits yet on main"
  if (branchPart.startsWith('No commits yet on ')) {
    branch = branchPart.slice('No commits yet on '.length).trim();
  } else {
    const bracketMatch = branchPart.match(/\[([^\]]+)\]/);
    if (bracketMatch) {
      const stats = bracketMatch[1];
      const aheadMatch = stats.match(/ahead (\d+)/);
      const behindMatch = stats.match(/behind (\d+)/);
      if (aheadMatch) ahead = Number(aheadMatch[1]);
      if (behindMatch) behind = Number(behindMatch[1]);
    }
    const dotIdx = branchPart.indexOf('...');
    if (dotIdx !== -1) {
      branch = branchPart.slice(0, dotIdx);
    } else {
      branch = branchPart.replace(/\s+\[[^\]]+\]$/, '');
    }
  }

  const dirty = lines.length > 1;
  return { branch, dirty, ahead, behind };
}

export async function getGitStatus(cwd: string): Promise<GitStatusInfo | undefined> {
  if (!cwd || !fs.existsSync(cwd)) return undefined;
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '-b'], {
      cwd,
      timeout: 2500,
      windowsHide: true,
    });
    return parseGitStatusPorcelain(stdout);
  } catch {
    return undefined;
  }
}

interface NetstatPort {
  port: number;
  pid: number;
}

async function getListeningTcpPorts(): Promise<NetstatPort[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'tcp'], {
        timeout: 2500,
        windowsHide: true,
      });
      const results: NetstatPort[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('TCP')) continue;
        const parts = trimmed.split(/\s+/);
        // Format: TCP 0.0.0.0:5173 0.0.0.0:0 LISTENING 12345
        if (parts.length < 5 || parts[3] !== 'LISTENING') continue;
        const addr = parts[1];
        const colonIdx = addr.lastIndexOf(':');
        if (colonIdx === -1) continue;
        const port = Number(addr.slice(colonIdx + 1));
        const pid = Number(parts[4]);
        if (Number.isFinite(port) && port > 0 && Number.isFinite(pid) && pid > 0) {
          results.push({ port, pid });
        }
      }
      return results;
    }

    const { stdout } = await execFileAsync('lsof', ['-iTCP', '-sTCP:LISTEN', '-nP', '-Fn'], {
      timeout: 2500,
    });
    const results: NetstatPort[] = [];
    let currentPid = 0;
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith('p')) {
        currentPid = Number(line.slice(1));
      } else if (line.startsWith('n') && currentPid > 0) {
        const colonIdx = line.lastIndexOf(':');
        if (colonIdx !== -1) {
          const port = Number(line.slice(colonIdx + 1));
          if (Number.isFinite(port) && port > 0) {
            results.push({ port, pid: currentPid });
          }
        }
      }
    }
    return results;
  } catch {
    return [];
  }
}

interface ProcessEntry {
  pid: number;
  ppid: number;
  name: string;
}

async function getProcessTree(): Promise<ProcessEntry[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }',
        ],
        { timeout: 4000, windowsHide: true },
      );
      const entries: ProcessEntry[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const parts = line.trim().split('|');
        if (parts.length < 3) continue;
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        const name = parts[2];
        if (Number.isFinite(pid) && Number.isFinite(ppid)) {
          entries.push({ pid, ppid, name });
        }
      }
      return entries;
    }

    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,comm='], { timeout: 2500 });
    const entries: ProcessEntry[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (match) {
        entries.push({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function collectDescendantPids(rootPids: number[], entries: ProcessEntry[]): { pids: Set<number>; leafName?: string } {
  const childrenByParent = new Map<number, ProcessEntry[]>();
  for (const entry of entries) {
    const arr = childrenByParent.get(entry.ppid);
    if (arr) arr.push(entry);
    else childrenByParent.set(entry.ppid, [entry]);
  }

  const visited = new Set<number>();
  const queue = [...rootPids];
  let leafName: string | undefined;

  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (visited.has(pid)) continue;
    visited.add(pid);
    const children = childrenByParent.get(pid) ?? [];
    for (const child of children) {
      if (!visited.has(child.pid)) {
        queue.push(child.pid);
        // Ignore helper conhost.exe when reporting active foreground child process
        if (child.name.toLowerCase() !== 'conhost.exe') {
          leafName = child.name.replace(/\.exe$/i, '');
        }
      }
    }
  }
  return { pids: visited, leafName };
}

export async function collectWorkspaceMetadata(
  workspaces: Array<{ id: string; cwd: string; rootPids: number[] }>,
): Promise<Record<string, WorkspaceMetadata>> {
  const uniqueCwds = Array.from(new Set(workspaces.map((w) => w.cwd).filter(Boolean)));
  const gitByCwd = new Map<string, GitStatusInfo | undefined>();

  await Promise.all(
    uniqueCwds.map(async (cwd) => {
      gitByCwd.set(cwd, await getGitStatus(cwd));
    }),
  );

  const [listeningPorts, procEntries] = await Promise.all([
    getListeningTcpPorts(),
    getProcessTree(),
  ]);

  const result: Record<string, WorkspaceMetadata> = {};
  for (const ws of workspaces) {
    const { pids, leafName } = collectDescendantPids(ws.rootPids, procEntries);
    const portSet = new Set<number>();
    for (const lp of listeningPorts) {
      if (pids.has(lp.pid)) {
        portSet.add(lp.port);
      }
    }
    result[ws.id] = {
      git: gitByCwd.get(ws.cwd),
      ports: Array.from(portSet).sort((a, b) => a - b),
      activeProcess: leafName,
    };
  }

  return result;
}
