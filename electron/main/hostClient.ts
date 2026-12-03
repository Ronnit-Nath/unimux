import { EventEmitter } from 'node:events';
import net from 'node:net';
import { LineReader, PROTOCOL_VERSION, type ControlErrorCode } from './controlProtocol';

/** Events (state snapshots, replays) can be large; requests stay under the server's 1 MiB cap. */
const MAX_EVENT_BYTES = 256 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 5000;
/** Largest piece of PTY input per request: at most ~6 bytes per char once JSON-escaped. */
export const PTY_WRITE_CHUNK = 64 * 1024;

export class HostClientError extends Error {
  constructor(
    readonly code: ControlErrorCode | 'closed' | 'timeout',
    message: string,
  ) {
    super(message);
  }
}

/** Splits text into pieces of at most `max` UTF-16 units without cutting a surrogate pair. */
export function splitForPipe(text: string, max = PTY_WRITE_CHUNK): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + max);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * C1: the app's side of the control pipe (docs/PROTOCOL.md). Speaks hello / request / response
 * and surfaces the host's pushed events. Plain Node: no Electron imports, so tests use it too.
 *
 * Events: 'event' (name, data), 'close' ().
 */
export class HostClient extends EventEmitter {
  private pending = new Map<string, Pending>();
  private nextId = 1;
  private isClosed = false;

  private constructor(private readonly socket: net.Socket) {
    super();
  }

  get closed(): boolean {
    return this.isClosed;
  }

  static connect(socketPath: string, token: string, opts: { client?: string; timeoutMs?: number } = {}): Promise<HostClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      const client = new HostClient(socket);
      const reader = new LineReader(MAX_EVENT_BYTES);
      let helloDone = false;
      const fail = (err: Error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(err);
      };
      const timer = setTimeout(
        () => fail(new HostClientError('timeout', "The background host didn't answer")),
        opts.timeoutMs ?? CONNECT_TIMEOUT_MS,
      );
      socket.once('connect', () => {
        socket.write(`${JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token, client: opts.client ?? 'unimux-app' })}\n`);
      });
      socket.on('error', (err) => {
        if (!helloDone) fail(err);
      });
      socket.on('close', () => {
        if (!helloDone) fail(new HostClientError('closed', 'The background host closed the connection'));
        else client.handleClose();
      });
      socket.on('data', (chunk: Buffer) => {
        const lines = reader.push(chunk);
        if (lines === null) {
          socket.destroy();
          return;
        }
        for (const line of lines) {
          if (!line.trim()) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (!helloDone) {
            if (msg.type !== 'hello') continue;
            if (msg.ok !== true) {
              const error = msg.error as { code?: ControlErrorCode; message?: string } | undefined;
              fail(new HostClientError(error?.code ?? 'unauthorized', error?.message ?? 'The host refused the connection'));
              return;
            }
            helloDone = true;
            clearTimeout(timer);
            resolve(client);
            continue;
          }
          client.handleMessage(msg);
        }
      });
    });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === 'event' && typeof msg.event === 'string') {
      this.emit('event', msg.event, msg.data);
      return;
    }
    if (msg.type !== 'response' || typeof msg.id !== 'string') return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    if (msg.ok === true) pending.resolve(msg.data);
    else {
      const error = msg.error as { code?: ControlErrorCode; message?: string } | undefined;
      pending.reject(new HostClientError(error?.code ?? 'failed', error?.message ?? 'Request failed'));
    }
  }

  private handleClose(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const p of this.pending.values()) p.reject(new HostClientError('closed', 'The connection to the background host closed'));
    this.pending.clear();
    this.emit('close');
  }

  request<T = unknown>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.isClosed) return Promise.reject(new HostClientError('closed', 'Not connected to the background host'));
    const id = String(this.nextId++);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.socket.write(`${JSON.stringify({ type: 'request', id, command, args })}\n`);
    });
  }

  /** One of the host's app methods (the renderer's IPC channels; see host/appMethods.ts). */
  call<T = unknown>(method: string, ...params: unknown[]): Promise<T> {
    // JSON has no undefined: leave trailing ones out (the host reads null as "not given").
    let n = params.length;
    while (n > 0 && params[n - 1] === undefined) n--;
    return this.request<T>('app.call', { method, params: params.slice(0, n) });
  }

  /** Start receiving state and output events; the first `state` event follows at once. */
  subscribe(): Promise<{ protocol: number; pid: number; startedAt: number; build?: unknown }> {
    return this.request('subscribe');
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
    this.handleClose();
  }
}
