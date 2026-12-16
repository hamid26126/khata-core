import {
  buildTransaction,
  credit,
  debit,
  Money,
  type Transaction,
  type TransactionInput,
} from '@khata/ledger';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures } from './fixtures.js';
import {
  createKysely,
  LedgerRepository,
  MAX_PAGE_SIZE,
  RepositoryError,
} from './ledger-repository.js';
import type { Database } from './schema.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

let db: TestDatabase;
let pool: pg.Pool;
let kysely: Kysely<Database>;
let repo: LedgerRepository;

beforeAll(async () => {
  db = await startTestDatabase();
  pool = db.pool;
  kysely = createKysely(pool);
  repo = new LedgerRepository(kysely);
});

afterAll(async () => {
  // Kysely would also end the pool; the test database owns it, so only the harness closes it.
  await db.stop();
});

const { newShop, newAccount, newParty, accountFor } = createFixtures(() => pool);

const rs = (paisa: bigint): Money => Money.of(paisa);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function newId(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('SELECT uuid_generate_v7() AS id');
  const row = rows[0];
  if (row === undefined) throw new Error('no id');
  return row.id;
}

/** A shop with receivables, sales and one customer. */
async function shopWithLedger() {
  const shop = await newShop();
  return {
    shop,
    receivables: await accountFor(shop, 'receivables'),
    sales: await accountFor(shop, 'sales'),
    customer: await newParty(shop),
  };
}

async function creditGiven(
  ledger: Awaited<ReturnType<typeof shopWithLedger>>,
  paisa: bigint,
  overrides: Partial<TransactionInput> = {},
): Promise<Transaction> {
  return buildTransaction({
    id: await newId(),
    kind: 'credit_given',
    occurredOn: '2026-12-09',
    postings: [
      debit(ledger.receivables, rs(paisa), ledger.customer),
      credit(ledger.sales, rs(paisa)),
    ],
    ...overrides,
  });
}

