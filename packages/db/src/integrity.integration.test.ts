import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, SQLSTATE } from './fixtures.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

const { CHECK_VIOLATION, RESTRICT_VIOLATION } = SQLSTATE;

let db: TestDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  db = await startTestDatabase();
  pool = db.pool;
});

afterAll(async () => {
  await db.stop();
});

const {
  expectViolation,
  inTransaction,
  newShop,
  accountFor,
  insertTransaction,
  insertPosting,
  postTransaction,
} = createFixtures(() => pool);

/** A shop with two accounts to post between. */
async function shopWithAccounts() {
  const shop = await newShop();
  return { shop, a: await accountFor(shop, 'a'), b: await accountFor(shop, 'b') };
}

const count = async (sql: string, params: unknown[] = []): Promise<number> => {
  const { rows } = await pool.query<{ n: string }>(sql, params);
  return Number(rows[0]?.n);
};

describe('balance enforcement (deferred constraint trigger)', () => {
  it('commits a transaction whose postings sum to zero', async () => {
    const { shop } = await shopWithAccounts();
    const id = await postTransaction(shop, { amount: 120_000n });
    expect(await count('SELECT count(*) AS n FROM postings WHERE transaction_id = $1', [id])).toBe(
      2,
    );
  });

  it('rejects postings that do not sum to zero, at COMMIT, and keeps nothing', async () => {
    const { shop, a, b } = await shopWithAccounts();
    let id = '';
    await expectViolation(
      inTransaction(async (client) => {
        id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, a, null, 100);
        await insertPosting(client, shop, id, b, null, -99);
      }),
      CHECK_VIOLATION,
    );
    expect(await count('SELECT count(*) AS n FROM transactions WHERE id = $1', [id])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM postings WHERE transaction_id = $1', [id])).toBe(
      0,
    );
  });

  it('names the transaction and the amount in the error', async () => {
    const { shop, a, b } = await shopWithAccounts();
    const attempt = inTransaction(async (client) => {
      const id = await insertTransaction(client, shop);
      await insertPosting(client, shop, id, a, null, 100);
      await insertPosting(client, shop, id, b, null, -40);
    });
    await expect(attempt).rejects.toThrow(/does not balance: postings sum to 60/);
  });

  it('rejects a transaction with no postings or only one', async () => {
    const { shop, a } = await shopWithAccounts();
    await expectViolation(
      inTransaction((client) => insertTransaction(client, shop)),
      CHECK_VIOLATION,
    );
    await expectViolation(
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, a, null, 100);
      }),
      CHECK_VIOLATION,
    );
  });

  it('rejects mixed currencies even when each currency nets to zero', async () => {
    const { shop, a, b } = await shopWithAccounts();
    await expectViolation(
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, a, null, 100, 'PKR');
        await insertPosting(client, shop, id, b, null, -100, 'PKR');
        await insertPosting(client, shop, id, a, null, 7, 'USD');
        await insertPosting(client, shop, id, b, null, -7, 'USD');
      }),
      CHECK_VIOLATION,
    );
  });

  it('allows unbalanced states inside the transaction as long as it balances by COMMIT', async () => {
    const { shop, a, b } = await shopWithAccounts();
    const id = await inTransaction(async (client) => {
      const tx = await insertTransaction(client, shop);
      await insertPosting(client, shop, tx, a, null, 100);
      await insertPosting(client, shop, tx, a, null, 50);
      await insertPosting(client, shop, tx, b, null, -150);
      return tx;
    });
    expect(await count('SELECT count(*) AS n FROM postings WHERE transaction_id = $1', [id])).toBe(
      3,
    );
  });

  it('sums beyond the bigint range without overflowing', async () => {
    const { shop, a, b } = await shopWithAccounts();
    const max = 9223372036854775807n;
    await inTransaction(async (client) => {
      const id = await insertTransaction(client, shop);
      await insertPosting(client, shop, id, a, null, max);
      await insertPosting(client, shop, id, a, null, max);
      await insertPosting(client, shop, id, b, null, -max);
      await insertPosting(client, shop, id, b, null, -max);
    });
  });

  it('checks every transaction in a database transaction, not just the first', async () => {
    const { shop, a, b } = await shopWithAccounts();
    await expectViolation(
      inTransaction(async (client) => {
        const good = await insertTransaction(client, shop);
        await insertPosting(client, shop, good, a, null, 5);
        await insertPosting(client, shop, good, b, null, -5);
        const bad = await insertTransaction(client, shop);
        await insertPosting(client, shop, bad, a, null, 5);
        await insertPosting(client, shop, bad, b, null, -4);
      }),
      CHECK_VIOLATION,
    );
    expect(await count('SELECT count(*) AS n FROM transactions WHERE shop_id = $1', [shop])).toBe(
      0,
    );
  });

  it('is not defeated by a savepoint that rolls back a posting', async () => {
    const { shop, a, b } = await shopWithAccounts();
    await expectViolation(
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, a, null, 100);
        await client.query('SAVEPOINT s');
        await insertPosting(client, shop, id, b, null, -100);
        await client.query('ROLLBACK TO SAVEPOINT s');
      }),
      CHECK_VIOLATION,
    );
  });
});

