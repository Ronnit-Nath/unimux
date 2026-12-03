import { describe, expect, it } from 'vitest';
import { detectChoices, promptLines } from '../src/shared/quickReply';
import { HOST_METHOD_NAMES } from '../electron/host/methodNames';
import { IPC_SCHEMAS, validateIpcArgs } from '../electron/main/security';

const CLAUDE_EDIT = `
╭──────────────────────────────────────────────╮
│ Edit file                                    │
│ src/users.ts                                 │
│                                              │
│ Do you want to make this edit to users.ts?   │
│ ❯ 1. Yes                                     │
│   2. Yes, and don't ask again this session   │
│   3. No, and tell Claude what to do (esc)    │
╰──────────────────────────────────────────────╯
`;

describe('E2: the waiting prompt', () => {
  it('keeps the last non-empty lines, without box borders', () => {
    const lines = promptLines(CLAUDE_EDIT, 4);
    expect(lines).toEqual([
      'Do you want to make this edit to users.ts?',
      '❯ 1. Yes',
      "2. Yes, and don't ask again this session",
      '3. No, and tell Claude what to do (esc)',
    ]);
  });

  it("a numbered menu with a cursor: one button per option, the digit picks it (no Enter)", () => {
    expect(detectChoices(promptLines(CLAUDE_EDIT))).toEqual([
      { label: '1. Yes', keys: '1' },
      { label: "2. Yes, and don't ask again this session", keys: '2' },
      { label: '3. No, and tell Claude what to do (esc)', keys: '3' },
    ]);
  });

  it('a numbered list without a cursor is answered with the number and Enter', () => {
    const lines = promptLines('Pick a template:\n1) react\n2) vue\n3) svelte\nEnter a number: ');
    expect(detectChoices(lines)).toEqual([
      { label: '1) react', keys: '1\r' },
      { label: '2) vue', keys: '2\r' },
      { label: '3) svelte', keys: '3\r' },
    ]);
  });

  it('yes/no questions get Yes and No', () => {
    expect(detectChoices(promptLines('Overwrite users.ts? (y/n) '))).toEqual([
      { label: 'Yes', keys: 'y\r' },
      { label: 'No', keys: 'n\r' },
    ]);
    expect(detectChoices(promptLines('Continue? [Y/n]'))).toHaveLength(2);
    expect(detectChoices(promptLines('Apply? (yes/no)'))).toEqual([
      { label: 'Yes', keys: 'yes\r' },
      { label: 'No', keys: 'no\r' },
    ]);
  });

  it('"Press Enter" gets an Enter button; anything else gets none (the text box is always there)', () => {
    expect(detectChoices(promptLines('Done. Press Enter to continue'))).toEqual([{ label: 'Enter', keys: '\r' }]);
    expect(detectChoices(promptLines('What should I name the branch?'))).toEqual([]);
    // An old menu far above the prompt doesn't count.
    expect(detectChoices(promptLines('1. a\n2. b\nlots\nof\nlater\noutput\nhere\nnow what?'))).toEqual([]);
  });

  it('the prompt is read by the host on demand', () => {
    expect(HOST_METHOD_NAMES).toContain('pane:prompt');
    expect(IPC_SCHEMAS['pane:prompt']).toBeDefined();
    expect(validateIpcArgs('pane:prompt', ['surf_1'])).toBe(true);
  });
});
