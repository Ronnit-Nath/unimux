import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPtyEnv } from '../electron/main/ptyManager';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('A1: only unimux names', () => {
  it('bin/ holds only the unimux CLI wrappers', () => {
    const files = fs
      .readdirSync(path.join(root, 'bin'), { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name)
      .sort();
    expect(files).toEqual(['unimux', 'unimux.cmd', 'unimux.js']);
  });

  it('package.json only installs the unimux bin', () => {
    const pkg = JSON.parse(read('package.json')) as { bin: Record<string, string> };
    expect(Object.keys(pkg.bin)).toEqual(['unimux']);
  });

  it('a pane gets UNIMUX_* variables and no CMUX_* aliases', () => {
    const env = buildPtyEnv(
      { PATH: 'C:\\Windows' },
      {
        socketPath: '\\\\.\\pipe\\test',
        binDir: 'C:\\unimux\\bin',
        workspaceId: 'ws_1',
        paneId: 'pane_1',
        surfaceId: 'surf_1',
      },
    );
    expect(env.UNIMUX_SOCKET).toBe('\\\\.\\pipe\\test');
    expect(env.UNIMUX_WORKSPACE_ID).toBe('ws_1');
    expect(env.UNIMUX_PANE_ID).toBe('pane_1');
    expect(env.UNIMUX_SURFACE_ID).toBe('surf_1');
    expect(Object.keys(env).filter((k) => k.startsWith('CMUX'))).toEqual([]);
    expect(env.PATH.startsWith('C:\\unimux\\bin')).toBe(true);
  });

  it('no cmux name or alias is left in code or user-facing text', () => {
    const files = [
      'bin/unimux.js',
      'package.json',
      'README.md',
      'electron/main/ptyManager.ts',
      'electron/main/oscParser.ts',
      'src/renderer/components/SettingsModal.tsx',
      'src/renderer/components/Sidebar.tsx',
    ];
    for (const file of files) {
      // The README credits the project that inspired Unimux, in its Acknowledgements only.
      const text = file === 'README.md' ? read(file).split('## Acknowledgements')[0] : read(file);
      expect(text, file).not.toMatch(/cmux/i);
    }
  });
});