describe('immutability triggers', () => {
  it('reject UPDATE of a transaction or a posting, even a no-op one', async () => {
    const { shop } = await shopWithAccounts();
    const id = await postTransaction(shop);
    for (const sql of [
      `UPDATE transactions SET memo = 'edited' WHERE id = $1`,
      `UPDATE transactions SET memo = memo WHERE id = $1`,
      `UPDATE transactions SET occurred_on = '2020-01-01' WHERE id = $1`,
      `UPDATE postings SET amount_minor = amount_minor WHERE transaction_id = $1`,
      `UPDATE postings SET amount_minor = 1 WHERE transaction_id = $1`,
      `UPDATE postings SET account_id = account_id WHERE transaction_id = $1`,
    ]) {
      await expectViolation(pool.query(sql, [id]), RESTRICT_VIOLATION);
    }
  });

  it('reject DELETE of a transaction or a posting', async () => {
    const { shop } = await shopWithAccounts();
    const id = await postTransaction(shop);
    await expectViolation(
      pool.query('DELETE FROM postings WHERE transaction_id = $1', [id]),
      RESTRICT_VIOLATION,
    );
    await expectViolation(
      pool.query('DELETE FROM transactions WHERE id = $1', [id]),
      RESTRICT_VIOLATION,
    );
  });

  it('reject TRUNCATE, including through a cascade from shops', async () => {
    const { shop } = await shopWithAccounts();
    await postTransaction(shop);
    await expectViolation(pool.query('TRUNCATE postings'), RESTRICT_VIOLATION);
    await expectViolation(pool.query('TRUNCATE transactions CASCADE'), RESTRICT_VIOLATION);
    await expectViolation(pool.query('TRUNCATE shops CASCADE'), RESTRICT_VIOLATION);
  });

  it('reject changes inside the transaction that created the rows', async () => {
    const { shop, a, b } = await shopWithAccounts();
    await expectViolation(
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, a, null, 100);
        await insertPosting(client, shop, id, b, null, -100);
        await client.query('UPDATE postings SET amount_minor = 1 WHERE transaction_id = $1', [id]);
      }),
      RESTRICT_VIOLATION,
    );
  });

  it('leave the data exactly as it was after every rejected attempt', async () => {
    const { shop } = await shopWithAccounts();
    const id = await postTransaction(shop, { amount: 250n });
    await pool.query(`UPDATE postings SET amount_minor = 1`).catch(() => undefined);
    await pool.query('DELETE FROM transactions').catch(() => undefined);
    const { rows } = await pool.query<{ amount_minor: string }>(
      'SELECT amount_minor::text FROM postings WHERE transaction_id = $1 ORDER BY amount_minor',
      [id],
    );
    expect(rows.map((row) => row.amount_minor)).toEqual(['-250', '250']);
  });

  it('do not affect the editable tables', async () => {
    const shop = await newShop();
    await pool.query(`UPDATE shops SET name = 'Renamed' WHERE id = $1`, [shop]);
    await pool.query(`INSERT INTO parties (shop_id, kind, name) VALUES ($1, 'customer', 'Ali')`, [
      shop,
    ]);
    await pool.query(
      `UPDATE parties SET name = 'Ali Khan', updated_at = now() WHERE shop_id = $1`,
      [shop],
    );
    expect(await count('SELECT count(*) AS n FROM parties WHERE shop_id = $1', [shop])).toBe(1);
  });
});

describe('posted transactions are closed to new postings', () => {
  it('rejects a later balanced pair added to a committed transaction', async () => {
    const { shop, a, b } = await shopWithAccounts();
    const id = await postTransaction(shop, { amount: 100n });
    await expectViolation(
      inTransaction(async (client) => {
        await insertPosting(client, shop, id, a, null, 500);
        await insertPosting(client, shop, id, b, null, -500);
      }),
      RESTRICT_VIOLATION,
    );
    expect(await count('SELECT count(*) AS n FROM postings WHERE transaction_id = $1', [id])).toBe(
      2,
    );
  });

  it('rejects the same insert in autocommit mode', async () => {
    const { shop, a } = await shopWithAccounts();
    const id = await postTransaction(shop);
    await expectViolation(insertPosting(pool, shop, id, a, null, 5), RESTRICT_VIOLATION);
  });

  it('cannot be fooled by choosing created_at', async () => {
    const { shop, a, b } = await shopWithAccounts();
    const id = await postTransaction(shop);
    await expectViolation(
      pool.query('UPDATE transactions SET created_at = now()'),
      RESTRICT_VIOLATION,
    );

    const stamped = await inTransaction(async (client) => {
      const { rows } = await client.query<{ id: string; ok: boolean }>(
        `INSERT INTO transactions (shop_id, kind, occurred_on, created_at)
         VALUES ($1, 'expense', '2026-12-02', '2000-01-01')
         RETURNING id, created_at = now() AS ok`,
        [shop],
      );
      const row = rows[0];
      if (row === undefined) throw new Error('no row');
      await insertPosting(client, shop, row.id, a, null, 5);
      await insertPosting(client, shop, row.id, b, null, -5);
      return row;
    });
    expect(stamped.ok).toBe(true);
    expect(id).not.toBe(stamped.id);
  });

  it('allows later transactions to post to the same accounts', async () => {
    const { shop } = await shopWithAccounts();
    await postTransaction(shop, { amount: 10n });
    await postTransaction(shop, { amount: 20n });
    expect(await count('SELECT count(*) AS n FROM transactions WHERE shop_id = $1', [shop])).toBe(
      2,
    );
  });
});
