import type { UnimuxApi } from '../../electron/preload/index';

declare global {
  interface Window {
    unimux: UnimuxApi;
  }
}

export interface WebviewElement extends HTMLElement {
  src: string;
  loadURL: (url: string) => Promise<void>;
  getURL: () => string;
  getTitle: () => string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
  executeJavaScript: <T = unknown>(code: string, userGesture?: boolean) => Promise<T>;
  getWebContentsId: () => number;
  setZoomFactor: (factor: number) => void;
  getZoomFactor: () => number;
}
