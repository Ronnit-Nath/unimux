// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserSurface } from '../src/shared/types';

// The component only talks to main through window.unimux.
const updateSurface = vi.fn(async () => {});
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = {
    updateSurface,
    focusPane: vi.fn(async () => {}),
    onBrowserBridgeRequest: vi.fn(() => () => {}),
    sendBrowserBridgeResponse: vi.fn(),
    openWebviewDevTools: vi.fn(),
  };
});

const surface = (url: string): BrowserSurface => ({
  id: 'surf_b',
  type: 'browser',
  title: 'Example',
  url,
  createdAt: 0,
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

async function mount(url: string) {
  const { BrowserSurfaceView } = await import('../src/renderer/components/BrowserSurface');
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const render = (u: string) =>
    act(() => {
      root!.render(<BrowserSurfaceView surface={surface(u)} workspaceId="ws" paneId="pane" isVisible />);
    });
  render(url);
  const webview = container.querySelector('webview')!;
  return { webview, render };
}

describe('browser pane loads each page once', () => {
  it('does not reload when the stored URL catches up with the page (trailing slash)', async () => {
    const { webview, render } = await mount('https://example.com');
    expect(webview.getAttribute('src')).toBe('https://example.com');

    // The page finished loading; main stores the URL the webview reports.
    render('https://example.com/');
    // Changing src would make the webview navigate again, aborting the first load.
    expect(webview.getAttribute('src')).toBe('https://example.com');
  });

  it('does not reload when the page navigates itself and the state follows', async () => {
    const { webview, render } = await mount('https://example.com/');
    render('https://example.com/docs');
    render('https://example.com/docs#intro');
    expect(webview.getAttribute('src')).toBe('https://example.com/');
  });

  it('a blocked stored URL still starts at about:blank', async () => {
    const { webview } = await mount('file:///C:/secret.txt');
    expect(webview.getAttribute('src')).toBe('about:blank');
  });
});
