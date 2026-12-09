import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, SQLSTATE } from './fixtures.js';
import { migrate } from './migrate.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

const { CHECK_VIOLATION, UNIQUE_VIOLATION, FOREIGN_KEY_VIOLATION, NOT_NULL_VIOLATION } = SQLSTATE;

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
  insertId,
  inTransaction,
  newShop,
  newAccount,
  newParty,
  insertTransaction,
  insertPosting,
  postTransaction,
} = createFixtures(() => pool);

describe('migrations', () => {
  it('create every table of schema v1', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name <> 'pgmigrations'
       ORDER BY table_name`,
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      'accounts',
      'parties',
      'postings',
      'shops',
      'transactions',
      'users',
    ]);
  });

  it('are idempotent when run again', async () => {
    await expect(migrate(db.url)).resolves.toBeUndefined();
  });

  it('can be reverted completely and applied again', async () => {
    const scratch = await startTestDatabase();
    try {
      await migrate(scratch.url, 'down');
      const empty = await scratch.pool.query(
        `SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name <> 'pgmigrations'`,
      );
      expect(empty.rowCount).toBe(0);
      const leftovers = await scratch.pool.query(
        `SELECT proname FROM pg_proc WHERE proname LIKE 'ledger\\_%'`,
      );
      expect(leftovers.rowCount).toBe(0);

      await migrate(scratch.url, 'up');
      const restored = await scratch.pool.query(`SELECT to_regclass('public.postings') AS t`);
      expect(restored.rows[0]).toMatchObject({ t: 'postings' });
    } finally {
      await scratch.stop();
    }
  });
});

describe('uuid_generate_v7()', () => {
  it('returns version 7 ids with the RFC 9562 variant', async () => {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT uuid_generate_v7()::text AS id FROM generate_series(1, 50)',
    );
    for (const { id } of rows) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('embeds the current time in milliseconds', async () => {
    const before = Date.now();
    const { rows } = await pool.query<{ id: string }>('SELECT uuid_generate_v7()::text AS id');
    const after = Date.now();
    const id = rows[0]?.id ?? '';
    const millis = parseInt(id.replaceAll('-', '').slice(0, 12), 16);
    expect(millis).toBeGreaterThanOrEqual(before - 1000);
    expect(millis).toBeLessThanOrEqual(after + 1000);
  });

  it('sorts later ids after earlier ones', async () => {
    const first = await newShop('first');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await newShop('second');
    expect(second > first).toBe(true);
  });

  it('is the default for primary keys but accepts client-generated ids', async () => {
    const clientId = '018f6b2e-7c3a-7a11-8b2d-3c4d5e6f7a8b';
    const id = await insertId('INSERT INTO shops (id, name) VALUES ($1, $2)', [
      clientId,
      'Offline',
    ]);
    expect(id).toBe(clientId);
  });
});

describe('shops and users', () => {
  it('default to PKR and reject malformed currencies and blank names', async () => {
    const { rows } = await pool.query<{ currency: string }>(
      `INSERT INTO shops (name) VALUES ('Default currency') RETURNING currency`,
    );
    expect(rows[0]?.currency).toBe('PKR');
    await expectViolation(
      pool.query(`INSERT INTO shops (name, currency) VALUES ('x', 'pkr')`),
      CHECK_VIOLATION,
    );
    await expectViolation(pool.query(`INSERT INTO shops (name) VALUES ('   ')`), CHECK_VIOLATION);
  });

  it('require a unique lower-case email across all shops and a known role', async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const insertUser = (shopId: string, email: string, role = 'owner') =>
      pool.query(
        'INSERT INTO users (shop_id, email, password_hash, role) VALUES ($1, $2, $3, $4)',
        [shopId, email, 'hash', role],
      );

    await insertUser(shopA, 'owner@example.com');
    await expectViolation(insertUser(shopB, 'owner@example.com'), UNIQUE_VIOLATION);
    await expectViolation(insertUser(shopB, 'Mixed@Example.com'), CHECK_VIOLATION);
    await expectViolation(insertUser(shopB, 'cashier@example.com', 'admin'), CHECK_VIOLATION);
  });

  it('cannot reference a shop that does not exist', async () => {
    await expectViolation(
      pool.query(
        `INSERT INTO users (shop_id, email, password_hash, role)
         VALUES (uuid_generate_v7(), 'ghost@example.com', 'hash', 'owner')`,
      ),
      FOREIGN_KEY_VIOLATION,
    );
  });
});

describe('accounts and parties', () => {
  it('keep account codes unique per shop only', async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    await newAccount(shopA, 'cash');
    await newAccount(shopB, 'cash');
    await expectViolation(newAccount(shopA, 'cash'), UNIQUE_VIOLATION);
  });

  it('restrict account type and code format', async () => {
    const shop = await newShop();
    await expectViolation(
      pool.query(
        `INSERT INTO accounts (shop_id, code, name, type) VALUES ($1, 'x', 'X', 'equity')`,
        [shop],
      ),
      CHECK_VIOLATION,
    );
    await expectViolation(
      pool.query(
        `INSERT INTO accounts (shop_id, code, name, type) VALUES ($1, 'Bad Code', 'X', 'asset')`,
        [shop],
      ),
      CHECK_VIOLATION,
    );
  });

  it('restrict party kind and blank names', async () => {
    const shop = await newShop();
    await expectViolation(newParty(shop, 'employee'), CHECK_VIOLATION);
    await expectViolation(
      pool.query(`INSERT INTO parties (shop_id, kind, name) VALUES ($1, 'customer', '  ')`, [shop]),
      CHECK_VIOLATION,
    );
  });

  it('default a new party to active', async () => {
    const shop = await newShop();
    const { rows } = await pool.query<{ archived: boolean }>(
      `SELECT archived FROM parties WHERE id = $1`,
      [await newParty(shop)],
    );
    expect(rows[0]?.archived).toBe(false);
  });
});

describe('transactions', () => {
  it('only allow a known kind', async () => {
    const shop = await newShop();
    await expectViolation(postTransaction(shop, { kind: 'gift' }), CHECK_VIOLATION);
  });

  it('require reverses_id exactly for reversals', async () => {
    const shop = await newShop();
    const original = await postTransaction(shop);
    await expectViolation(
      pool.query(
        `INSERT INTO transactions (shop_id, kind, occurred_on) VALUES ($1, 'reversal', '2026-12-03')`,
        [shop],
      ),
      CHECK_VIOLATION,
    );
    await expectViolation(
      pool.query(
        `INSERT INTO transactions (shop_id, kind, occurred_on, reverses_id)
         VALUES ($1, 'credit_given', '2026-12-03', $2)`,
        [shop, original],
      ),
      CHECK_VIOLATION,
    );
    await expect(
      postTransaction(shop, { kind: 'reversal', reversesId: original }),
    ).resolves.toEqual(expect.any(String));
  });

  it('cannot reverse a transaction twice', async () => {
    const shop = await newShop();
    const original = await postTransaction(shop);
    await postTransaction(shop, { kind: 'reversal', reversesId: original });
    await expectViolation(
      postTransaction(shop, { kind: 'reversal', reversesId: original }),
      UNIQUE_VIOLATION,
    );
  });

  it('cannot reverse itself', async () => {
    const shop = await newShop();
    const id = '018f6b2e-7c3a-7a11-8b2d-000000000001';
    await expectViolation(
      pool.query(
        `INSERT INTO transactions (id, shop_id, kind, occurred_on, reverses_id)
         VALUES ($1, $2, 'reversal', '2026-12-03', $1)`,
        [id, shop],
      ),
      CHECK_VIOLATION,
    );
  });

  it('cannot reverse a transaction that belongs to another shop', async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const original = await postTransaction(shopA);
    await expectViolation(
      postTransaction(shopB, { kind: 'reversal', reversesId: original }),
      FOREIGN_KEY_VIOLATION,
    );
  });

  it('require an occurrence date', async () => {
    const shop = await newShop();
    await expectViolation(
      pool.query(`INSERT INTO transactions (shop_id, kind) VALUES ($1, 'expense')`, [shop]),
      NOT_NULL_VIOLATION,
    );
  });
});

// Each posting is inserted inside the database transaction that creates its transaction, because
// the S7 guard rejects postings added later. Statements that fail roll the whole attempt back.
describe('postings', () => {
  it('accept debits, credits and party-less lines', async () => {
    const shop = await newShop();
    const receivables = await newAccount(shop, 'receivables');
    const sales = await newAccount(shop, 'sales');
    const party = await newParty(shop);
    const tx = await inTransaction(async (client) => {
      const id = await insertTransaction(client, shop);
      await insertPosting(client, shop, id, receivables, party, 120000);
      await insertPosting(client, shop, id, sales, null, -120000);
      return id;
    });

    const { rows } = await pool.query<{ total: string }>(
      'SELECT sum(amount_minor)::text AS total FROM postings WHERE transaction_id = $1',
      [tx],
    );
    expect(rows[0]?.total).toBe('0');
  });

  it('store amounts at the extremes of bigint without loss', async () => {
    const shop = await newShop();
    const account = await newAccount(shop);
    const tx = await inTransaction(async (client) => {
      const id = await insertTransaction(client, shop);
      await insertPosting(client, shop, id, account, null, 9223372036854775807n);
      await insertPosting(client, shop, id, account, null, -9223372036854775807n);
      return id;
    });
    const { rows } = await pool.query<{ amount_minor: string }>(
      'SELECT amount_minor::text FROM postings WHERE transaction_id = $1 ORDER BY amount_minor DESC',
      [tx],
    );
    expect(rows.map((row) => row.amount_minor)).toEqual([
      '9223372036854775807',
      '-9223372036854775807',
    ]);
  });

  it('reject zero amounts and malformed currencies', async () => {
    const shop = await newShop();
    const account = await newAccount(shop);
    const attempt = (amount: number, currency: string) =>
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(client, shop, id, account, null, amount, currency);
      });
    await expectViolation(attempt(0, 'PKR'), CHECK_VIOLATION);
    await expectViolation(attempt(100, 'rupee'), CHECK_VIOLATION);
  });

  it('reject an unknown transaction, account or party', async () => {
    const shop = await newShop();
    const account = await newAccount(shop);
    const unknown = '018f6b2e-7c3a-7a11-8b2d-0000000000ff';
    const attempt = (target: { transaction?: string; account?: string; party?: string }) =>
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shop);
        await insertPosting(
          client,
          shop,
          target.transaction ?? id,
          target.account ?? account,
          target.party ?? null,
        );
      });
    await expectViolation(attempt({ transaction: unknown }), FOREIGN_KEY_VIOLATION);
    await expectViolation(attempt({ account: unknown }), FOREIGN_KEY_VIOLATION);
    await expectViolation(attempt({ party: unknown }), FOREIGN_KEY_VIOLATION);
  });

  it('cannot mix rows of different shops', async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const accountA = await newAccount(shopA);
    const partyA = await newParty(shopA);
    const accountB = await newAccount(shopB);
    const txA = await postTransaction(shopA);

    // Posting in shop B that points at shop A's transaction, account or party.
    await expectViolation(
      inTransaction((client) => insertPosting(client, shopB, txA, accountB, null)),
      FOREIGN_KEY_VIOLATION,
    );
    const inShopB = (account: string, party: string | null) =>
      inTransaction(async (client) => {
        const id = await insertTransaction(client, shopB);
        await insertPosting(client, shopB, id, account, party);
      });
    await expectViolation(inShopB(accountA, null), FOREIGN_KEY_VIOLATION);
    await expectViolation(inShopB(accountB, partyA), FOREIGN_KEY_VIOLATION);

    // The legitimate same-shop posting still works.
    await inTransaction(async (client) => {
      const id = await insertTransaction(client, shopA);
      await insertPosting(client, shopA, id, accountA, partyA, 100);
      await insertPosting(client, shopA, id, accountA, null, -100);
    });
  });

  it('cannot outlive their account', async () => {
    const shop = await newShop();
    const account = await newAccount(shop);
    await inTransaction(async (client) => {
      const id = await insertTransaction(client, shop);
      await insertPosting(client, shop, id, account, null, 100);
      await insertPosting(client, shop, id, account, null, -100);
    });
    await expectViolation(
      pool.query('DELETE FROM accounts WHERE id = $1', [account]),
      FOREIGN_KEY_VIOLATION,
    );
  });
});
