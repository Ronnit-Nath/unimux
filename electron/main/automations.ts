import { spawn, execFile } from 'node:child_process';
import { automationEnv, type AutomationDef, type AutomationEvent } from '../../src/shared/automations';

/** E10: one automation hook's run. Runs in the host. */
export interface AutomationResult {
  code: number | null;
  /** stdout and stderr, at most 4 KiB. */
  output: string;
  timedOut: boolean;
  error?: string;
}

const MAX_OUTPUT = 4096;

/**
 * Runs `command` through the system shell (cmd.exe /d /s /c on Windows) with the event's
 * variables added to the host's environment. Stopped (with its children) after `timeoutMs`.
 */
export function runAutomationCommand(command: string, extraEnv: Record<string, string>, timeoutMs = 30_000): Promise<AutomationResult> {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string' && !/^(ELECTRON_RUN_AS_NODE|UNIMUX_TOKEN)$/i.test(k)) env[k] = v;
    Object.assign(env, extraEnv);
    let child;
    try {
      child = spawn(command, { shell: true, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, output: '', timedOut: false, error: String(err) });
      return;
    }
    const add = (d: Buffer) => {
      if (output.length < MAX_OUTPUT) output = (output + d.toString('utf8')).slice(0, MAX_OUTPUT);
    };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, output, timedOut, error: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

/** Fires the enabled hooks for an event; at most 4 runs of one hook at a time. */
export class AutomationRunner {
  private running = new Map<string, number>();

  constructor(
    private readonly hooks: () => readonly AutomationDef[],
    private readonly log: (message: string) => void,
    private readonly run: typeof runAutomationCommand = runAutomationCommand,
  ) {}

  async fire(e: AutomationEvent): Promise<void> {
    const matching = this.hooks().filter((h) => h.enabled && h.event === e.event);
    await Promise.all(
      matching.map(async (h) => {
        const n = this.running.get(h.id) ?? 0;
        if (n >= 4) {
          this.log(`automation ${e.event}: ${h.command} skipped (4 runs still going)`);
          return;
        }
        this.running.set(h.id, n + 1);
        try {
          const r = await this.run(h.command, automationEnv(e));
          const how = r.timedOut ? 'stopped after 30 s' : r.error ? `failed: ${r.error}` : `exit ${r.code}`;
          const out = r.output.trim().split(/\r?\n/).slice(0, 3).join(' / ');
          this.log(`automation ${e.event}: ${h.command} -> ${how}${out ? ` (${out.slice(0, 300)})` : ''}`);
        } finally {
          this.running.set(h.id, (this.running.get(h.id) ?? 1) - 1);
        }
      }),
    );
  }
}
