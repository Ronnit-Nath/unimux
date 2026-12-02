import { describe, expect, it } from 'vitest';
import { ScreenModel } from '../electron/main/screenModel';
import { windowsPtyFor } from '../src/shared/windowsPty';

/**
 * ConPTY keeps its viewport's top line when the terminal grows taller and then repaints the
 * screen from its top (ESC[H). Plain xterm instead pulls lines down from scrollback when it
 * grows, so ConPTY's repaint landed 13 rows too high on a 24 -> 37 row resize and overwrote 13
 * lines of output for good. Found in the C1 live test: an agent streaming in a pane that was
 * still 80x24 (its window was hidden) lost lines 95-107 from the host's replay.
 */

const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

/**
 * What ConPTY sends after growing from 24 to 37 rows with lines 1..60 printed and the cursor on
 * the blank 24th row: its viewport keeps its top (line 38), so rows 1-23 are lines 38..60, rows
 * 24-37 are blank, and the cursor goes back to row 24.
 */
function conptyRepaintAfterGrow(): string {
  const viewport = lines(38, 60);
  return '\x1b[?25l\x1b[H' + viewport.map((l) => `${l}\x1b[K`).join('\r\n') + '\r\n\x1b[K'.repeat(14) + '\x1b[24;1H\x1b[?25h';
}

async function run(windowsPty: ReturnType<typeof windowsPtyFor>): Promise<number[]> {
  const model = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000, windowsPty });
  model.write(lines(1, 60).join('\r\n') + '\r\n');
  await model.flush();
  model.resize(80, 37);
  model.write(conptyRepaintAfterGrow());
  model.write('line 61\r\n');
  const text = await model.readScreen(1000);
  model.dispose();
  return text
    .split('\n')
    .map((l) => /^line (\d+)$/.exec(l.trim())?.[1])
    .filter(Boolean)
    .map(Number);
}

describe('ConPTY resize', () => {
  it('knows when the PTY is ConPTY and which Windows build runs it', () => {
    expect(windowsPtyFor('win32', '10.0.26200')).toEqual({ backend: 'conpty', buildNumber: 26200 });
    expect(windowsPtyFor('win32', 'garbage')).toEqual({ backend: 'conpty' });
    expect(windowsPtyFor('linux', '6.1.0')).toBeUndefined();
  });

  it("keeps every line when ConPTY repaints after the screen grows (the host's screen model)", async () => {
    expect(await run({ backend: 'conpty', buildNumber: 26200 })).toEqual(Array.from({ length: 61 }, (_, i) => i + 1));
  });

  it('loses lines without the ConPTY option (why the option is needed)', async () => {
    const got = await run(undefined);
    expect(got.length).toBeLessThan(61);
  });
});
