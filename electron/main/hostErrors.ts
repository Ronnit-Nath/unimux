/** The palette command that restarts the background host (the message below names it). */
export const RESTART_HOST_COMMAND = 'Restart background host';

/**
 * A host started by an older build doesn't know methods added since: it answers
 * "Unknown app method: fs:list". Say what that means and what to do instead.
 * Every other error is returned as it was.
 */
export function friendlyHostError(err: unknown): unknown {
  const message = err instanceof Error ? err.message : '';
  if (!/^Unknown app method\b/.test(message)) return err;
  return new Error(
    `The background host is running an older version of Unimux and can't do this yet. ` +
      `Restart it: Command Palette → "${RESTART_HOST_COMMAND}" (layout and scrollback are kept).`,
  );
}
