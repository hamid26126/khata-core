import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import swagger from '@fastify/swagger';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyServerOptions,
  LogController,
} from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { errorResponseSchema, mapError } from './errors.ts';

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
    // Errors raised before routing, such as a malformed URL, skip the error handler and hooks.
    frameworkErrors: (error, request, reply) => {
      const { status, body } = mapError(error);
      // The reply is typed without a route here, which leaves no valid argument for `send`.
      const untyped: FastifyReply = reply;
      void untyped.header('x-request-id', request.id).code(status).send(body);
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((error, request, reply) => {
    const { status, body } = mapError(error);
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    return reply.code(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No such route' } }),
  );

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  void app.register(swagger, {
    openapi: { openapi: '3.1.0', info: { title: 'khata-core API', version: '0.0.0' } },
    transform: jsonSchemaTransform,
  });

  // Registered after swagger, which only documents routes added once it has loaded.
  void app.register((instance, _options, done) => {
    const routes = instance.withTypeProvider<ZodTypeProvider>();

    // Liveness: the process is up. It must not touch the database, or an outage there would make
    // an orchestrator restart healthy API processes.
    routes.get(
      '/health',
      {
        schema: {
          response: { 200: z.object({ status: z.literal('ok') }), default: errorResponseSchema },
        },
      },
      () => ({ status: 'ok' as const }),
    );

    routes.get(
      '/ready',
      {
        schema: {
          response: {
            200: z.object({ status: z.literal('ready') }),
            503: z.object({ status: z.literal('unavailable') }),
            default: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        try {
          await withTimeout(options.checkReady(), options.readyTimeoutMs ?? 2000);
          return { status: 'ready' as const };
        } catch (error) {
          // The reason goes to the log only: it can name hosts and users.
          request.log.warn({ err: error }, 'readiness check failed');
          return reply.code(503).send({ status: 'unavailable' as const });
        }
      },
    );

    routes.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());
    done();
  });

  return app;
}
