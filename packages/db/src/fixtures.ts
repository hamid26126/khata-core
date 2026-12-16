import type pg from 'pg';
import { expect } from 'vitest';

/** SQLSTATE codes the schema is expected to raise. */
export const SQLSTATE = {
  CHECK_VIOLATION: '23514',
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  NOT_NULL_VIOLATION: '23502',
  RESTRICT_VIOLATION: '23001',
} as const;

/** Anything that can run a query: the pool, or one client inside an explicit transaction. */
export interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
}

export interface PostOptions {
  kind?: string;
  reversesId?: string;
  /** Size of the balanced pair of postings, in minor units. */
  amount?: bigint;
}

/**
 * Helpers for integration tests. `getPool` is a function because the pool only exists once
 * `beforeAll` has started the database.
 *
 * Since S7 a transaction must be balanced when it commits and its postings cannot be added later,
 * so `postTransaction` creates the transaction and its postings in one database transaction.
 */
export function createFixtures(getPool: () => pg.Pool) {
  /** Asserts that a statement is rejected by PostgreSQL with the given SQLSTATE code. */
  async function expectViolation(statement: Promise<unknown>, code: string): Promise<void> {
    await expect(statement).rejects.toMatchObject({ code });
  }

  async function insertId(sql: string, params: unknown[] = []): Promise<string> {
    const result = await getPool().query<{ id: string }>(`${sql} RETURNING id`, params);
    const row = result.rows[0];
    if (row === undefined) throw new Error('insert returned no row');
    return row.id;
  }

  /** Runs `work` in BEGIN ... COMMIT, rolling back if it or the COMMIT itself (deferred triggers) fails. */
  async function inTransaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const newShop = (name = 'Test Shop') => insertId('INSERT INTO shops (name) VALUES ($1)', [name]);

  const newAccount = (shopId: string, code = 'cash') =>
    insertId('INSERT INTO accounts (shop_id, code, name, type) VALUES ($1, $2, $2, $3)', [
      shopId,
      code,
      'asset',
    ]);

  /** Finds or creates the account with this code, for helpers that need accounts to post to. */
  const accountFor = (shopId: string, code: string) =>
    insertId(
      `INSERT INTO accounts (shop_id, code, name, type) VALUES ($1, $2, $2, 'asset')
       ON CONFLICT (shop_id, code) DO UPDATE SET code = EXCLUDED.code`,
      [shopId, code],
    );

  const newParty = (shopId: string, kind = 'customer') =>
    insertId('INSERT INTO parties (shop_id, kind, name) VALUES ($1, $2, $3)', [
      shopId,
      kind,
      'Ali',
    ]);

  async function insertTransaction(
    db: Queryable,
    shopId: string,
    kind = 'credit_given',
    reversesId: string | null = null,
  ): Promise<string> {
    const result = await db.query<{ id: string }>(
      `INSERT INTO transactions (shop_id, kind, occurred_on, reverses_id)
       VALUES ($1, $2, '2026-12-02', $3) RETURNING id`,
      [shopId, kind, reversesId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('insert returned no row');
    return row.id;
  }

  const insertPosting = (
    db: Queryable,
    shopId: string,
    transactionId: string,
    accountId: string,
    partyId: string | null,
    amount: string | number | bigint = 100,
    currency = 'PKR',
  ) =>
    db.query(
      `INSERT INTO postings (shop_id, transaction_id, account_id, party_id, amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [shopId, transactionId, accountId, partyId, amount.toString(), currency],
    );

  /** Posts a balanced two-line transaction (debit and credit of `amount`) and returns its id. */
  async function postTransaction(shopId: string, options: PostOptions = {}): Promise<string> {
    const amount = options.amount ?? 100n;
    const debitAccount = await accountFor(shopId, 'fixture_debit');
    const creditAccount = await accountFor(shopId, 'fixture_credit');
    return inTransaction(async (client) => {
      const id = await insertTransaction(client, shopId, options.kind, options.reversesId ?? null);
      // A reversal must mirror its original, so it flips the signs of the usual pair.
      const sign = options.reversesId === undefined ? 1n : -1n;
      await insertPosting(client, shopId, id, debitAccount, null, sign * amount);
      await insertPosting(client, shopId, id, creditAccount, null, -sign * amount);
      return id;
    });
  }

  return {
    expectViolation,
    insertId,
    inTransaction,
    newShop,
    newAccount,
    accountFor,
    newParty,
    insertTransaction,
    insertPosting,
    postTransaction,
  };
}
