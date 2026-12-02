import crypto from 'node:crypto';

export type ControlRole = { role: 'app' } | { role: 'pane'; surfaceId: string };

function randomToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function sameSecret(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Credentials for the control pipe.
 *  - One app token with full rights. It's written to the user-only control file for the
 *    CLI run outside Unimux and is never put in a pane's environment.
 *  - One token per terminal surface (UNIMUX_TOKEN), mapped back to that surface. What a
 *    pane token may do is decided by ControlServer (see authorize()).
 * Tokens live in memory only: every launch issues new ones.
 */
export class ControlAuth {
  readonly appToken: string;
  private surfaceByToken = new Map<string, string>();
  private tokenBySurface = new Map<string, string>();

  constructor(appToken: string = randomToken()) {
    this.appToken = appToken;
  }

  /** The surface's token, created on first use. */
  issuePaneToken(surfaceId: string): string {
    const existing = this.tokenBySurface.get(surfaceId);
    if (existing) return existing;
    const token = randomToken();
    this.tokenBySurface.set(surfaceId, token);
    this.surfaceByToken.set(token, surfaceId);
    return token;
  }

  revokePaneToken(surfaceId: string): void {
    const token = this.tokenBySurface.get(surfaceId);
    if (!token) return;
    this.tokenBySurface.delete(surfaceId);
    this.surfaceByToken.delete(token);
  }

  authenticate(token: unknown): ControlRole | null {
    if (typeof token !== 'string' || token.length === 0 || token.length > 256) return null;
    if (sameSecret(token, this.appToken)) return { role: 'app' };
    const surfaceId = this.surfaceByToken.get(token);
    return surfaceId ? { role: 'pane', surfaceId } : null;
  }
}
