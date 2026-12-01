import { describe, expect, it } from 'vitest';
import { OscStreamParser, stripAnsi } from '../electron/main/oscParser';

describe('OscStreamParser', () => {
  it('parses OSC 0/2 titles and OSC 7 file URIs across chunk boundaries', () => {
    const parser = new OscStreamParser();
    const e1 = parser.push('hello \x1b]2;My Terminal');
    expect(e1).toEqual([]);

    const e2 = parser.push(' Title\x07world\x1b]7;file:///D:/Builds/my%20app\x1b\\');
    expect(e2).toHaveLength(2);
    expect(e2[0]).toEqual({ type: 'title', title: 'My Terminal Title' });
    expect(e2[1].type).toBe('cwd');
    expect(e2[1].cwd).toContain('Builds');
    expect(e2[1].cwd).toContain('my app');
  });

  it('parses Windows Terminal OSC 9;9 CWD, OSC 9;4 progress, and notifications', () => {
    const parser = new OscStreamParser();
    const events = parser.push(
      '\x1b]9;9;"C:\\Users\\Dev\\Project"\x07' +
        '\x1b]9;4;1;65\x07' +
        '\x1b]9;4;0;0\x07' +
        '\x1b]9;Build finished\x07' +
        '\x1b]777;notify;Agent Done;Tests passed\x1b\\' +
        '\x07',
    );

    expect(events).toEqual([
      { type: 'cwd', cwd: 'C:\\Users\\Dev\\Project' },
      { type: 'progress', progress: 0.65, level: 'info' },
      { type: 'progress', progress: null },
      { type: 'notify', title: 'Terminal Notification', body: 'Build finished' },
      { type: 'notify', title: 'Agent Done', body: 'Tests passed' },
      { type: 'bell' },
    ]);
  });

  it('strips ANSI CSI and OSC sequences cleanly', () => {
    const raw = '\x1b[32mPASS\x1b[0m \x1b]0;vitest\x07tests/ok.ts\r\n';
    expect(stripAnsi(raw)).toBe('PASS tests/ok.ts\n');
  });
});
