import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { ScreenModel } from '../electron/main/screenModel';

const ESC = '\x1b';

function model(cols = 20, rows = 5) {
  return new ScreenModel({ cols, rows, scrollback: 1000 });
}

describe('A4: screen model (@xterm/headless)', () => {
  it('reads plain lines', async () => {
    const m = model();
    m.write('one\r\ntwo\r\nthree');
    expect(await m.readScreen(10)).toBe('one\ntwo\nthree');
    expect(await m.readScreen(2)).toBe('two\nthree');
  });

  it('applies carriage return overwrites instead of keeping both versions', async () => {
    const m = model();
    m.write('hello\rHE');
    expect(await m.readScreen(5)).toBe('HEllo');
    // A progress bar redrawn in place is one line, not one per update.
    m.write('\r\n');
    for (let i = 0; i <= 100; i += 25) m.write(`\rprogress ${i}%`);
    expect(await m.readScreen(5)).toBe('HEllo\nprogress 100%');
  });

  it('follows cursor movement and erasing', async () => {
    const m = model();
    m.write('aaaa\r\nbbbb\r\ncccc');
    m.write(`${ESC}[2;3HXY`); // row 2, col 3
    expect(await m.readScreen(5)).toBe('aaaa\nbbXY\ncccc');
    m.write(`${ESC}[1;1H${ESC}[2K`); // erase line 1
    expect(await m.readScreen(5)).toBe('\nbbXY\ncccc');
    m.write(`${ESC}[2J${ESC}[Hfresh`);
    expect(await m.readScreen(5)).toBe('fresh');
  });

  it('shows the alternate screen while a full-screen app runs, then the normal one again', async () => {
    const m = model();
    m.write('$ vim notes.txt\r\n');
    m.write(`${ESC}[?1049h${ESC}[H${ESC}[2Jvim buffer line 1\r\n~\r\n~`);
    expect(m.alternateScreen).toBe(false); // not parsed yet
    expect(await m.readScreen(5)).toBe('vim buffer line 1\n~\n~');
    expect(m.alternateScreen).toBe(true);
    m.write(`${ESC}[?1049l`);
    expect(await m.readScreen(5)).toBe('$ vim notes.txt');
    expect(m.alternateScreen).toBe(false);
  });

  it('joins soft-wrapped lines into one logical line', async () => {
    const m = model(10, 5);
    m.write('0123456789abcdef\r\nnext');
    expect(await m.readScreen(5)).toBe('0123456789abcdef\nnext');
  });

  it('keeps scrollback beyond the visible rows', async () => {
    const m = model(20, 3);
    for (let i = 1; i <= 10; i++) m.write(`line ${i}\r\n`);
    expect((await m.readScreen(100)).split('\n')).toEqual(
      Array.from({ length: 10 }, (_, i) => `line ${i + 1}`),
    );
  });

  it('strips colours and other attributes', async () => {
    const m = model();
    m.write(`${ESC}[1;31mred${ESC}[0m plain`);
    expect(await m.readScreen(1)).toBe('red plain');
  });

  it('snapshots the screen for replay, colours included', async () => {
    const m = model();
    m.write(`one\r\n${ESC}[32mgreen${ESC}[0m\r\nhello\rHE`);
    const { replay } = await m.snapshot();
    expect(replay).toContain(`${ESC}[32m`);

    const replica = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    await new Promise<void>((resolve) => replica.write(replay, resolve));
    const text = [0, 1, 2].map((y) => replica.buffer.active.getLine(y)!.translateToString(true));
    expect(text).toEqual(['one', 'green', 'HEllo']);
  });

  it('snapshot reports how many chunks it includes, so the renderer can skip them', async () => {
    const m = model();
    m.write('a');
    m.write('b');
    const snap = m.snapshot();
    m.write('c'); // after the snapshot was requested
    const { replay, seq } = await snap;
    expect(seq).toBe(2);
    expect(replay).toBe('ab');
    expect(m.seq).toBe(3);
  });

  it('resizes', async () => {
    const m = model(20, 5);
    m.resize(40, 10);
    m.write('x'.repeat(30));
    expect(await m.readScreen(1)).toBe('x'.repeat(30));
  });
});
