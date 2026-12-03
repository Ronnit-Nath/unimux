import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WebPreferences } from 'electron';
import { BROWSER_PARTITION, isAllowedBrowserUrl } from '../../src/shared/urlPolicy';
import { isWorktreeAgent } from '../../src/shared/worktrees';

/**
 * Pure security policy for the Electron main process (A3). index.ts applies these; keeping
 * them free of Electron runtime calls makes them unit-testable. See docs/SECURITY.md.
 */

export { BROWSER_PARTITION };

export function mainWindowWebPreferences(preload: string): WebPreferences {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    navigateOnDragDrop: false,
    webviewTag: true,
    spellcheck: false,
  };
}

export type RendererTarget = { kind: 'file'; path: string } | { kind: 'url'; url: string };

const LOCAL_DEV_URL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i;

/** Packaged builds always load the bundled page; a dev server URL must be local. */
export function resolveRendererTarget(opts: {
  isPackaged: boolean;
  devServerUrl?: string;
  indexHtml: string;
}): RendererTarget {
  if (!opts.isPackaged && opts.devServerUrl && LOCAL_DEV_URL.test(opts.devServerUrl)) {
    return { kind: 'url', url: opts.devServerUrl };
  }
  return { kind: 'file', path: opts.indexHtml };
}

function samePath(a: string, b: string): boolean {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** Is `url` the app's own page (ignoring hash and query)? */
export function isAppUrl(url: string, target: RendererTarget): boolean {
  try {
    const u = new URL(url);
    if (target.kind === 'url') return u.origin === new URL(target.url).origin;
    if (u.protocol !== 'file:') return false;
    u.hash = '';
    u.search = '';
    let filePath: string;
    try {
      filePath = fileURLToPath(u);
    } catch {
      // fileURLToPath rejects drive-letter URLs on non-Windows hosts; decode by hand.
      filePath = decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1');
    }
    return samePath(filePath, target.path);
  } catch {
    return false;
  }
}

export interface IpcSenderInfo {
  isMainWindow: boolean;
  isMainFrame: boolean;
  url: string;
}

/** IPC is accepted only from the main frame of the main window showing the app page. */
export function isTrustedIpcSender(sender: IpcSenderInfo | null, target: RendererTarget): boolean {
  return Boolean(sender && sender.isMainWindow && sender.isMainFrame && isAppUrl(sender.url, target));
}

/**
 * Applied in `will-attach-webview`: strip any preload, force isolation and the browser
 * partition. Returns false when the webview must not attach at all.
 */
export function hardenWebviewAttach(
  prefs: Record<string, unknown>,
  params: Record<string, string | undefined>,
): boolean {
  delete prefs.preload;
  delete prefs.preloadURL;
  prefs.nodeIntegration = false;
  prefs.nodeIntegrationInSubFrames = false;
  prefs.contextIsolation = true;
  prefs.sandbox = true;
  prefs.webSecurity = true;
  prefs.allowRunningInsecureContent = false;
  prefs.experimentalFeatures = false;
  prefs.webviewTag = false;
  prefs.partition = BROWSER_PARTITION;
  if (params.partition !== BROWSER_PARTITION) return false;
  return isAllowedBrowserUrl(params.src ?? '');
}

export type PermissionDecision = 'allow' | 'deny' | 'ask';

const APP_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);
const BROWSER_ALLOWED = new Set(['clipboard-sanitized-write', 'fullscreen']);
const BROWSER_ASK = new Set([
  'media',
  'geolocation',
  'notifications',
  'midi',
  'midiSysex',
  'display-capture',
  'pointerLock',
  'idle-detection',
  'window-management',
  'clipboard-read',
  'speaker-selection',
  'storage-access',
  'top-level-storage-access',
  'mediaKeySystem',
]);

/** Default-deny permission policy. `app` is the Unimux page, `browser` a browser pane. */
export function decidePermission(permission: string, context: 'app' | 'browser'): PermissionDecision {
  if (context === 'app') return APP_PERMISSIONS.has(permission) ? 'allow' : 'deny';
  if (BROWSER_ALLOWED.has(permission)) return 'allow';
  if (BROWSER_ASK.has(permission)) return 'ask';
  return 'deny';
}

