import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-harden-'));
vi.mock('electron', () => ({ app: { getPath: () => tmpRoot } }));

import {
  BROWSER_PARTITION,
  IPC_SCHEMAS,
  decidePermission,
  hardenWebviewAttach,
  isAppUrl,
  isSafeExternalUrl,
  isTrustedIpcSender,
  mainWindowWebPreferences,
  resolveRendererTarget,
  validateIpcArgs,
} from '../electron/main/security';
import { buildCsp, cspHtmlPlugin } from '../src/shared/csp';
import { isAllowedBrowserUrl } from '../src/shared/urlPolicy';
import { ControlServer } from '../electron/main/controlServer';
import { MuxStateManager } from '../electron/main/muxState';
import type { PtyManager } from '../electron/main/ptyManager';
import { SessionStore } from '../electron/main/sessionStore';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('A3: main window', () => {
  it('runs the renderer isolated and sandboxed with the typed preload only', () => {
    const prefs = mainWindowWebPreferences('C:\\app\\preload.js');
    expect(prefs).toMatchObject({
      preload: 'C:\\app\\preload.js',
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: true,
    });
    expect(prefs).not.toHaveProperty('enableBlinkFeatures');
  });

  it('ignores VITE_DEV_SERVER_URL in packaged builds', () => {
    const indexHtml = 'C:\\app\\dist\\index.html';
    expect(resolveRendererTarget({ isPackaged: true, devServerUrl: 'http://localhost:5173', indexHtml })).toEqual({
      kind: 'file',
      path: indexHtml,
    });
    expect(resolveRendererTarget({ isPackaged: false, devServerUrl: 'http://localhost:5173', indexHtml })).toEqual({
      kind: 'url',
      url: 'http://localhost:5173',
    });
    expect(resolveRendererTarget({ isPackaged: false, indexHtml })).toEqual({ kind: 'file', path: indexHtml });
    // A dev URL must be local.
    expect(resolveRendererTarget({ isPackaged: false, devServerUrl: 'https://evil.example', indexHtml })).toEqual({
      kind: 'file',
      path: indexHtml,
    });
  });

  it('recognises only the app page as the app', () => {
    const file = { kind: 'file' as const, path: 'C:\\app\\dist\\index.html' };
    expect(isAppUrl('file:///C:/app/dist/index.html', file)).toBe(true);
    expect(isAppUrl('file:///C:/app/dist/index.html#x', file)).toBe(true);
    expect(isAppUrl('file:///C:/Users/me/evil.html', file)).toBe(false);
    expect(isAppUrl('https://example.com/', file)).toBe(false);
    const dev = { kind: 'url' as const, url: 'http://localhost:5173' };
    expect(isAppUrl('http://localhost:5173/', dev)).toBe(true);
    expect(isAppUrl('http://localhost:5174/', dev)).toBe(false);
  });

  it('accepts IPC only from the main frame of the main window on the app page', () => {
    const target = { kind: 'file' as const, path: 'C:\\app\\dist\\index.html' };
    const ok = { isMainWindow: true, isMainFrame: true, url: 'file:///C:/app/dist/index.html' };
    expect(isTrustedIpcSender(ok, target)).toBe(true);
    expect(isTrustedIpcSender({ ...ok, isMainWindow: false }, target)).toBe(false);
    expect(isTrustedIpcSender({ ...ok, isMainFrame: false }, target)).toBe(false);
    expect(isTrustedIpcSender({ ...ok, url: 'https://example.com' }, target)).toBe(false);
    expect(isTrustedIpcSender(null, target)).toBe(false);
  });
});

