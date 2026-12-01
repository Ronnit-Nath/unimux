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
import { browserBridge } from '@renderer/services/browserBridge';
import type { WebviewElement } from '@renderer/types';

interface Props {
  surface: BrowserSurfaceModel;
  workspaceId: string;
  paneId: string;
  isVisible: boolean;
}

function normalizeAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'https://example.com';
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[^\s]+\.[^\s]{2,}/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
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
    const target = normalizeAddress(raw);
    setAddress(target);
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
          src={surface.url}
          style={{ width: '100%', height: '100%', display: 'inline-flex' }}
          allowpopups={'true' as unknown as boolean}
        />
      </div>
    </div>
  );
};
