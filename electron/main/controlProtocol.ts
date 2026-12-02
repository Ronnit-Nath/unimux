/**
 * Wire protocol of the control pipe. See docs/PROTOCOL.md; keep the two in sync.
 *
 * Newline-delimited JSON. A client's first message must be `hello` with a token; after a
 * successful hello it sends `request`s and gets `response`s (matched by id, possibly out of
 * order). The server may also push `event`s (reserved for the background host, C1).
 */

export const PROTOCOL_VERSION = 1;
export const SUPPORTED_PROTOCOLS = [PROTOCOL_VERSION];

/** Largest accepted message (one line, in bytes, excluding the newline). */
export const MAX_MESSAGE_BYTES = 1024 * 1024;
/** A connection that hasn't completed hello within this time is closed. */
export const HELLO_TIMEOUT_MS = 5000;
export const MAX_CONNECTIONS = 64;
export const DEFAULT_RATE_LIMIT = { capacity: 200, refillPerSecond: 100 };

export type ControlErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'too_large'
  | 'rate_limited'
  | 'unsupported_protocol'
  | 'failed';

export interface ControlError {
  code: ControlErrorCode;
  message: string;
}

export interface HelloMessage {
  type: 'hello';
  protocol: number;
  token: string;
  client?: string;
}

export interface RequestMessage {
  type: 'request';
  id: string;
  command: string;
  args?: Record<string, unknown>;
}

export type HelloReply =
  | {
      type: 'hello';
      ok: true;
      protocol: number;
      server: 'unimux';
      serverVersion: string;
      role: 'app' | 'pane';
      surfaceId?: string;
      granted?: boolean;
    }
  | { type: 'hello'; ok: false; error: ControlError; supported?: number[] };

/** Server -> client push (C1 host): output, state and requests for the UI client. */
export interface EventMessage {
  type: 'event';
  event: string;
  data: unknown;
}

/**
 * Commands only the app credential may send, served by the background host (C1) rather than
 * ControlServer.dispatch: `subscribe`, `app.*` and `host.*`. See docs/PROTOCOL.md.
 */
export function isHostCommand(command: string): boolean {
  return command === 'subscribe' || command.startsWith('app.') || command.startsWith('host.');
}

export type ResponseMessage =
  | { type: 'response'; id: string | null; ok: true; data: unknown }
  | { type: 'response'; id: string | null; ok: false; error: ControlError };

/** Thrown inside command handling to answer with a specific error code. */
export class ControlCommandError extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Splits a byte stream into lines, refusing any line longer than `maxBytes`. Once a line
 * is too long the reader stays failed: the stream can't be resynchronised reliably.
 */
export class LineReader {
  private chunks: Buffer[] = [];
  private pending = 0;
  failed = false;

  constructor(private readonly maxBytes: number = MAX_MESSAGE_BYTES) {}

  /** Returns complete lines, or `null` when the input exceeded the limit. */
  push(chunk: Buffer): string[] | null {
    if (this.failed) return null;
    const lines: string[] = [];
    let start = 0;
    let nl = chunk.indexOf(0x0a, start);
    while (nl !== -1) {
      const piece = chunk.subarray(start, nl);
      if (this.pending + piece.length > this.maxBytes) return this.fail();
      this.chunks.push(piece);
      lines.push(Buffer.concat(this.chunks).toString('utf8').replace(/\r$/, ''));
      this.chunks = [];
      this.pending = 0;
      start = nl + 1;
      nl = chunk.indexOf(0x0a, start);
    }
    const rest = chunk.subarray(start);
    if (this.pending + rest.length > this.maxBytes) return this.fail();
    if (rest.length > 0) {
      this.chunks.push(rest);
      this.pending += rest.length;
    }
    return lines;
  }

  private fail(): null {
    this.failed = true;
    this.chunks = [];
    this.pending = 0;
    return null;
  }
}

/** Token bucket: `capacity` messages at once, refilled at `refillPerSecond`. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(key: string): boolean {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.refillPerSecond);
    b.at = t;
    this.buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  forget(key: string): void {
    this.buckets.delete(key);
  }
}