const rowCount = async (table: string, shop: string): Promise<number> => {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM ${table} WHERE shop_id = $1`,
    [shop],
  );
  return Number(rows[0]?.n);
};

async function expectRepositoryError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(RepositoryError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('post and get', () => {
  it('round-trips a transaction with memo, party and every posting', async () => {
    const ledger = await shopWithLedger();
    const tx = await creditGiven(ledger, 120_000n, { memo: 'Groceries' });
    await repo.post(ledger.shop, tx);

    const stored = await repo.get(ledger.shop, tx.id);
    expect(stored).toEqual(tx);
    expect(stored?.postings.map((p) => p.amount.amountMinor)).toEqual([120_000n, -120_000n]);
    expect(stored?.postings[0]?.partyId).toBe(ledger.customer);
    expect(stored?.postings[1]?.partyId).toBeUndefined();
  });

  it('keeps the calendar date exactly, whatever the session time zone', async () => {
    const ledger = await shopWithLedger();
    const tx = await creditGiven(ledger, 5n, { occurredOn: '2026-01-01' });
    await repo.post(ledger.shop, tx);

    const farEast = new pg.Pool({
      connectionString: db.url,
      max: 1,
      options: '-c timezone=Pacific/Kiritimati',
    });
    try {
      const stored = await new LedgerRepository(createKysely(farEast)).get(ledger.shop, tx.id);
      expect(stored?.occurredOn).toBe('2026-01-01');
    } finally {
      await farEast.end();
    }
  });

  it('stores amounts at the extremes of 64 bits without loss', async () => {
    const ledger = await shopWithLedger();
    const max = 9_223_372_036_854_775_807n;
    const tx = await creditGiven(ledger, 1n, {
      postings: [debit(ledger.receivables, rs(max)), credit(ledger.sales, rs(max))],
    });
    await repo.post(ledger.shop, tx);
    const stored = await repo.get(ledger.shop, tx.id);
    expect(stored?.postings.map((p) => p.amount.amountMinor)).toEqual([max, -max]);
  });

  it('round-trips a reversal with its reference', async () => {
    const ledger = await shopWithLedger();
    const original = await creditGiven(ledger, 700n);
    await repo.post(ledger.shop, original);
    const reversal = await creditGiven(ledger, 700n, {
      kind: 'reversal',
      reversesId: original.id,
      postings: [
        credit(ledger.receivables, rs(700n), ledger.customer),
        debit(ledger.sales, rs(700n)),
      ],
    });
    await repo.post(ledger.shop, reversal);
    expect((await repo.get(ledger.shop, reversal.id))?.reversesId).toBe(original.id);
  });

  it('returns undefined for an unknown id and for another shop', async () => {
    const ledger = await shopWithLedger();
    const other = await newShop();
    const tx = await creditGiven(ledger, 5n);
    await repo.post(ledger.shop, tx);
    expect(await repo.get(ledger.shop, await newId())).toBeUndefined();
    expect(await repo.get(other, tx.id)).toBeUndefined();
  });

  it('rejects an id that is not a UUIDv7 before touching the database', async () => {
    await expect(repo.get(await newShop(), 'nope')).rejects.toMatchObject({ code: 'INVALID_ID' });
  });

  it('refuses to return stored data that breaks the domain rules', async () => {
    const ledger = await shopWithLedger();
    const tx = await creditGiven(ledger, 5n);
    await repo.post(ledger.shop, tx);
    // A superuser switching triggers off can corrupt history; reads must not hide that.
    await pool.query('ALTER TABLE postings DISABLE TRIGGER USER');
    try {
      await pool.query(
        'UPDATE postings SET amount_minor = 6 WHERE transaction_id = $1 AND amount_minor > 0',
        [tx.id],
      );
    } finally {
      await pool.query('ALTER TABLE postings ENABLE TRIGGER USER');
    }
    await expect(repo.get(ledger.shop, tx.id)).rejects.toMatchObject({ code: 'UNBALANCED' });
  });
});

describe('post failures', () => {
  it('stores nothing when a later posting fails', async () => {
    const ledger = await shopWithLedger();
    const unknownAccount = await newId();
    const tx = await creditGiven(ledger, 5n, {
      postings: [debit(ledger.receivables, rs(5n)), credit(unknownAccount, rs(5n))],
    });
    await expectRepositoryError(repo.post(ledger.shop, tx), 'REFERENCE_NOT_FOUND');
    expect(await rowCount('transactions', ledger.shop)).toBe(0);
    expect(await rowCount('postings', ledger.shop)).toBe(0);
  });

  it('reports a taken id and leaves the first transaction alone', async () => {
    const ledger = await shopWithLedger();
    const tx = await creditGiven(ledger, 5n);
    await repo.post(ledger.shop, tx);
    const again = await creditGiven(ledger, 9n, { id: tx.id });
    await expectRepositoryError(repo.post(ledger.shop, again), 'TRANSACTION_EXISTS');
    expect(await repo.get(ledger.shop, tx.id)).toEqual(tx);
  });

  it("refuses another shop's account, party or transaction", async () => {
    const mine = await shopWithLedger();
    const theirs = await shopWithLedger();
    const foreignAccount = await creditGiven(mine, 5n, {
      postings: [debit(theirs.receivables, rs(5n)), credit(mine.sales, rs(5n))],
    });
    await expectRepositoryError(repo.post(mine.shop, foreignAccount), 'REFERENCE_NOT_FOUND');
    const foreignParty = await creditGiven(mine, 5n, {
      postings: [debit(mine.receivables, rs(5n), theirs.customer), credit(mine.sales, rs(5n))],
    });
    await expectRepositoryError(repo.post(mine.shop, foreignParty), 'REFERENCE_NOT_FOUND');

    const theirsTx = await creditGiven(theirs, 5n);
    await repo.post(theirs.shop, theirsTx);
    const reversal = await creditGiven(mine, 5n, {
      kind: 'reversal',
      reversesId: theirsTx.id,
      postings: [credit(mine.receivables, rs(5n)), debit(mine.sales, rs(5n))],
    });
    await expectRepositoryError(repo.post(mine.shop, reversal), 'REFERENCE_NOT_FOUND');
  });

  it('refuses an unknown shop', async () => {
    const ledger = await shopWithLedger();
    await expectRepositoryError(
      repo.post(await newId(), await creditGiven(ledger, 5n)),
      'REFERENCE_NOT_FOUND',
    );
  });

  it('refuses a second reversal of the same transaction', async () => {
    const ledger = await shopWithLedger();
    const original = await creditGiven(ledger, 5n);
    await repo.post(ledger.shop, original);
    const reverse = () =>
      creditGiven(ledger, 5n, {
        kind: 'reversal',
        reversesId: original.id,
        postings: [
          credit(ledger.receivables, rs(5n), ledger.customer),
          debit(ledger.sales, rs(5n)),
        ],
      });
    await repo.post(ledger.shop, await reverse());
    await expectRepositoryError(repo.post(ledger.shop, await reverse()), 'ALREADY_REVERSED');
  });

  it('posts many transactions concurrently', async () => {
    const ledger = await shopWithLedger();
    const all = await Promise.all(
      Array.from({ length: 12 }, (_, i) => creditGiven(ledger, BigInt(i + 1))),
    );
    await Promise.all(all.map((tx) => repo.post(ledger.shop, tx)));
    expect(await rowCount('transactions', ledger.shop)).toBe(12);
    expect(await rowCount('postings', ledger.shop)).toBe(24);
  });
});

describe('listByAccount', () => {
  /** Posts credit-given transactions one after another, so posting ids follow this order. */
  async function postSequence(ledger: Awaited<ReturnType<typeof shopWithLedger>>, count: number) {
    const posted: Transaction[] = [];
    for (let i = 1; i <= count; i++) {
      const tx = await creditGiven(ledger, BigInt(i * 100), { memo: `entry ${i.toString()}` });
      await repo.post(ledger.shop, tx);
      posted.push(tx);
      await sleep(2);
    }
    return posted;
  }

  it('returns an empty page for an account without postings', async () => {
    const ledger = await shopWithLedger();
    const empty = await newAccount(ledger.shop, 'unused');
    expect(await repo.listByAccount(ledger.shop, empty)).toEqual({ entries: [] });
  });

  it('lists newest first with the facts of each transaction', async () => {
    const ledger = await shopWithLedger();
    const posted = await postSequence(ledger, 3);
    const { entries, nextCursor } = await repo.listByAccount(ledger.shop, ledger.receivables);
    expect(nextCursor).toBeUndefined();
    expect(entries.map((e) => e.memo)).toEqual(['entry 3', 'entry 2', 'entry 1']);
    expect(entries[0]).toMatchObject({
      transactionId: posted[2]?.id,
      kind: 'credit_given',
      occurredOn: '2026-12-09',
      partyId: ledger.customer,
    });
    expect(entries[0]?.amount.equals(rs(300n))).toBe(true);
    const credits = await repo.listByAccount(ledger.shop, ledger.sales);
    expect(credits.entries[0]?.amount.equals(rs(-300n))).toBe(true);
    expect(credits.entries[0]?.partyId).toBeUndefined();
  });

  it('pages through every posting exactly once', async () => {
    const ledger = await shopWithLedger();
    await postSequence(ledger, 7);
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await repo.listByAccount(ledger.shop, ledger.receivables, {
        limit: 3,
        ...(cursor === undefined ? {} : { cursor }),
      });
      sizes.push(page.entries.length);
      seen.push(...page.entries.map((e) => e.memo ?? ''));
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    expect(sizes).toEqual([3, 3, 1]);
    expect(seen).toEqual([
      'entry 7',
      'entry 6',
      'entry 5',
      'entry 4',
      'entry 3',
      'entry 2',
      'entry 1',
    ]);
  });

  it('gives no next cursor when the last page is exactly full', async () => {
    const ledger = await shopWithLedger();
    await postSequence(ledger, 4);
    const page = await repo.listByAccount(ledger.shop, ledger.receivables, { limit: 4 });
    expect(page.entries).toHaveLength(4);
    expect(page.nextCursor).toBeUndefined();
  });

  it('is not disturbed by postings added after the first page was read', async () => {
    const ledger = await shopWithLedger();
    await postSequence(ledger, 4);
    const first = await repo.listByAccount(ledger.shop, ledger.receivables, { limit: 2 });
    await postSequence(ledger, 2);
    const second = await repo.listByAccount(ledger.shop, ledger.receivables, {
      limit: 2,
      ...(first.nextCursor === undefined ? {} : { cursor: first.nextCursor }),
    });
    expect(second.entries.map((e) => e.memo)).toEqual(['entry 2', 'entry 1']);
  });

  it("filters by party and never shows another shop's postings", async () => {
    const ledger = await shopWithLedger();
    const other = await newParty(ledger.shop);
    await postSequence(ledger, 2);
    const tx = await creditGiven(ledger, 50n, {
      memo: 'other customer',
      postings: [debit(ledger.receivables, rs(50n), other), credit(ledger.sales, rs(50n))],
    });
    await repo.post(ledger.shop, tx);

    const mine = await repo.listByAccount(ledger.shop, ledger.receivables, {
      partyId: ledger.customer,
    });
    expect(mine.entries).toHaveLength(2);
    const theirs = await repo.listByAccount(ledger.shop, ledger.receivables, { partyId: other });
    expect(theirs.entries.map((e) => e.memo)).toEqual(['other customer']);

    const stranger = await newShop();
    expect((await repo.listByAccount(stranger, ledger.receivables)).entries).toEqual([]);
  });

  it('rejects a bad limit or cursor', async () => {
    const ledger = await shopWithLedger();
    const list = (options: { limit?: number; cursor?: string }) =>
      repo.listByAccount(ledger.shop, ledger.receivables, options);
    for (const limit of [0, -1, 1.5, MAX_PAGE_SIZE + 1, Number.NaN]) {
      await expectRepositoryError(list({ limit }), 'INVALID_LIMIT');
    }
    await expectRepositoryError(list({ cursor: "1'; DROP TABLE postings; --" }), 'INVALID_CURSOR');
    await expect(list({ limit: MAX_PAGE_SIZE })).resolves.toEqual({ entries: [] });
  });
});
