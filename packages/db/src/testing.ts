import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from './migrate.js';

/** A migrated, throwaway database for one test file. */
export interface TestDatabase {
  /** Connection string of the fresh, fully migrated database. */
  readonly url: string;
  /** Pool connected to that database; closed by `stop`. */
  readonly pool: pg.Pool;
  /** Closes the pool and removes the database or container. */
  stop(): Promise<void>;
}

/**
 * Starts an isolated, fully migrated PostgreSQL database.
 *
 * With `TEST_DATABASE_URL` set (a server where the user may create databases) it creates a
 * uniquely named database on that server and drops it on `stop`. Otherwise it starts a
 * disposable `postgres:16-alpine` container through Testcontainers, which needs Docker.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const serverUrl = process.env['TEST_DATABASE_URL'];
  return serverUrl === undefined || serverUrl === '' ? startContainer() : startOnServer(serverUrl);
}

async function startOnServer(serverUrl: string): Promise<TestDatabase> {
  const name = `khata_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const database = await prepare(url.toString());

  return {
    ...database,
    async stop() {
      await database.stop();
      const cleanup = new pg.Client({ connectionString: serverUrl });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

async function startContainer(): Promise<TestDatabase> {
  // Imported lazily so that runs with TEST_DATABASE_URL never load Docker tooling.
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  try {
    const database = await prepare(container.getConnectionUri());
    return {
      ...database,
      async stop() {
        await database.stop();
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

async function prepare(url: string): Promise<TestDatabase> {
  await migrate(url);
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  return {
    url,
    pool,
    async stop() {
      await pool.end();
    },
  };
}
