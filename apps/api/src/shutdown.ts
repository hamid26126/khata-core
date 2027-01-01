import type { FastifyInstance } from 'fastify';

export interface ShutdownOptions {
  readonly timeoutMs: number;
  /** Ends the process. Injected so that tests can observe the exit code. */
  readonly exit: (code: number) => void;
}

/**
 * Returns a handler that stops accepting connections, lets requests in flight finish, runs the
 * app's `onClose` hooks and exits with 0. Exits with 1 if that fails or outlasts `timeoutMs`.
 * Calls after the first are ignored, so a repeated signal cannot cut the drain short.
 */
export function createShutdown(
  app: FastifyInstance,
  { timeoutMs, exit }: ShutdownOptions,
): (reason: string) => Promise<void> {
  let started = false;
  return async (reason) => {
    if (started) return;
    started = true;
    app.log.info({ reason }, 'shutting down');
    const deadline = setTimeout(() => {
      app.log.error('shutdown timed out');
      exit(1);
    }, timeoutMs);
    try {
      await app.close();
      clearTimeout(deadline);
      exit(0);
    } catch (error) {
      clearTimeout(deadline);
      app.log.error({ err: error }, 'shutdown failed');
      exit(1);
    }
  };
}
