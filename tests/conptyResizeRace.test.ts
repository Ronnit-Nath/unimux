import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PtyManager } from '../electron/main/ptyManager';

/**
 * Resizing while a program streams output must not lose lines from the host's screen model
 * (its replay and read-screen). Found in the review follow-up: an agent streaming 600 lines
 * while the window was resized every 120 ms lost lines from the host's copy although every
 * line was in the PTY's output. ConPTY sends output laid out for the old size until it applies
 * a resize; parsed at the new size, a newline there doesn't scroll and ConPTY's repaint then
 * overwrites a line. (Resizes many times a second can still lose lines another way: see
 * ROADMAP F.)
 */

const TOTAL = 1500;

describe.runIf(process.platform === 'win32')('ConPTY resize during output', () => {
  it('the screen model keeps every line', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-race-'));
    const script = path.join(dir, 'stream.js');
    fs.writeFileSync(
      script,
      String.raw`let i = 0; const t = setInterval(() => { for (let k = 0; k < 5; k++) { i++; process.stdout.write('\x1b[32mline ' + i + '\x1b[0m of TOTAL: some output text\r\n'); }
       if (i >= TOTAL) { clearInterval(t); process.stdout.write('ALL-DONE\r\n'); setTimeout(() => {}, 60000); } }, 4);`.replace(/TOTAL/g, String(TOTAL)),
    );
    const pty = new PtyManager();
    pty.configure({
      socketPath: '',
      binDir: '',
      shellProfiles: [{ id: 'node', name: 'node', executable: process.execPath, args: [script] }],
      defaultShellId: 'node',
    });
    pty.spawn({ surfaceId: 'surf_race', workspaceId: 'ws', paneId: 'p', cols: 100, rows: 30 });
    const sizes: Array<[number, number]> = [[120, 40], [90, 25], [130, 45], [80, 22], [110, 35], [100, 30]];
    let i = 0;
    const resizer = setInterval(() => {
      const [c, r] = sizes[i++ % sizes.length];
      pty.resize('surf_race', c, r);
    }, 120);
    try {
      const deadline = Date.now() + 30000;
      while (!(await pty.readScreen('surf_race', 50)).includes('ALL-DONE') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      clearInterval(resizer);
      const text = await pty.readScreen('surf_race', 5000);
      const seen = new Set([...text.matchAll(/^line (\d+) of/gm)].map((m) => Number(m[1])));
      const missing = Array.from({ length: TOTAL }, (_, k) => k + 1).filter((k) => !seen.has(k));
      expect(text).toContain('ALL-DONE');
      expect(missing).toEqual([]);
    } finally {
      clearInterval(resizer);
      pty.killAll();
    }
  }, 60000);
});
