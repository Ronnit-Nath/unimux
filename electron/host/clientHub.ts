import type { BrowserBridgeRequest, BrowserBridgeResponse } from '../../src/shared/types';
import type { ControlConnection } from '../main/controlServer';

/** How long the host waits for the window to answer a browser bridge request. */
export const BROWSER_BRIDGE_TIMEOUT_MS = 8000;
/** How long a "run this script?" dialog may stay open before the answer counts as Deny. */
export const CONFIRM_TIMEOUT_MS = 5 * 60_000;

export type EvalAnswer = 'deny' | 'once' | 'session';

interface PendingReply {
  conn: ControlConnection;
  resolve: (value: unknown) => void;
  timer: NodeJS.Timeout;
}

/**
 * C1: the host's view of its UI clients (the Electron app). A client `subscribe`s and from then
 * on gets every state change and PTY chunk as events. Things only a window can do (toasts,
 * taskbar flash, browser panes, dialogs) are asked of the most recently subscribed client;
 * with no client attached the host carries on without them.
 */
export class ClientHub {
  private subscribers: ControlConnection[] = [];
  private focused = new Set<number>();
  private replies = new Map<string, PendingReply>();
  private nextReply = 1;

  subscribe(conn: ControlConnection): void {
    if (this.subscribers.includes(conn)) return;
    this.subscribers.push(conn);
    conn.onClose(() => {
      this.subscribers = this.subscribers.filter((c) => c !== conn);
      this.focused.delete(conn.id);
      for (const [id, pending] of this.replies) {
        if (pending.conn === conn) {
          clearTimeout(pending.timer);
          this.replies.delete(id);
          pending.resolve(undefined);
        }
      }
    });
  }

  get hasClient(): boolean {
    return this.subscribers.length > 0;
  }

  /** The client that gets requests: the newest one. */
  private active(): ControlConnection | undefined {
    return this.subscribers[this.subscribers.length - 1];
  }

  broadcast(event: string, data: unknown): void {
    for (const conn of this.subscribers) conn.send(event, data);
  }

  setFocused(conn: ControlConnection, focused: boolean): void {
    if (focused) this.focused.add(conn.id);
    else this.focused.delete(conn.id);
  }

  /** Whether a window has the focus (B3 alerts interrupt only when none has). */
  windowFocused(): boolean {
    return this.subscribers.some((c) => this.focused.has(c.id));
  }

  /**
   * Sends `event` with a `replyId` to the active client and resolves with its `app.reply`
   * value, or with `undefined` on timeout, when the client goes away, or when there is none.
   */
  private ask(event: string, data: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const conn = this.active();
    if (!conn) return Promise.resolve(undefined);
    const replyId = `r${this.nextReply++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.replies.delete(replyId);
        resolve(undefined);
      }, timeoutMs);
      this.replies.set(replyId, { conn, resolve, timer });
      conn.send(event, { ...data, replyId });
    });
  }

  /** `app.reply` from a client. Only the client that was asked can answer. */
  reply(conn: ControlConnection, replyId: unknown, value: unknown): boolean {
    if (typeof replyId !== 'string') return false;
    const pending = this.replies.get(replyId);
    if (!pending || pending.conn !== conn) return false;
    clearTimeout(pending.timer);
    this.replies.delete(replyId);
    pending.resolve(value);
    return true;
  }

  async browserBridge(request: BrowserBridgeRequest): Promise<BrowserBridgeResponse> {
    if (!this.hasClient) {
      return { requestId: request.requestId, ok: false, error: 'No Unimux window is open to run browser commands' };
    }
    const value = await this.ask('browser.request', { request }, BROWSER_BRIDGE_TIMEOUT_MS);
    if (
      value &&
      typeof value === 'object' &&
      (value as BrowserBridgeResponse).requestId === request.requestId &&
      typeof (value as BrowserBridgeResponse).ok === 'boolean'
    ) {
      return value as BrowserBridgeResponse;
    }
    return { requestId: request.requestId, ok: false, error: 'Timed out waiting for browser surface response' };
  }

  /** `browser eval` asks the user first (A3). Without a window, or on timeout, it's Deny. */
  async confirmBrowserEval(script: string, surfaceId: string): Promise<EvalAnswer> {
    const value = await this.ask('confirm.request', { kind: 'browser-eval', script, surfaceId }, CONFIRM_TIMEOUT_MS);
    return value === 'once' || value === 'session' ? value : 'deny';
  }

  toast(title: string, body: string, opts: { surfaceId?: string; silent?: boolean } = {}): void {
    const conn = this.active();
    conn?.send('alert', { kind: 'toast', title, body, ...opts });
  }

  flash(): void {
    this.active()?.send('alert', { kind: 'flash' });
  }

  beep(): void {
    this.active()?.send('alert', { kind: 'beep' });
  }

  focusWindow(): void {
    this.active()?.send('focus-window', {});
  }
}
