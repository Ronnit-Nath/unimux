/**
 * E2: quick reply. What a waiting pane is asking (its last screen lines, read when the reply box
 * opens and never stored) and the answers worth a button. Nothing here sends anything: the user
 * picks a button or types an answer.
 */

export interface ReplyChoice {
  label: string;
  /** Typed into the pane when picked. */
  keys: string;
}

/** Box borders TUIs draw around prompts (Claude Code's ╭─╮ │ │ ╰─╯). */
const BORDER_ONLY = /^[\s─━═╭╮╰╯┌┐└┘├┤┬┴┼+\-=]*$/;

/** The last `max` non-empty lines of a screen, without box borders around them. */
export function promptLines(screen: string, max = 12): string[] {
  return screen
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s│┃║|]+/, '').replace(/[\s│┃║|]+$/, ''))
    .filter((l) => l.trim() !== '' && !BORDER_ONLY.test(l))
    .slice(-max);
}

const NUMBERED = /^(?:([❯›>▸➤●*])\s*)?(\d{1,2})[.)]\s+(.+)$/;
/** Lines below the last numbered option before it stops counting as the prompt's menu. */
const MENU_SLACK = 2;

export function detectChoices(lines: string[]): ReplyChoice[] {
  // The last run of numbered options (1, 2, 3, ...) near the bottom.
  let end = -1;
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 1 - MENU_SLACK; i--) {
    if (NUMBERED.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (end >= 0) {
    const run: RegExpExecArray[] = [];
    for (let i = end; i >= 0; i--) {
      const m = NUMBERED.exec(lines[i]);
      if (!m) break;
      run.unshift(m);
    }
    const numbers = run.map((m) => Number(m[2]));
    const sequential = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
    if (run.length >= 2 && sequential) {
      // A cursor (❯) means a select menu: the digit picks the option at once.
      const select = run.some((m) => m[1]);
      return run.map((m) => ({
        label: `${m[2]}${m[0].includes(`${m[2]})`) ? ')' : '.'} ${m[3].trim()}`.slice(0, 80),
        keys: select ? m[2] : `${m[2]}\r`,
      }));
    }
  }
  const tail = lines.slice(-3).join('\n');
  if (/[([]\s*yes\s*\/\s*no\s*[)\]]/i.test(tail)) return [{ label: 'Yes', keys: 'yes\r' }, { label: 'No', keys: 'no\r' }];
  if (/[([]\s*y\s*\/\s*n\s*[)\]]/i.test(tail)) return [{ label: 'Yes', keys: 'y\r' }, { label: 'No', keys: 'n\r' }];
  if (/press\s+(enter|return)/i.test(tail)) return [{ label: 'Enter', keys: '\r' }];
  return [];
}
