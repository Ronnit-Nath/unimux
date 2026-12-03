// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const listeners: { reload?: (port: number) => void } = {};
  const api = {
    onBrowserBridgeRequest: () => () => {},
    onBrowserReload: (cb: (port: number) => void) => {
      listeners.reload = cb;
      return () => {};
    },
    openPortOffer: vi.fn(async () => {}),
    dismissPortOffer: vi.fn(async () => {}),
  };
  (window as unknown as { unimux: unknown }).unimux = api;
  return { api, listeners };
});

import { PortOfferBar } from '../src/renderer/components/PortOfferBar';
import { browserBridge } from '../src/renderer/services/browserBridge';
import type { WebviewElement } from '../src/renderer/types';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('E4: the dev server offer', () => {
  it('offers each new port with Open in browser split and Dismiss', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<PortOfferBar workspaceId="w1" ports={[5173, 3000]} />));
    expect(host.textContent).toContain('localhost:5173');
    expect(host.textContent).toContain('localhost:3000');
    const buttons = [...host.querySelectorAll('button')];
    await act(async () => buttons.find((b) => b.textContent === 'Open in browser split')!.click());
    expect(h.api.openPortOffer).toHaveBeenCalledWith('w1', 5173);
    await act(async () => buttons.find((b) => b.getAttribute('aria-label') === 'Dismiss localhost:3000')!.click());
    expect(h.api.dismissPortOffer).toHaveBeenCalledWith('w1', 3000);
  });

  it('shows nothing without offers', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<PortOfferBar workspaceId="w1" ports={[]} />));
    expect(host.textContent).toBe('');
  });
});

describe('E4: reloading browser panes when their server restarts', () => {
  it('reloads only panes on that local port', () => {
    const view = (url: string) => ({ getURL: () => url, reload: vi.fn() }) as unknown as WebviewElement & { reload: ReturnType<typeof vi.fn> };
    const a = view('http://localhost:3000/app');
    const b = view('http://127.0.0.1:3000/');
    const c = view('http://localhost:5173/');
    const d = view('https://example.com/');
    browserBridge.register('a', a);
    browserBridge.register('b', b);
    browserBridge.register('c', c);
    browserBridge.register('d', d);
    h.listeners.reload!(3000);
    expect(a.reload).toHaveBeenCalled();
    expect(b.reload).toHaveBeenCalled();
    expect(c.reload).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
  });
});
