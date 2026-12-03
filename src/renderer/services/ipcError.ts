/** The message of an error thrown by a main/host call, without Electron's "Error invoking remote method" prefix. */
export function ipcErrorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
