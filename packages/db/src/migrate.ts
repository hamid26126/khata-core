import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

/** Absolute path of the plain SQL migrations at `db/migrations`. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../../db/migrations', import.meta.url));

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Applies pending migrations (`up`) or reverts the most recent ones (`down`).
 * Migrations run in file-name order inside a lock, so concurrent callers are safe.
 */
export async function migrate(
  databaseUrl: string,
  direction: 'up' | 'down' = 'up',
  count: number = Infinity,
): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count,
    migrationsTable: 'pgmigrations',
    logger: silentLogger,
  });
}
