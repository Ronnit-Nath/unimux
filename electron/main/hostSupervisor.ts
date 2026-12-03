import { EventEmitter } from 'node:events';
import type { HostClient } from './hostClient';

export type LostChoice = 'restart' | 'quit';

export interface HostSupervisorDeps {
  /** Attach to the running host, or start one (connectOrStartHost). */
  connect(): Promise<{ client: HostClient; started: boolean }>;
  /** The connection dropped without being asked to: tell the user, and ask what to do. */
  onLost(): Promise<LostChoice>;
}

/**
 * C1: keeps the app attached to its background host. A connection that closes on its own means
 * the host crashed (or was killed): the user is told and offered a restart. Stopping the host
 * on purpose (Stop all) or detaching from it (quit, keep running) is not a crash.
 *
 * Events: 'connected' (client, { restarted }), 'quit' ().
 */
export class HostSupervisor extends EventEmitter {
  private current: HostClient | null = null;
  private expectingClose = false;

  constructor(private readonly deps: HostSupervisorDeps) {
    super();
  }

  get client(): HostClient | null {
    return this.current;
  }

  async start(): Promise<HostClient> {
    return this.attach(false);
  }

  private async attach(restarted: boolean): Promise<HostClient> {
    const { client } = await this.deps.connect();
    this.current = client;
    this.expectingClose = false;
    client.once('close', () => {
      if (this.current !== client) return;
      this.current = null;
      if (this.expectingClose) return;
      void this.handleLost();
    });
    this.emit('connected', client, { restarted });
    return client;
  }

  private async handleLost(): Promise<void> {
    const choice = await this.deps.onLost();
    if (choice === 'quit') {
      this.emit('quit');
      return;
    }
    try {
      await this.attach(true);
    } catch {
      // Starting it again failed too: ask again.
      await this.handleLost();
    }
  }

  /**
   * Restart: the old host saves the layout, scrollback and resume offers as it stops (C2), and
   * the new one restores them. Used when the host runs an older build than the window.
   */
  async restartHost(): Promise<HostClient> {
    await this.stopHost();
    return this.attach(true);
  }

  /** Stop all: ask the host to stop its PTYs and exit. */
  async stopHost(): Promise<void> {
    const client = this.current;
    if (!client) return;
    this.expectingClose = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      client.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      client.request('host.shutdown').catch(() => resolve());
    });
    client.close();
  }

  /** Quit and keep running: let go of the host without stopping it. */
  detach(): void {
    const client = this.current;
    if (!client) return;
    this.expectingClose = true;
    client.close();
  }
}
