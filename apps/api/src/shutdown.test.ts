import { describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.js';
import { createShutdown } from './shutdown.js';

/** An app whose `/ready` request stays in flight until `finish` is called. */
async function appWithSlowRequest(onClose: () => void = () => undefined) {
  let finish: () => void = () => undefined;
  let started: () => void = () => undefined;
  const inFlight = new Promise<void>((resolve) => (started = resolve));
  const app = buildApp({
    checkReady: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
        started();
      }),
  });
  app.addHook('onClose', () => {
    onClose();
    return Promise.resolve();
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = fetch(`${url}/ready`, { headers: { connection: 'close' } });
  await inFlight;
  return {
    app,
    response,
    finish: () => {
      finish();
    },
  };
}

describe('createShutdown', () => {
  it('lets a request in flight finish, closes, and exits once with 0', async () => {
    const onClose = vi.fn();
    const { app, response, finish } = await appWithSlowRequest(onClose);
    const exit = vi.fn();
    const shutdown = createShutdown(app, { timeoutMs: 5000, exit });

    const first = shutdown('SIGTERM');
    await shutdown('SIGINT');
    expect(exit).not.toHaveBeenCalled();
    finish();

    expect((await response).status).toBe(200);
    await first;
    expect(onClose).toHaveBeenCalledOnce();
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('exits with 1 when draining takes too long', async () => {
    const { app, response, finish } = await appWithSlowRequest();
    const exit = vi.fn();

    const stopping = createShutdown(app, { timeoutMs: 20, exit })('SIGTERM');
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(1);
    });

    finish();
    await response;
    await stopping;
  });
});
