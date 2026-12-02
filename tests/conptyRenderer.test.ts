import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppSettings, MuxStateSnapshot, TerminalSurface, ThemePalette } from '../src/shared/types';

/**
 * The renderer's terminals must have xterm's ConPTY option from their very first resize: a
 * terminal created (and fitted) before the option arrived pulled lines down from scrollback
 * when it grew, and ConPTY's repaint then wiped them (seen after C2 restored a pane's
 * scrollback: the restored lines and the separator were gone, until a reload).
 */

const created: Array<Record<string, unknown>> = [];
class FakeTerminal {
  options: Record<string, unknown> = {};
  unicode = { activeVersion: '' };
  constructor(opts: Record<string, unknown> = {}) {
    created.push(opts);
  }
  loadAddon() {}
  attachCustomKeyEventHandler() {}
  onSelectionChange() {}
  onData() {}
  write() {}
}
class FakeAddon {}
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: FakeAddon }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: FakeAddon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: FakeAddon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: FakeAddon }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: FakeAddon }));

beforeAll(() => {
  vi.stubGlobal('window', {
    unimux: { onPtyData: vi.fn(), onPtyExit: vi.fn(), onPtyReset: vi.fn(), ptyAttach: vi.fn(async () => ({ replay: '', seq: 0, exited: false })) },
  });
  vi.stubGlobal('document', { createElement: () => ({ className: '', remove() {} }) });
});

describe('ConPTY option in the renderer', () => {
  it('reaches the terminal registry with the snapshot, before any component creates a terminal', async () => {
    const { useMuxStore } = await import('../src/renderer/store/useMuxStore');
    const { terminalRegistry } = await import('../src/renderer/services/terminalRegistry');
    const { DEFAULT_SETTINGS } = await import('../src/shared/themes');
    useMuxStore.getState().setSnapshot({
      workspaces: [],
      surfaces: {},
      activeWorkspaceId: '',
      notifications: [],
      metadata: {},
      settings: DEFAULT_SETTINGS,
      shellProfiles: [],
      socketPath: '',
      windowsPty: { backend: 'conpty', buildNumber: 26200 },
    } as MuxStateSnapshot);
    const surface: TerminalSurface = { id: 'surf_x', type: 'terminal', title: 't', cwd: '', createdAt: 0 };
    terminalRegistry.getOrCreate(surface, DEFAULT_SETTINGS as AppSettings, { terminal: {} } as ThemePalette);
    expect(created.at(-1)?.windowsPty).toEqual({ backend: 'conpty', buildNumber: 26200 });
  });
});
