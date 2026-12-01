import { describe, expect, it } from 'vitest';
import { parseGitStatusPorcelain } from '../electron/main/workspaceTracker';

describe('parseGitStatusPorcelain', () => {
  it('parses branch, ahead/behind counts, and dirty flag', () => {
    const clean = parseGitStatusPorcelain('## main...origin/main [ahead 2, behind 1]\n');
    expect(clean).toEqual({
      branch: 'main',
      dirty: false,
      ahead: 2,
      behind: 1,
    });

    const dirty = parseGitStatusPorcelain('## feat/split-panes\n M src/App.tsx\n?? new.ts\n');
    expect(dirty).toEqual({
      branch: 'feat/split-panes',
      dirty: true,
      ahead: 0,
      behind: 0,
    });
  });

  it('handles unborn branches', () => {
    const unborn = parseGitStatusPorcelain('## No commits yet on main\n?? package.json\n');
    expect(unborn).toEqual({
      branch: 'main',
      dirty: true,
      ahead: 0,
      behind: 0,
    });
  });
});