/** Only http(s) URLs may be handed to shell.openExternal. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// IPC argument schemas. Every channel the preload uses must be listed here; index.ts
// rejects calls whose sender or arguments don't pass.

type Check = (v: unknown) => boolean;
type ArgSpec = { check: Check; optional?: boolean };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (max: number): Check => (v) => typeof v === 'string' && v.length <= max;
const int = (min: number, max: number): Check => (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const num = (min: number, max: number): Check => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const bool: Check = (v) => typeof v === 'boolean';
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const browserUrl: Check = (v) => typeof v === 'string' && v.length <= 8192 && isAllowedBrowserUrl(v);
const shape = (fields: Record<string, ArgSpec>): Check => (v) => {
  if (!isRecord(v)) return false;
  for (const key of Object.keys(v)) {
    const spec = fields[key];
    if (!spec) return false;
    if (v[key] === undefined && spec.optional) continue;
    if (!spec.check(v[key])) return false;
  }
  return Object.entries(fields).every(([k, spec]) => spec.optional || k in v);
};

const req = (check: Check): ArgSpec => ({ check });
const opt = (check: Check): ArgSpec => ({ check, optional: true });

const id = req(str(128));
/** B2/E0: agents with a Connect button (agentHooks.ts HOOK_AGENTS). */
const HOOK_AGENT_IDS = ['claude', 'codex', 'gemini', 'copilot'];
const step = req(oneOf(1, -1));
const title = req(str(500));
const surfaceType = opt(oneOf('terminal', 'browser'));

