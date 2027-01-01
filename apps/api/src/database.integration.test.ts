import { startTestDatabase, type TestDatabase } from '@khata/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { createDatabase } from './database.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestDatabase();
});

afterAll(async () => {
  await db.stop();
});

async function readiness(url: string): Promise<number> {
  const database = createDatabase(url, () => undefined);
  const app = buildApp({ checkReady: () => database.ping() });
  try {
    return (await app.inject('/ready')).statusCode;
  } finally {
    await database.pool.end();
  }
}

describe('readiness against PostgreSQL', () => {
  it('is ready when the database answers', async () => {
    expect(await readiness(db.url)).toBe(200);
  });

  it('is unavailable when the database cannot be reached', async () => {
    // Nothing listens on port 1.
    expect(await readiness('postgres://khata:khata@127.0.0.1:1/khata')).toBe(503);
  });
});
