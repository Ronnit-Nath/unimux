import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { GitStatusInfo, Workspace, WorkspaceMetadata } from '../../src/shared/types';
import { repoRootFromCommonDir } from './worktreeManager';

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

/** D1: folder -> its repo's main worktree. A folder's repo doesn't change, so it's asked once. */
const repoRootCache = new Map<string, string>();
const REPO_ROOT_CACHE_MAX = 500;

async function getRepoRoot(cwd: string): Promise<string | undefined> {
  const cached = repoRootCache.get(cwd);
  if (cached) return cached;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd,
      timeout: 2500,
      windowsHide: true,
    });
    const root = repoRootFromCommonDir(stdout);
    if (repoRootCache.size >= REPO_ROOT_CACHE_MAX) repoRootCache.clear();
    repoRootCache.set(cwd, root);
    return root;
  } catch {
    return undefined;
  }
}

/** D2: commits on HEAD that `baseBranch` doesn't have, or undefined when that branch is gone. */
async function getAheadOfBase(cwd: string, baseBranch: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-list', '--count', `refs/heads/${baseBranch}..HEAD`], {
      cwd,
      timeout: 2500,
      windowsHide: true,
    });
    const n = Number(stdout.trim());
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where a workspace's git status is read. A worktree workspace (D1) always reports its worktree
 * (the workspace's folder follows the focused terminal's cd, which may leave the repo) and its
 * commits ahead of the base branch (D2); any other workspace reports its folder.
 */
export function gitTarget(ws: Pick<Workspace, 'cwd' | 'worktree'>): { cwd: string; baseBranch?: string } {
  if (!ws.worktree) return { cwd: ws.cwd };
  return { cwd: ws.worktree.path, ...(ws.worktree.baseBranch ? { baseBranch: ws.worktree.baseBranch } : {}) };
}

/** `baseBranch` (worktree workspaces, D1): also count the commits it doesn't have (D2). */
export async function getGitStatus(cwd: string, baseBranch?: string): Promise<GitStatusInfo | undefined> {
  if (!cwd || !fs.existsSync(cwd)) return undefined;
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '-b'], {
      cwd,
      timeout: 2500,
      windowsHide: true,
    });
    const status = parseGitStatusPorcelain(stdout);
    if (!status) return undefined;
    const [repoRoot, aheadOfBase] = await Promise.all([
      getRepoRoot(cwd),
      baseBranch ? getAheadOfBase(cwd, baseBranch) : Promise.resolve(undefined),
    ]);
    return {
      ...status,
      ...(repoRoot ? { repoRoot } : {}),
      ...(aheadOfBase !== undefined ? { aheadOfBase } : {}),
    };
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

export interface ProcessEntry {
  pid: number;
  ppid: number;
  name: string;
}

function parseProcessLines(stdout: string): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (Number.isFinite(pid) && Number.isFinite(ppid)) {
      entries.push({ pid, ppid, name: parts.slice(2).join('|') });
    }
  }
  return entries;
}

