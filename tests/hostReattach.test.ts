import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Terminal } from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { HostCore } from '../electron/host/hostCore';
import { HostClient } from '../electron/main/hostClient';
import { readControlFile } from '../electron/main/controlFile';
import type { MuxStateSnapshot } from '../src/shared/types';

/**
 * C1: the background host owns the PTYs. A UI client can go away mid-output (the app quits
 * with "Keep running") and a new one reattaches: the replay plus the live chunks after it
 * give the complete output, and the agent's process never stopped.
 */

const projectRoot = path.resolve(__dirname, '..');

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-host-'));
}

function waitFor<T>(fn: () => T | undefined | false, ms = 15000, label = 'condition'): Promise<T> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = fn();
      if (v) return resolve(v as T);
      if (Date.now() - start > ms) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

/** Collects one client's events from the moment it subscribes. */
function recorder(client: HostClient) {
  const events: Array<{ event: string; data: any }> = [];
  client.on('event', (event: string, data: unknown) => events.push({ event, data }));
  return {
    events,
    snapshot: () => [...events].reverse().find((e) => e.event === 'state')?.data as MuxStateSnapshot | undefined,
    chunks: (sid: string) =>
      events.filter((e) => e.event === 'pty.data' && e.data.surfaceId === sid).map((e) => e.data as { data: string; seq: number }),
  };
}

function terminalId(snapshot: MuxStateSnapshot): string {
  return Object.values(snapshot.surfaces).find((s) => s.type === 'terminal')!.id;
}

/** Plain text of everything written into a fresh, wide terminal (scrollback included). */
async function render(chunks: string[]): Promise<string[]> {
  const term = new Terminal({ cols: 200, rows: 50, scrollback: 10000, allowProposedApi: true });
  for (const c of chunks) await new Promise<void>((r) => term.write(c, r));
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let y = 0; y < buf.length; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '');
  term.dispose();
  return lines;
}

