import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Fastify, { type FastifyInstance, type FastifyServerOptions, LogController } from 'fastify';

export interface AppOptions {
  /** Passed to Fastify's pino logger. Logging is off when omitted. */
  readonly logger?: FastifyServerOptions['logger'];
  /** Resolves when the app can serve requests, rejects when it cannot. */
  readonly checkReady: () => Promise<void>;
  /** How long `/ready` waits for `checkReady` before reporting unavailable. */
  readonly readyTimeoutMs?: number;
}

/** A caller's request id is reused only if it is short and safe to put in logs and headers. */
const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

function requestId(request: IncomingMessage): string {
  const given = request.headers['x-request-id'];
  return typeof given === 'string' && REQUEST_ID.test(given) ? given : randomUUID();
}

async function withTimeout(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Readiness check took longer than ${ms.toString()} ms`));
    }, ms);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Builds the HTTP app without listening, so tests can drive it in process. */
export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    genReqId: requestId,
    requestIdHeader: false,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // Liveness: the process is up. It must not touch the database, or an outage there would make
  // an orchestrator restart healthy API processes.
  app.get('/health', () => ({ status: 'ok' }));

  app.get('/ready', async (request, reply) => {
    try {
      await withTimeout(options.checkReady(), options.readyTimeoutMs ?? 2000);
      return { status: 'ready' };
    } catch (error) {
      // The reason goes to the log only: it can name hosts and users.
      request.log.warn({ err: error }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  return app;
}
