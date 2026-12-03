import type { RendererErrorReport } from '@shared/types';

/** The text of anything thrown (an Error's message, else its string form). */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  try {
    return typeof error === 'string' ? error : JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Sends an error to main.log (`sys:log-error`), cut to the sizes main accepts. Never throws:
 * it runs inside error boundaries and window error handlers.
 */
export function reportRendererError(source: string, error: unknown, componentStack?: string | null): void {
  try {
    const report: RendererErrorReport = {
      source: source.slice(0, 100),
      message: errorText(error).slice(0, 4000),
    };
    if (error instanceof Error && error.stack) report.stack = error.stack.slice(0, 20_000);
    if (componentStack) report.componentStack = componentStack.slice(0, 20_000);
    window.unimux?.logRendererError?.(report);
  } catch {
    // reporting must never throw from an error path
  }
}

/** Uncaught errors and unhandled rejections anywhere in the renderer go to main.log too. */
export function installWindowErrorReporting(): void {
  window.addEventListener('error', (e) => reportRendererError('window', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => reportRendererError('window (unhandled rejection)', e.reason));
}