export const IPC_SCHEMAS: Record<string, ArgSpec[]> = {
  'mux:get-state': [],
  'pty:attach': [id],
  'pty:write': [id, req(str(4 * 1024 * 1024))],
  'pty:resize': [id, req(int(1, 2000)), req(int(1, 1000))],
  'pty:kill': [id],
  'pty:restart': [id, req(oneOf('restart', 'resume', 'dismiss'))],
  'mux:create-workspace': [
    opt(
      shape({
        title: opt(str(500)),
        cwd: opt(str(4096)),
        color: opt(str(32)),
        shellProfileId: opt(str(128)),
        initialUrl: opt(browserUrl),
      }),
    ),
  ],
  'mux:select-workspace': [id],
  'mux:select-workspace-index': [req(int(0, 9999))],
  'mux:cycle-workspace': [step],
  'mux:reorder-workspaces': [req(int(0, 9999)), req(int(0, 9999))],
  'mux:rename-workspace': [id, title],
  'mux:set-workspace-color': [id, req(str(32))],
  'mux:close-workspace': [id],
  'mux:split-pane': [
    req(
      shape({
        workspaceId: opt(str(128)),
        paneId: opt(str(128)),
        orientation: req(oneOf('left', 'right', 'up', 'down')),
        surfaceType,
        url: opt(browserUrl),
        shellProfileId: opt(str(128)),
      }),
    ),
  ],
  'mux:create-surface': [
    req(
      shape({
        workspaceId: opt(str(128)),
        paneId: opt(str(128)),
        surfaceType,
        url: opt(browserUrl),
        shellProfileId: opt(str(128)),
        // E13: Open Terminal Here.
        cwd: opt(str(4096)),
      }),
    ),
  ],
  'mux:focus-pane': [id, id],
  'mux:focus-direction': [req(oneOf('left', 'right', 'up', 'down'))],
  'mux:cycle-focus': [step],
  'mux:select-surface': [id],
  'mux:cycle-surface': [step],
  'mux:close-surface': [id],
  'mux:close-pane': [id, id],
  'mux:set-split-ratio': [id, id, req(num(0, 1))],
  'mux:equalize-splits': [opt(str(128))],
  'mux:toggle-zoom': [opt(str(128)), opt(str(128))],
  'mux:swap-panes': [id, id, id],
  'mux:rename-pane': [id, id, req(str(200))],
  'mux:set-pane-pinned': [id, id, req(bool)],
  'mux:duplicate-pane': [id, id],
  'mux:move-pane': [id, id, id],
  'mux:resize-pane': [req(oneOf('left', 'right', 'up', 'down'))],
  'mux:focus-pane-index': [req(int(0, 8))],
  'pane:scrollback': [id],
  // The patch itself is filtered by sanitizeRendererSurfacePatch.
  'mux:update-surface': [id, req(isRecord)],
  'mux:rename-surface': [id, title],
  'mux:set-control-grant': [id, req(bool)],
  'mux:mark-read': [id],
  'mux:clear-notifications': [opt(str(128))],
  'mux:jump-unread': [],
  'mux:focus-next-state': [req(oneOf('waiting', 'running', 'error', 'idle'))],
  'mux:mark-notification-read': [id],
  'mux:mark-all-read': [],
  'mux:test-notify': [],
  // Fields are filtered and clamped by sanitizeSettingsPatch.
  'mux:update-settings': [req(isRecord)],
  // D1: the host checks the branch name and that the folder is a repo.
  'worktree:create': [
    req(
      shape({
        repoPath: req(str(4096)),
        branch: req(str(200)),
        // E0: an agent id from settings.agents (the host checks it's in the list), or 'shell'.
        agent: req(isWorktreeAgent),
      }),
    ),
  ],
  'worktree:status': [id],
  'worktree:close-workspace': [id, req(shape({ remove: req(bool), force: req(bool) }))],
  'agents:check-installed': [],
  'folders:open': [req(str(4096))],
  'recipe:read': [req(str(4096))],
  'recipe:open': [req(str(4096))],
  'recipe:save': [id, req(bool)],
  'ports:open-offer': [id, req(int(1, 65535))],
  'ports:dismiss-offer': [id, req(int(1, 65535))],
  'activity:get': [id],
  'automation:test': [req(shape({ event: req(oneOf('waiting', 'done', 'error', 'port')), command: req(str(4000)) }))],
  // E9/E11: a text file the user saves (activity export, scrollback export).
  'sys:save-text': [req(str(255)), req(str(16 * 1024 * 1024))],
  'folders:add-to-workspace': [req(str(4096))],
  'folders:pin-recent': [req(str(4096)), req(bool)],
  'folders:remove-recent': [req(str(4096))],
  // E13: the host checks the folder is open and the path stays inside it.
  'fs:list': [req(str(4096)), req(str(4096))],
  'fs:create': [req(str(4096)), req(str(4096)), req(str(255)), req(oneOf('file', 'dir'))],
  'fs:rename': [req(str(4096)), req(str(4096)), req(str(255))],
  'fs:watch': [req((v) => Array.isArray(v) && v.length <= 8 && v.every((x) => typeof x === 'string' && x.length <= 4096))],
  'agents:start-here': [req(str(4096)), req(str(64))],
  // E1: git runs in the workspace's own folder.
  'pane:prompt': [id],
  'search:all': [req(str(1000)), opt(shape({ caseSensitive: opt(bool), regex: opt(bool) }))],
  'review:diff': [id],
  'review:commit': [id, req(str(20000))],
  'review:push': [id],
  'review:open-pr': [id],
  'review:discard': [id],
  'sys:trash-item': [req(str(4096))],
  'sys:reveal-path': [req(str(4096))],
  'sys:open-path': [req(str(4096))],
  'sys:open-in-editor': [req(str(4096)), opt(int(1, 10_000_000)), opt(int(1, 100_000))],
  // D1: a folder picker for the repo (Electron's dialog); the optional start folder.
  'sys:pick-folder': [opt(str(4096)), opt(str(200))],
  'shortcuts:set-recording': [req(bool)],
  'shortcuts:set-broadcast': [req(bool)],
  'agents:hook-status': [],
  'agents:hook-preview': [req(oneOf(...HOOK_AGENT_IDS)), req(oneOf('install', 'uninstall'))],
  'agents:hook-apply': [req(oneOf(...HOOK_AGENT_IDS)), req(oneOf('install', 'uninstall'))],
  'browser:bridge-response': [
    req((v) => isRecord(v) && typeof v.requestId === 'string' && typeof v.ok === 'boolean'),
  ],
  'win:minimize': [],
  'win:maximize-toggle': [],
  'win:close': [],
  'win:is-maximized': [],
  'sys:open-external': [req(str(8192))],
  'sys:webview-devtools': [req(int(0, Number.MAX_SAFE_INTEGER))],
  // The version check on attach (Electron-local).
  'host:status': [],
  'host:restart': [],
  // A renderer error (error boundary / uncaught) for main.log.
  'sys:log-error': [
    req(shape({ source: req(str(100)), message: req(str(4000)), stack: opt(str(20_000)), componentStack: opt(str(20_000)) })),
  ],
  // C1: sent by Electron main to the host (never by the renderer): whether the window has focus.
  'client:focus': [req(bool)],
};

export function validateIpcArgs(channel: string, args: unknown[]): boolean {
  const schema = IPC_SCHEMAS[channel];
  if (!schema) return false;
  if (args.length > schema.length) return false;
  return schema.every((spec, i) => {
    const v = args[i];
    if (v === undefined) return Boolean(spec.optional);
    return spec.check(v);
  });
}
