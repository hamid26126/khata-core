import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDatabase } from './database.ts';
import { createShutdown } from './shutdown.ts';

const config = loadConfig(process.env);

const database = createDatabase(config.DATABASE_URL, (error) => {
  app.log.error({ err: error }, 'idle database connection failed');
});
const app = buildApp({ logger: { level: config.LOG_LEVEL }, checkReady: () => database.ping() });
app.addHook('onClose', async () => {
  await database.pool.end();
});

const shutdown = createShutdown(app, {
  timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
  exit: (code) => process.exit(code),
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal));
}

await app.listen({ host: config.HOST, port: config.PORT });