describe('C1 background host', () => {
  let core: HostCore | null = null;
  const clients: HostClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await core?.shutdown();
    core = null;
  });

  async function startCore(): Promise<{ core: HostCore; dir: string }> {
    const dir = tmpDir();
    core = new HostCore({ userDataDir: dir, projectRoot, pollMetadata: false });
    await core.start();
    return { core, dir };
  }

  async function connect(c: HostCore): Promise<HostClient> {
    const client = await HostClient.connect(c.socketPath, c.appToken);
    clients.push(client);
    return client;
  }

  it('reattaching after the UI quit mid-output gives the complete output, and the process kept running', async () => {
    const { core: host, dir } = await startCore();
    const script = path.join(dir, 'agent.js');
    fs.writeFileSync(
      script,
      "let i = 0; const t = setInterval(() => { console.log('line ' + (++i)); if (i === 400) { clearInterval(t); console.log('ALL-DONE'); } }, 4);",
    );

    const first = await connect(host);
    const rec1 = recorder(first);
    await first.subscribe();
    const snap = await waitFor(() => rec1.snapshot(), 5000, 'first state');
    const sid = terminalId(snap);
    await first.call('pty:resize', sid, 200, 50);
    const pid = host.pty.getPid(sid);
    expect(pid).toBeTruthy();

    // Wait for the shell's prompt, then start the "agent".
    await waitFor(() => rec1.chunks(sid).length > 0, 15000, 'shell output');
    await new Promise((r) => setTimeout(r, 1500));
    await first.call('pty:write', sid, `& '${process.execPath}' '${script}'\r`);
    await waitFor(() => rec1.chunks(sid).some((c) => c.data.includes('line 40')), 15000, 'output to start');

    // The app quits ("Keep running in the background") in the middle of the output.
    first.close();
    expect(rec1.chunks(sid).some((c) => c.data.includes('ALL-DONE'))).toBe(false);
    await new Promise((r) => setTimeout(r, 300));

    // The next launch reattaches.
    const second = await connect(host);
    const rec2 = recorder(second);
    await second.subscribe();
    const attached = await second.call<{ replay: string; seq: number; exited: boolean }>('pty:attach', sid);
    expect(attached.exited).toBe(false);
    await waitFor(
      () => attached.replay.includes('ALL-DONE') || rec2.chunks(sid).some((c) => c.data.includes('ALL-DONE')),
      20000,
      'the agent to finish',
    );
    const live = rec2.chunks(sid).filter((c) => c.seq > attached.seq).map((c) => c.data);
    const lines = await render([attached.replay, ...live]);

    const numbered = lines.map((l) => /^line (\d+)$/.exec(l.trim())?.[1]).filter(Boolean).map(Number);
    expect(numbered).toEqual(Array.from({ length: 400 }, (_, i) => i + 1));
    expect(lines.filter((l) => l.trim() === 'ALL-DONE')).toHaveLength(1);

    // Same process, still alive: nothing was restarted.
    expect(host.pty.getPid(sid)).toBe(pid);
    expect(() => process.kill(pid!, 0)).not.toThrow();
  }, 60000);

  it('pushes the state on subscribe and after every change', async () => {
    const { core: host } = await startCore();
    const client = await connect(host);
    const rec = recorder(client);
    await client.subscribe();
    const snap = await waitFor(() => rec.snapshot(), 5000, 'state');
    expect(snap.workspaces).toHaveLength(1);
    await client.call('mux:create-workspace', { title: 'From client' });
    await waitFor(() => rec.snapshot()?.workspaces.some((w) => w.title === 'From client'), 5000, 'new workspace');
  });

  it('refuses host commands from a pane token', async () => {
    const { core: host } = await startCore();
    const sid = terminalId(host.mux.getSnapshot());
    const paneToken = host.auth.issuePaneToken(sid);
    const pane = await HostClient.connect(host.socketPath, paneToken);
    clients.push(pane);
    await expect(pane.subscribe()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(pane.call('mux:create-workspace', {})).rejects.toMatchObject({ code: 'forbidden' });
    await expect(pane.request('host.shutdown')).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('accepts calls whose optional arguments are left out (JSON turns undefined into null)', async () => {
    const { core: host } = await startCore();
    const client = await connect(host);
    // window.unimux.createWorkspace() with no options: Ctrl+N and the "+" buttons.
    await client.call('mux:create-workspace', undefined);
    await client.call('mux:toggle-zoom', undefined, undefined);
    await client.call('mux:equalize-splits', undefined);
    await client.call('mux:clear-notifications', undefined);
    expect(host.mux.getSnapshot().workspaces).toHaveLength(2);
  });

  it('rejects app calls with invalid arguments', async () => {
    const { core: host } = await startCore();
    const client = await connect(host);
    await expect(client.call('pty:resize', 'x', 'wide', 1)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(client.call('no:such-method')).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('routes browser bridge requests to the subscribed window and back', async () => {
    const { core: host } = await startCore();
    const client = await connect(host);
    client.on('event', (event: string, data: any) => {
      if (event === 'browser.request') {
        client.request('app.reply', { replyTo: data.replyId, value: { requestId: data.request.requestId, ok: true, data: { title: 'Hi' } } }).catch(() => {});
      }
    });
    await client.subscribe();
    const resp = await host.hub.browserBridge({ requestId: 'r1', surfaceId: 's', action: 'get-title', payload: {} });
    expect(resp).toEqual({ requestId: 'r1', ok: true, data: { title: 'Hi' } });
  });

  it('answers browser bridge requests with an error when no window is attached', async () => {
    const { core: host } = await startCore();
    const resp = await host.hub.browserBridge({ requestId: 'r2', surfaceId: 's', action: 'get-title', payload: {} });
    expect(resp.ok).toBe(false);
    expect(resp.error).toMatch(/window/i);
  });

  it('host.shutdown stops every PTY, saves the session and removes control.json', async () => {
    const { core: host, dir } = await startCore();
    const controlFile = path.join(dir, 'control.json');
    expect(readControlFile(controlFile)?.token).toBe(host.appToken);
    const sid = terminalId(host.mux.getSnapshot());
    await waitFor(() => host.pty.getPid(sid), 5000, 'pty');
    const pid = host.pty.getPid(sid)!;
    const stopped = new Promise<void>((r) => host.once('stopped', () => r()));
    const client = await connect(host);
    await client.request('host.shutdown');
    await stopped;
    expect(fs.existsSync(controlFile)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(true);
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 5000, 'the shell to exit');
    core = null;
  });

  it('only one host runs per user data folder', async () => {
    const { core: host, dir } = await startCore();
    const second = new HostCore({ userDataDir: dir, projectRoot, pollMetadata: false });
    await expect(second.start()).rejects.toThrow(/already running/i);
    expect(readControlFile(path.join(dir, 'control.json'))?.token).toBe(host.appToken);
  });
});
