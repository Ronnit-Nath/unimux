import fs from 'node:fs';
import path from 'node:path';
import type { RendererErrorReport } from '../../src/shared/types';

const LOG_MAX_BYTES = 1024 * 1024;

/**
 * An append-only log file in the user data folder (`host.log` for the host, `main.log` for
 * Electron main). Past 1 MiB it moves to `<name>.old` and starts over. Plain Node: the host
 * uses it too, and must never import Electron. Logging never throws.
 */
export function createFileLog(userDataDir: string, name: string): (message: string) => void {
  const file = path.join(userDataDir, name);
  return (message) => {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, `${file}.old`);
      fs.appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}\n`);
    } catch {
      // logging must never take the process down
    }
  };
}


/**
 * Renderer errors as main.log lines, at most `limit` per minute: a panel that crashes on
 * every state push (4.5 s poll) or a stream of rejections mustn't fill the log. The first
 * report after a quiet minute says how many were left out.
 */
export class RendererErrorLog {
  private windowStart = 0;
  private count = 0;
  private dropped = 0;

  constructor(
    private readonly write: (message: string) => void,
    private readonly limit = 20,
    private readonly now: () => number = Date.now,
  ) {}

  report(r: RendererErrorReport): void {
    const t = this.now();
    if (t - this.windowStart >= 60_000) {
      if (this.dropped > 0) this.write(`renderer: ${this.dropped} more error(s) not logged`);
      this.windowStart = t;
      this.count = 0;
      this.dropped = 0;
    }
    if (this.count >= this.limit) {
      this.dropped++;
      return;
    }
    this.count++;
    const lines = [`renderer error in ${r.source}: ${r.message}`];
    if (r.stack) lines.push(indent(r.stack, '  '));
    if (r.componentStack) lines.push('  component stack:', indent(r.componentStack, '    '));
    this.write(lines.join('\n'));
  }
}

function indent(text: string, pad: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => pad + l)
    .join('\n');
}