describe('A3: IPC argument validation', () => {
  it('every channel the preload uses has a schema', () => {
    const preload = read('electron/preload/index.ts');
    const channels = new Set(
      [...preload.matchAll(/ipcRenderer\.(?:invoke|send)\('([^']+)'/g)].map((m) => m[1]),
    );
    expect(channels.size).toBeGreaterThan(20);
    for (const ch of channels) expect(IPC_SCHEMAS, ch).toHaveProperty(ch);
  });

  it('rejects wrong types, sizes and values', () => {
    expect(validateIpcArgs('mux:rename-workspace', ['ws_1', 'New name'])).toBe(true);
    expect(validateIpcArgs('mux:rename-workspace', ['ws_1', 42])).toBe(false);
    expect(validateIpcArgs('mux:rename-workspace', ['ws_1'])).toBe(false);
    expect(validateIpcArgs('mux:rename-workspace', ['ws_1', 'x'.repeat(10_000)])).toBe(false);
    expect(validateIpcArgs('pty:resize', ['surf_1', 120, 40])).toBe(true);
    expect(validateIpcArgs('pty:resize', ['surf_1', -1, 40])).toBe(false);
    expect(validateIpcArgs('pty:resize', ['surf_1', 1.5, 40])).toBe(false);
    expect(validateIpcArgs('mux:split-pane', [{ orientation: 'right' }])).toBe(true);
    expect(validateIpcArgs('mux:split-pane', [{ orientation: 'sideways' }])).toBe(false);
    expect(validateIpcArgs('mux:split-pane', [{ orientation: 'right', surfaceType: 'browser', url: 'file:///C:/' }])).toBe(false);
    expect(validateIpcArgs('mux:cycle-workspace', [1])).toBe(true);
    expect(validateIpcArgs('mux:cycle-workspace', [5])).toBe(false);
    expect(validateIpcArgs('mux:update-settings', [{ fontSize: 14 }])).toBe(true);
    expect(validateIpcArgs('mux:update-settings', ['nope'])).toBe(false);
    expect(validateIpcArgs('no:such-channel', [])).toBe(false);
  });
});

describe('A3: browser panes', () => {
  it('allows only web URLs', () => {
    for (const ok of ['https://example.com', 'http://localhost:5173/x', 'about:blank']) {
      expect(isAllowedBrowserUrl(ok), ok).toBe(true);
    }
    for (const bad of [
      'file:///C:/Windows/win.ini',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'view-source:https://example.com',
      'chrome-extension://abc/x.html',
      'about:config',
      'not a url',
    ]) {
      expect(isAllowedBrowserUrl(bad), bad).toBe(false);
    }
  });

  it('locks every webview down before it attaches', () => {
    const prefs: Record<string, unknown> = {
      preload: 'C:\\evil.js',
      preloadURL: 'file:///C:/evil.js',
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
    };
    const ok = hardenWebviewAttach(prefs, { src: 'https://example.com', partition: BROWSER_PARTITION });
    expect(ok).toBe(true);
    expect(prefs).not.toHaveProperty('preload');
    expect(prefs).not.toHaveProperty('preloadURL');
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      partition: BROWSER_PARTITION,
    });
    expect(BROWSER_PARTITION).toBe('persist:browser');
  });

  it('refuses webviews with a non-web URL or another partition', () => {
    expect(hardenWebviewAttach({}, { src: 'file:///C:/', partition: BROWSER_PARTITION })).toBe(false);
    expect(hardenWebviewAttach({}, { src: 'https://example.com', partition: '' })).toBe(false);
    expect(hardenWebviewAttach({}, { src: 'https://example.com', partition: 'persist:other' })).toBe(false);
  });

  it('the browser pane uses the browser partition', () => {
    expect(read('src/renderer/components/BrowserSurface.tsx')).toMatch(/partition=\{BROWSER_PARTITION\}|partition="persist:browser"/);
  });

  it('denies permissions by default, asks for sensitive ones, allows a few harmless ones', () => {
    expect(decidePermission('media', 'browser')).toBe('ask');
    expect(decidePermission('geolocation', 'browser')).toBe('ask');
    expect(decidePermission('notifications', 'browser')).toBe('ask');
    expect(decidePermission('display-capture', 'browser')).toBe('ask');
    expect(decidePermission('fullscreen', 'browser')).toBe('allow');
    expect(decidePermission('clipboard-sanitized-write', 'browser')).toBe('allow');
    expect(decidePermission('clipboard-read', 'browser')).toBe('ask');
    expect(decidePermission('openExternal', 'browser')).toBe('deny');
    expect(decidePermission('something-new', 'browser')).toBe('deny');
    // The app's own page only needs the clipboard (terminal copy/paste).
    expect(decidePermission('clipboard-read', 'app')).toBe('allow');
    expect(decidePermission('clipboard-sanitized-write', 'app')).toBe('allow');
    expect(decidePermission('media', 'app')).toBe('deny');
  });

  it('opens only http(s) links in the system browser', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true);
    expect(isSafeExternalUrl('http://localhost:3000')).toBe(true);
    expect(isSafeExternalUrl('file:///C:/Windows/System32/calc.exe')).toBe(false);
    expect(isSafeExternalUrl('ms-settings:privacy')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('\\\\server\\share\\x.exe')).toBe(false);
  });
});

