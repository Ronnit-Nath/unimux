import { describe, expect, it } from 'vitest';
import { ScreenModel } from '../electron/main/screenModel';
import { restoredScreen } from '../electron/main/ptyManager';

/** C2 review fixes: restored scrollback must come back as it was saved. */

describe('C2: restored scrollback width', () => {
  it('text saved from a wide terminal is replayed at the width it was saved at', async () => {
    const wide = new ScreenModel({ cols: 160, rows: 24, scrollback: 1000 });
    // ConPTY sends runs of spaces as cursor moves.
    wide.write('name\x1b[100Csize\r\nnext line');
    const saved = await wide.savedText(2000);
    wide.dispose();

    // A restored PTY starts at 80x24, then the renderer fits it to the pane (160 again).
    const restored = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
    restored.writeRestored(restoredScreen(saved, 24), 160);
    await restored.flush();
    restored.resize(160, 24);
    const text = await restored.readScreen(100);
    restored.dispose();
    expect(text).toContain(`name${' '.repeat(100)}size`);
    expect(text).toContain('next line');
  });

  it('a resize while the restored text is still being parsed wins', async () => {
    const restored = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
    restored.writeRestored('x'.repeat(150), 160);
    restored.resize(100, 30);
    await restored.flush();
    const size = restored.size;
    restored.dispose();
    expect(size).toEqual({ cols: 100, rows: 30 });
  });
});

describe('C2: scrollback files keep their width', () => {
  it('a file saved before the width was recorded loads at 80 columns', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ScrollbackStore } = await import('../electron/main/scrollbackStore');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2w-'));
    fs.writeFileSync(path.join(dir, 'surf_old.txt'), 'old text');
    const store = new ScrollbackStore(dir);
    expect(store.load('surf_old')).toEqual({ text: 'old text', cols: 80 });
    store.save('surf_new', { text: 'unimux-scrollback cols=5\nlooks like a header', cols: 120 });
    expect(store.load('surf_new')).toEqual({ text: 'unimux-scrollback cols=5\nlooks like a header', cols: 120 });
  });
});

describe('C2: the restored separator goes below the saved output', () => {
  it('even when the cursor was above the last line and the colour had changed', async () => {
    // Like Claude Code: the cursor sits in the input box, above a dim status line.
    const model = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
    model.write('agent output\r\n> input box\r\n\x1b[2mstatus line\x1b[0m\x1b[2A\x1b[3C');
    const saved = await model.savedText(2000);
    model.dispose();
    const replay = new ScreenModel({ cols: 80, rows: 24, scrollback: 1000 });
    replay.write(restoredScreen(saved, 24));
    const lines = (await replay.readScreen(100)).split('\n');
    replay.dispose();
    expect(lines.slice(0, 4)).toEqual(['agent output', '> input box', 'status line', '--- Restored from the previous session ---']);
  });
});

describe('C2: the resume offer goes once the agent runs again', () => {
  it('starting the agent by hand clears the offer for good', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { MuxStateManager } = await import('../electron/main/muxState');
    const { SessionStore } = await import('../electron/main/sessionStore');
    const { exitBarModel } = await import('../src/shared/exitBar');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2o-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'sock');
    const sid = Object.values(mux.getSnapshot().surfaces).find((s) => s.type === 'terminal')!.id;
    mux.updateSurface(sid, { restoredAgent: { agentName: 'claude', savedAt: 1 } });
    // The user types `claude` instead of clicking Resume, then quits it.
    mux.setSurfaceAgent(sid, { state: 'running', source: 'process', since: 2, agentName: 'claude' });
    mux.setSurfaceAgent(sid, undefined);
    const surface = mux.getSurface(sid) as import('../src/shared/types').TerminalSurface;
    expect(surface.restoredAgent).toBeUndefined();
    expect(exitBarModel(surface)).toBeNull();
  });
});

