import { HOST_METHOD_NAMES } from '../host/methodNames';

/**
 * C1: how the renderer's IPC channels reach the background host. Electron main still checks
 * every call's sender and arguments (IPC_SCHEMAS); channels in HOST_METHOD_NAMES are then
 * forwarded as `app.call`, the rest are handled by Electron itself.
 */
export const ELECTRON_LOCAL_CHANNELS = [
  'shortcuts:set-recording',
  'shortcuts:set-broadcast',
  'agents:hook-status',
  'agents:hook-preview',
  'agents:hook-apply',
  'browser:bridge-response',
  'win:minimize',
  'win:maximize-toggle',
  'win:close',
  'win:is-maximized',
  'sys:open-external',
  'sys:webview-devtools',
  'sys:pick-folder',
  'sys:trash-item',
  'sys:reveal-path',
  'sys:open-in-editor',
  'sys:open-path',
  'sys:log-error',
  'host:status',
  'host:restart',
  'sys:save-text',
] as const;

/** Renderer channels forwarded to the host. `client:focus` is sent by Electron main itself. */
export const FORWARDED_CHANNELS = HOST_METHOD_NAMES.filter((m) => m !== 'client:focus');

/** Channels the preload uses with `send` (no reply); the rest are `invoke`. */
export const FIRE_AND_FORGET_CHANNELS = new Set(['pty:write', 'pty:resize']);

/** A host event as the renderer IPC message it becomes, or null for events main handles itself. */
export function hostEventToRenderer(event: string, data: unknown): [string, ...unknown[]] | null {
  const d = (data ?? {}) as Record<string, unknown>;
  switch (event) {
    case 'state':
      return ['mux:state', data];
    case 'pty.data':
      return ['pty:data', d.surfaceId, d.data, d.seq];
    case 'pty.exit':
      return ['pty:exit', d.surfaceId, d.exitCode];
    case 'pty.reset':
      return ['pty:reset', d.surfaceId];
    case 'browser.reload':
      return ['browser:reload', d.port];
    case 'fs.changed':
      return ['fs:changed', d.root, d.dirs, d.git];
    default:
      return null;
  }
}
