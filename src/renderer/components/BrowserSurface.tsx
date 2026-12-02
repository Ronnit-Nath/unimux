import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  ExternalLink,
  Globe,
  RotateCw,
  X,
} from 'lucide-react';
import type { BrowserSurface as BrowserSurfaceModel } from '@shared/types';
import { BROWSER_PARTITION, isAllowedBrowserUrl, normalizeUrl } from '@shared/urlPolicy';
import { browserBridge } from '@renderer/services/browserBridge';
import type { WebviewElement } from '@renderer/types';

interface Props {
  surface: BrowserSurfaceModel;
  workspaceId: string;
  paneId: string;
  isVisible: boolean;
}

export const BrowserSurfaceView: React.FC<Props> = ({
  surface,
  workspaceId,
  paneId,
  isVisible,
}) => {
  const webviewRef = useRef<WebviewElement | null>(null);
  const [address, setAddress] = useState(surface.url);
  const [isLoading, setIsLoading] = useState(false);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  // The webview's src is set once, from the URL at mount. surface.url is only a record of
  // where the page is (it echoes back after every navigation, e.g. with a trailing slash
  // added); feeding it back into src would navigate again and abort the load in progress.
  // Later navigation always goes through loadURL (address bar, CLI bridge).
  const [initialSrc] = useState(() => (isAllowedBrowserUrl(surface.url) ? surface.url : 'about:blank'));

  useEffect(() => {
    setAddress(surface.url);
  }, [surface.url]);

  useEffect(() => {
    const el = webviewRef.current;
    if (!el) return;

    browserBridge.register(surface.id, el);

    const syncNavState = () => {
      try {
        const currentUrl = el.getURL();
        const title = el.getTitle();
        setCanBack(el.canGoBack());
        setCanForward(el.canGoForward());
        if (currentUrl) {
          setAddress(currentUrl);
          void window.unimux.updateSurface(surface.id, {
            url: currentUrl,
            title: title || currentUrl,
            canGoBack: el.canGoBack(),
            canGoForward: el.canGoForward(),
          });
        }
      } catch {
        // webview not ready yet
      }
    };

    const onStartLoad = () => setIsLoading(true);
    const onStopLoad = () => {
      setIsLoading(false);
      syncNavState();
    };
    const onDidNavigate = () => syncNavState();
    const onTitleUpdated = (ev: Event & { title?: string }) => {
      if (ev.title) {
        void window.unimux.updateSurface(surface.id, { title: ev.title });
      }
    };

    el.addEventListener('did-start-loading', onStartLoad);
    el.addEventListener('did-stop-loading', onStopLoad);
    el.addEventListener('did-navigate', onDidNavigate);
    el.addEventListener('did-navigate-in-page', onDidNavigate);
    el.addEventListener('page-title-updated', onTitleUpdated);

    return () => {
      browserBridge.unregister(surface.id, el);
      el.removeEventListener('did-start-loading', onStartLoad);
      el.removeEventListener('did-stop-loading', onStopLoad);
      el.removeEventListener('did-navigate', onDidNavigate);
      el.removeEventListener('did-navigate-in-page', onDidNavigate);
      el.removeEventListener('page-title-updated', onTitleUpdated);
    };
  }, [surface.id]);

  const navigateTo = (raw: string) => {
    const target = normalizeUrl(raw);
    setAddress(target);
    if (!isAllowedBrowserUrl(target)) {
      // Main refuses these too; say why instead of silently doing nothing.
      setBlockedUrl(target);
      return;
    }
    setBlockedUrl(null);
    const el = webviewRef.current;
    if (el) {
      void el.loadURL(target);
    }
    void window.unimux.updateSurface(surface.id, { url: target });
  };

  const toggleDevTools = () => {
    const el = webviewRef.current;
    if (!el) return;
    try {
      const wcId = el.getWebContentsId();
      window.unimux.openWebviewDevTools(wcId);
    } catch {
      // Ignore before dom-ready
    }
  };

  return (
    <div
      style={{
        display: isVisible ? 'flex' : 'none',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        background: 'var(--bg-surface)',
      }}
      onMouseDown={() => void window.unimux.focusPane(workspaceId, paneId)}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 8px',
          background: 'var(--bg-sidebar)',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          className="icon-btn"
          disabled={!canBack}
          title="Back"
          style={{ opacity: canBack ? 1 : 0.35 }}
          onClick={() => webviewRef.current?.goBack()}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          disabled={!canForward}
          title="Forward"
          style={{ opacity: canForward ? 1 : 0.35 }}
          onClick={() => webviewRef.current?.goForward()}
        >
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={isLoading ? 'Stop' : 'Reload'}
          onClick={() => (isLoading ? webviewRef.current?.stop() : webviewRef.current?.reload())}
        >
          {isLoading ? <X size={14} /> : <RotateCw size={14} />}
        </button>

        <form
          style={{ flex: 1, display: 'flex', alignItems: 'center' }}
          onSubmit={(e) => {
            e.preventDefault();
            navigateTo(address);
          }}
        >
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: 'var(--bg-base)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: '3px 8px',
            }}
          >
            <Globe size={12} style={{ color: isLoading ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="Enter URL or localhost:3000..."
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontFamily: 'var(--font-mono)',
              }}
            />
          </div>
        </form>

        <button
          type="button"
          className="icon-btn"
          title="Toggle DevTools"
          onClick={toggleDevTools}
        >
          <Code2 size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Open in External Browser"
          onClick={() => window.unimux.openExternalUrl(address)}
        >
          <ExternalLink size={14} />
        </button>
      </div>

      <div style={{ position: 'relative', flex: 1, minHeight: 0, background: '#ffffff' }}>
        <webview
          ref={(node) => {
            webviewRef.current = node as WebviewElement | null;
          }}
          src={initialSrc}
          partition={BROWSER_PARTITION}
          style={{ width: '100%', height: '100%', display: 'inline-flex' }}
          // Popups never open: main's window-open handler denies them and sends http(s) links
          // to the system browser. Without this attribute target=_blank links would do nothing.
          allowpopups={'true' as unknown as boolean}
        />
        {blockedUrl && (
          <div
            role="alert"
            style={{
              position: 'absolute',
              top: 8,
              left: 8,
              right: 8,
              padding: '8px 10px',
              borderRadius: 6,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--danger)',
              color: 'var(--text-primary)',
              fontSize: 12,
            }}
          >
            Browser panes only open web pages (http or https). Blocked: <code>{blockedUrl}</code>
          </div>
        )}
      </div>
    </div>
  );
};