describe('A3: Content-Security-Policy', () => {
  const directive = (csp: string, name: string) =>
    csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '';

  it('is strict in production', () => {
    const csp = buildCsp('production');
    expect(directive(csp, 'default-src')).toBe("default-src 'self'");
    expect(directive(csp, 'script-src')).toBe("script-src 'self'");
    expect(directive(csp, 'object-src')).toBe("object-src 'none'");
    expect(directive(csp, 'base-uri')).toBe("base-uri 'none'");
    expect(directive(csp, 'form-action')).toBe("form-action 'none'");
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(csp).not.toMatch(/https?:/);
  });

  it('only loosens what Vite HMR needs in development', () => {
    const csp = buildCsp('development');
    expect(directive(csp, 'connect-src')).toMatch(/ws:\/\/localhost:5173/);
    expect(csp).not.toMatch(/unsafe-eval/);
  });

  it('is injected into index.html as a meta tag', () => {
    const plugin = cspHtmlPlugin();
    const html = '<html><head><meta charset="UTF-8" /></head><body></body></html>';
    const out = (plugin.transformIndexHtml as (h: string, ctx: { server?: unknown }) => string)(html, {});
    expect(out).toContain('http-equiv="Content-Security-Policy"');
    expect(out).toContain(buildCsp('production'));
  });
});

describe('A3: CLI browser eval is off by default', () => {
  function setup(confirm?: (script: string) => Promise<'deny' | 'once' | 'session'>) {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    const mux = new MuxStateManager(new SessionStore(dir), [], 'test');
    const ws = mux.getActiveWorkspace();
    const browser = mux.splitWorkspacePane({
      workspaceId: ws.id,
      orientation: 'right',
      surfaceType: 'browser',
      url: 'https://example.com',
    })!;
    const bridge = vi.fn(async (req: { requestId: string; action: string }) => ({
      requestId: req.requestId,
      ok: true,
      data: { result: 2 },
    }));
    const server = new ControlServer(mux, {} as PtyManager, {
      onKillSurfaces: () => {},
      onNotifyDesktop: () => {},
      onFocusWindow: () => {},
      onBrowserBridge: bridge,
      onConfirmBrowserEval: confirm,
    });
    return { server, bridge, surfaceId: browser.surface.id };
  }
  const evalArgs = (surface: string) => ({ action: 'eval', code: '1+1', surface });

  it('refuses eval when nobody confirms it', async () => {
    const t = setup();
    await expect(t.server.dispatch('browser', evalArgs(t.surfaceId))).rejects.toThrow(/eval/i);
    expect(t.bridge).not.toHaveBeenCalled();
  });

  it('shows the script and refuses when the user declines', async () => {
    const confirm = vi.fn(async () => 'deny' as const);
    const t = setup(confirm);
    await expect(t.server.dispatch('browser', evalArgs(t.surfaceId))).rejects.toThrow(/declined/i);
    expect(confirm).toHaveBeenCalledWith('1+1', t.surfaceId);
    expect(t.bridge).not.toHaveBeenCalled();
  });

  it('"run once" asks again next time; "allow for this session" stops asking', async () => {
    const answers: Array<'once' | 'session'> = ['once', 'session'];
    const confirm = vi.fn(async () => answers.shift() ?? ('deny' as const));
    const t = setup(confirm);
    await t.server.dispatch('browser', evalArgs(t.surfaceId));
    await t.server.dispatch('browser', evalArgs(t.surfaceId));
    await t.server.dispatch('browser', evalArgs(t.surfaceId));
    await t.server.dispatch('browser', evalArgs(t.surfaceId));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(t.bridge).toHaveBeenCalledTimes(4);
  });

  it('other browser actions do not need the confirmation', async () => {
    const t = setup();
    await t.server.dispatch('browser', { action: 'url', surface: t.surfaceId });
    expect(t.bridge).toHaveBeenCalledTimes(1);
  });

  it('refuses to navigate a browser pane to a non-web URL', async () => {
    const t = setup();
    await expect(
      t.server.dispatch('browser', { action: 'navigate', url: 'file:///C:/Windows/win.ini', surface: t.surfaceId }),
    ).rejects.toThrow(/not allowed/i);
    await expect(t.server.dispatch('open-url', { url: 'javascript:alert(1)' })).rejects.toThrow(/not allowed/i);
    expect(t.bridge).not.toHaveBeenCalled();
  });
});

describe('A3: wiring', () => {
  it('main installs the webview, permission, navigation and window-open guards', () => {
    const src = read('electron/main/index.ts');
    for (const needle of [
      'will-attach-webview',
      'setPermissionRequestHandler',
      'setPermissionCheckHandler',
      'will-navigate',
      'setWindowOpenHandler',
      'mainWindowWebPreferences',
      'resolveRendererTarget',
      'isTrustedIpcSender',
    ]) {
      expect(src, needle).toContain(needle);
    }
  });
});
