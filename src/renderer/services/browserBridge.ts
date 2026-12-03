import type { BrowserBridgeRequest } from '@shared/types';
import type { WebviewElement } from '@renderer/types';
import { isLocalUrlOnPort } from '@shared/devServers';

class BrowserBridgeService {
  private webviews = new Map<string, WebviewElement>();

  constructor() {
    window.unimux.onBrowserBridgeRequest((req) => {
      void this.handleRequest(req);
    });
    // E4: a dev server restarted: its pages reload.
    window.unimux.onBrowserReload?.((port) => this.reloadPort(port));
  }

  /** E4: reloads every mounted browser pane showing this machine on `port`. */
  reloadPort(port: number): void {
    for (const el of this.webviews.values()) {
      try {
        if (isLocalUrlOnPort(el.getURL(), port)) el.reload();
      } catch {
        // a webview that isn't attached yet has no URL
      }
    }
  }

  register(surfaceId: string, el: WebviewElement): void {
    this.webviews.set(surfaceId, el);
  }

  unregister(surfaceId: string, el?: WebviewElement): void {
    if (!el || this.webviews.get(surfaceId) === el) {
      this.webviews.delete(surfaceId);
    }
  }

  private async handleRequest(req: BrowserBridgeRequest): Promise<void> {
    const webview = this.webviews.get(req.surfaceId);
    if (!webview) {
      window.unimux.sendBrowserBridgeResponse({
        requestId: req.requestId,
        ok: false,
        error: `Browser surface ${req.surfaceId} is not mounted`,
      });
      return;
    }

    try {
      let data: unknown = null;
      switch (req.action) {
        case 'navigate': {
          const url = String(req.payload?.url ?? '');
          if (!url) throw new Error('Missing URL');
          await webview.loadURL(url);
          data = { url: webview.getURL(), title: webview.getTitle() };
          break;
        }
        case 'back':
          if (webview.canGoBack()) webview.goBack();
          data = { url: webview.getURL() };
          break;
        case 'forward':
          if (webview.canGoForward()) webview.goForward();
          data = { url: webview.getURL() };
          break;
        case 'reload':
          webview.reload();
          data = { url: webview.getURL() };
          break;
        case 'url':
          data = { url: webview.getURL(), title: webview.getTitle() };
          break;
        case 'eval': {
          const code = String(req.payload?.code ?? '');
          const result = await webview.executeJavaScript(code, true);
          data = { result };
          break;
        }
        case 'snapshot': {
          const snapshot = await webview.executeJavaScript(`
            (() => {
              const items = [];
              const nodes = document.querySelectorAll('a, button, input, textarea, select, h1, h2, h3, [role="button"], [role="link"]');
              let idx = 0;
              for (const el of nodes) {
                if (idx >= 80) break;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) continue;
                idx++;
                items.push({
                  tag: el.tagName.toLowerCase(),
                  role: el.getAttribute('role') || undefined,
                  text: (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 120),
                  href: el.getAttribute('href') || undefined,
                });
              }
              return {
                title: document.title,
                url: location.href,
                textPreview: (document.body?.innerText || '').trim().slice(0, 2000),
                elements: items,
              };
            })()
          `);
          data = snapshot;
          break;
        }
      }

      window.unimux.sendBrowserBridgeResponse({
        requestId: req.requestId,
        ok: true,
        data,
      });
    } catch (err) {
      window.unimux.sendBrowserBridgeResponse({
        requestId: req.requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export const browserBridge = new BrowserBridgeService();