describe('C2: shutdown keeps the resume offer', () => {
  it('shells that exit while the host is saving (a reboot) do not cancel the offer', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { HostCore } = await import('../electron/host/hostCore');
    const { SessionStore } = await import('../electron/main/sessionStore');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2s-'));
    const core = new HostCore({ userDataDir: dir, projectRoot: path.resolve(__dirname, '..'), pollMetadata: false });
    await core.start();
    const sid = Object.values(core.mux.getSnapshot().surfaces).find((s) => s.type === 'terminal')!.id;
    core.mux.setSurfaceAgent(sid, { state: 'running', source: 'process', since: 1, agentName: 'claude' });
    const stopping = core.shutdown();
    // Windows kills the shells while the host is still saving scrollback.
    core.pty.emit('exit', sid, 1, 0);
    await stopping;
    expect(new SessionStore(dir).loadSession()!.surfaces[sid]).toMatchObject({ restoredAgent: { agentName: 'claude' } });
  }, 30000);
});

describe('C2: scrollback over the size cap', () => {
  it('keeps the newest output instead of an older save', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ScrollbackStore, MAX_SCROLLBACK_BYTES } = await import('../electron/main/scrollbackStore');
    const store = new ScrollbackStore(fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2b-')));
    store.save('surf_a', { text: 'an hour ago', cols: 80 });
    const line = '\x1b[31m' + 'é'.repeat(100) + '\x1b[0m';
    const lines = Array.from({ length: Math.ceil(MAX_SCROLLBACK_BYTES / 200) + 100 }, (_, i) => `${i} ${line}`);
    store.save('surf_a', { text: lines.join('\r\n') + '\r\nLATEST', cols: 80 });
    const loaded = store.load('surf_a')!;
    expect(loaded.text).not.toContain('an hour ago');
    expect(loaded.text.endsWith('\r\nLATEST')).toBe(true);
    expect(Buffer.byteLength(loaded.text)).toBeLessThanOrEqual(MAX_SCROLLBACK_BYTES);
    // Cut at a line start, with the colour reset.
    expect(loaded.text).toMatch(/^\x1b\[0m\d+ \x1b\[31m/);
  });
});

describe('C2: the Restore Scrollback setting', () => {
  async function startCore() {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { HostCore } = await import('../electron/host/hostCore');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-c2t-'));
    const core = new HostCore({ userDataDir: dir, projectRoot: path.resolve(__dirname, '..'), pollMetadata: false });
    await core.start();
    const sid = Object.values(core.mux.getSnapshot().surfaces).find((s) => s.type === 'terminal')!.id;
    const file = path.join(dir, 'scrollback', `${sid}.txt`);
    const deadline = Date.now() + 15000;
    while (!(await core.pty.readScreen(sid, 5)).trim() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    return { core, sid, exists: () => fs.existsSync(file), remove: () => fs.rmSync(file, { force: true }) };
  }

  it('turned off during a save: nothing is left on disk', async () => {
    const { core, exists } = await startCore();
    try {
      const saving = core.saveScrollback(true);
      core.applySettings({ restoreScrollback: false });
      await saving;
      expect(exists()).toBe(false);
    } finally {
      await core.shutdown();
    }
  }, 30000);

  it('turned back on: idle terminals are saved too', async () => {
    const { core, exists } = await startCore();
    try {
      await core.saveScrollback(false);
      core.applySettings({ restoreScrollback: false });
      expect(exists()).toBe(false);
      core.applySettings({ restoreScrollback: true });
      await core.saveScrollback(false); // the periodic save: no new output since
      expect(exists()).toBe(true);
    } finally {
      await core.shutdown();
    }
  }, 30000);

  it('a save that failed is tried again on the next tick', async () => {
    const { vi } = await import('vitest');
    const { ScrollbackStore } = await import('../electron/main/scrollbackStore');
    const { core, exists } = await startCore();
    try {
      const spy = vi.spyOn(ScrollbackStore.prototype, 'save').mockImplementationOnce(() => {
        throw new Error('EBUSY');
      });
      await core.saveScrollback(false);
      expect(exists()).toBe(false);
      spy.mockRestore();
      await core.saveScrollback(false);
      expect(exists()).toBe(true);
    } finally {
      await core.shutdown();
    }
  }, 30000);
});
