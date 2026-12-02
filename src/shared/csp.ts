/**
 * Content-Security-Policy for the renderer page, injected into index.html by Vite.
 * Styles allow 'unsafe-inline' because React style props and xterm's injected styles need it;
 * scripts never do in production. Browser panes are <webview> guests with their own policy.
 */
export function buildCsp(mode: 'production' | 'development'): string {
  const dev = mode === 'development';
  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    // Vite's dev server injects an inline React Refresh preamble.
    ['script-src', dev ? ["'self'", "'unsafe-inline'"] : ["'self'"]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', dev ? ["'self'", 'ws://localhost:5173', 'http://localhost:5173'] : ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['frame-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

/** Minimal Vite plugin shape (kept structural so src/shared doesn't depend on Vite's types). */
export interface CspHtmlPlugin {
  name: string;
  transformIndexHtml: (html: string, ctx: { server?: unknown }) => string;
}

export function cspHtmlPlugin(): CspHtmlPlugin {
  return {
    name: 'unimux-csp',
    transformIndexHtml(html, ctx) {
      const csp = buildCsp(ctx.server ? 'development' : 'production');
      const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
      return html.replace(/<head>/i, `<head>\n    ${meta}`);
    },
  };
}
