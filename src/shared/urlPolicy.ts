/** Session partition for browser panes; keeps their cookies, storage and permissions apart from the app. */
export const BROWSER_PARTITION = 'persist:browser';

/** Browser panes may only show web pages: http(s), plus about:blank. */
export function isAllowedBrowserUrl(raw: string): boolean {
  if (raw === 'about:blank') return true;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Turns what someone typed into a URL: keeps anything with a scheme as-is (so it can be
 * checked and refused, e.g. `javascript:`), adds http:// for local addresses and https://
 * for host names, and searches anything else.
 */
export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'https://example.com';
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  // A scheme ("x:"), unless it's really "host:port".
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) && !/^[^:/\s]+:\d+(\/|$)/.test(trimmed)) {
    return trimmed;
  }
  if (/^[^\s]+\.[^\s]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}