/** One-shot process table (fallback when the long-lived helper can't run). */
async function getProcessTreeOnce(): Promise<ProcessEntry[]> {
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
      return parseProcessLines(stdout);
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

/**
 * Windows helper: one hidden powershell.exe, started once, that compiles a tiny Toolhelp32
 * snapshot class and prints the process table each time it reads a line on stdin. Much
 * cheaper than starting powershell.exe and querying WMI on every poll.
 */
const HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class UnimuxProcs {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32W {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PROCESSENTRY32W e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PROCESSENTRY32W e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string Snapshot() {
    var sb = new StringBuilder();
    IntPtr h = CreateToolhelp32Snapshot(2, 0);
    if (h == new IntPtr(-1)) return "";
    try {
      var e = new PROCESSENTRY32W();
      e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
      if (Process32FirstW(h, ref e)) {
        do { sb.Append(e.th32ProcessID).Append('|').Append(e.th32ParentProcessID).Append('|').Append(e.szExeFile).Append('\\n'); }
        while (Process32NextW(h, ref e));
      }
    } finally { CloseHandle(h); }
    return sb.ToString();
  }
}
'@
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null -or $line -eq 'exit') { break }
  [Console]::Out.Write([UnimuxProcs]::Snapshot())
  [Console]::Out.WriteLine('END')
  [Console]::Out.Flush()
}
`;

const HELPER_TIMEOUT_MS = 8000;

export class ProcessSnapshotter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<boolean> | null = null;
  private buffer = '';
  private waiting: ((lines: string | null) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private failed = false;

  get helperPid(): number | undefined {
    return this.child?.pid;
  }

  snapshot(): Promise<ProcessEntry[]> {
    const run = this.queue.then(() => this.snapshotNow());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async snapshotNow(): Promise<ProcessEntry[]> {
    if (process.platform !== 'win32' || this.failed) return getProcessTreeOnce();
    if (!(await this.ensureHelper())) return getProcessTreeOnce();
    const out = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        resolve(null);
      }, HELPER_TIMEOUT_MS);
      this.waiting = (text) => {
        clearTimeout(timer);
        resolve(text);
      };
      this.child!.stdin.write('snap\n');
    });
    if (out === null) {
      this.dispose();
      return getProcessTreeOnce();
    }
    return parseProcessLines(out);
  }

  private ensureHelper(): Promise<boolean> {
    if (this.child && this.ready) return this.ready;
    const encoded = Buffer.from(HELPER_SCRIPT, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.buffer = '';
    child.stderr.resume();
    child.on('error', () => this.onHelperGone(child, true));
    child.on('exit', () => this.onHelperGone(child, false));
    // Don't keep the app (or a test run) alive just for the helper.
    child.unref();
    (child.stdin as unknown as { unref?: () => void }).unref?.();
    (child.stdout as unknown as { unref?: () => void }).unref?.();
    (child.stderr as unknown as { unref?: () => void }).unref?.();

    this.ready = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.failed = true;
        this.dispose();
        resolve(false);
      }, HELPER_TIMEOUT_MS * 2);
      let started = false;
      child.stdout.on('data', (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8');
        if (!started) {
          const nl = this.buffer.indexOf('READY');
          if (nl === -1) return;
          started = true;
          clearTimeout(timer);
          this.buffer = this.buffer.slice(this.buffer.indexOf('\n', nl) + 1);
          resolve(true);
        }
        const end = this.buffer.indexOf('END\n') !== -1 ? this.buffer.indexOf('END\n') : this.buffer.indexOf('END\r\n');
        if (end !== -1 && this.waiting) {
          const text = this.buffer.slice(0, end);
          this.buffer = '';
          const w = this.waiting;
          this.waiting = null;
          w(text);
        }
      });
      child.on('exit', () => {
        clearTimeout(timer);
        if (!started) {
          // Add-Type blocked (e.g. constrained language mode): use the one-shot fallback.
          this.failed = true;
          resolve(false);
        }
      });
    });
    return this.ready;
  }

  private onHelperGone(child: ChildProcessWithoutNullStreams, error: boolean): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = null;
    if (error) this.failed = true;
    const w = this.waiting;
    this.waiting = null;
    w?.(null);
  }

  dispose(): void {
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (child) {
      try {
        child.stdin.end('exit\n');
      } catch {
        // already closed
      }
      child.kill();
    }
  }
}

function childrenByParent(entries: ProcessEntry[]): Map<number, ProcessEntry[]> {
  const map = new Map<number, ProcessEntry[]>();
  for (const entry of entries) {
    const arr = map.get(entry.ppid);
    if (arr) arr.push(entry);
    else map.set(entry.ppid, [entry]);
  }
  return map;
}

const IGNORED_CHILDREN = new Set(['conhost.exe', 'openconsole.exe']);

/** The deepest descendant of `rootPid` (the program in front), or undefined for the shell itself. */
export function pickForeground(rootPid: number, entries: ProcessEntry[]): string | undefined {
  const byParent = childrenByParent(entries);
  let current = rootPid;
  let name: string | undefined;
  const seen = new Set<number>([rootPid]);
  for (;;) {
    const kids = (byParent.get(current) ?? []).filter(
      (c) => !IGNORED_CHILDREN.has(c.name.toLowerCase()) && !seen.has(c.pid),
    );
    if (kids.length === 0) return name;
    const next = kids[kids.length - 1];
    seen.add(next.pid);
    current = next.pid;
    name = next.name.replace(/\.exe$/i, '');
  }
}

/**
 * The first known agent (B1) on the foreground chain below `rootPid`. An agent running a tool
 * (claude -> bash -> git) is still the agent in front, so the whole chain is searched.
 */
export function pickAgent(rootPid: number, entries: ProcessEntry[], agentNames: readonly string[]): string | undefined {
  if (agentNames.length === 0) return undefined;
  const byParent = childrenByParent(entries);
  const wanted = new Set(agentNames.map((n) => n.toLowerCase()));
  let current = rootPid;
  const seen = new Set<number>([rootPid]);
  for (;;) {
    const kids = (byParent.get(current) ?? []).filter(
      (c) => !IGNORED_CHILDREN.has(c.name.toLowerCase()) && !seen.has(c.pid),
    );
    if (kids.length === 0) return undefined;
    const next = kids[kids.length - 1];
    const name = next.name.toLowerCase().replace(/\.exe$/, '');
    if (wanted.has(name)) return name;
    seen.add(next.pid);
    current = next.pid;
  }
}

/** Every 4th tick while all shells sit at a prompt; every tick otherwise. */
const IDLE_POLL_EVERY = 4;

/**
 * With shell integration a shell at its prompt has no foreground program, so the process
 * table only needs refreshing often while something runs (or a shell reports nothing).
 * The occasional idle poll still catches background jobs that open ports.
 */
export function shouldPollProcessTree(phases: string[], tick: number): boolean {
  if (phases.length === 0) return false;
  if (phases.some((p) => p !== 'prompt')) return true;
  return tick % IDLE_POLL_EVERY === 0;
}

function collectDescendantPids(rootPids: number[], entries: ProcessEntry[]): { pids: Set<number>; leafName?: string } {
  const byParent = childrenByParent(entries);
  const visited = new Set<number>();
  const queue = [...rootPids];
  let leafName: string | undefined;

  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (visited.has(pid)) continue;
    visited.add(pid);
    const children = byParent.get(pid) ?? [];
    for (const child of children) {
      if (!visited.has(child.pid)) {
        queue.push(child.pid);
        // Ignore helper conhost.exe when reporting active foreground child process
        if (!IGNORED_CHILDREN.has(child.name.toLowerCase())) {
          leafName = child.name.replace(/\.exe$/i, '');
        }
      }
    }
  }
  return { pids: visited, leafName };
}

export async function collectWorkspaceMetadata(
  workspaces: Array<{ id: string; cwd: string; baseBranch?: string; surfaces: Array<{ surfaceId: string; pid: number }> }>,
  procEntries: ProcessEntry[],
  agentNames: readonly string[] = [],
): Promise<Record<string, WorkspaceMetadata>> {
  // One git status per folder (and base branch, for D1 worktree workspaces).
  const gitKey = (w: { cwd: string; baseBranch?: string }) => `${w.cwd}\0${w.baseBranch ?? ''}`;
  const unique = new Map(workspaces.filter((w) => w.cwd).map((w) => [gitKey(w), w]));
  const gitByCwd = new Map<string, GitStatusInfo | undefined>();

  await Promise.all(
    Array.from(unique, async ([key, w]) => {
      gitByCwd.set(key, await getGitStatus(w.cwd, w.baseBranch));
    }),
  );

  const listeningPorts = await getListeningTcpPorts();

  const result: Record<string, WorkspaceMetadata> = {};
  for (const ws of workspaces) {
    const { pids, leafName } = collectDescendantPids(
      ws.surfaces.map((s) => s.pid),
      procEntries,
    );
    const portSet = new Set<number>();
    const portPids: Record<number, number> = {};
    for (const lp of listeningPorts) {
      if (pids.has(lp.pid)) {
        portSet.add(lp.port);
        portPids[lp.port] ??= lp.pid;
      }
    }
    const foreground: Record<string, string> = {};
    const agents: Record<string, string> = {};
    for (const s of ws.surfaces) {
      const name = pickForeground(s.pid, procEntries);
      if (name) foreground[s.surfaceId] = name;
      const agent = pickAgent(s.pid, procEntries, agentNames);
      if (agent) agents[s.surfaceId] = agent;
    }
    result[ws.id] = {
      git: gitByCwd.get(gitKey(ws)),
      ports: Array.from(portSet).sort((a, b) => a - b),
      ...(portSet.size > 0 ? { portPids } : {}),
      activeProcess: leafName,
      ...(Object.keys(foreground).length > 0 ? { foreground } : {}),
      ...(Object.keys(agents).length > 0 ? { agents } : {}),
    };
  }

  return result;
}
