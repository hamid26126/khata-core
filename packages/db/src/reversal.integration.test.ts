import {
  buildTransaction,
  credit,
  debit,
  Money,
  reverseTransaction,
  type Transaction,
} from '@khata/ledger';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, SQLSTATE } from './fixtures.js';
import { createKysely, LedgerRepository, RepositoryError } from './ledger-repository.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

let db: TestDatabase;
let pool: pg.Pool;
let repo: LedgerRepository;

beforeAll(async () => {
  db = await startTestDatabase();
  pool = db.pool;
  repo = new LedgerRepository(createKysely(pool));
});

afterAll(async () => {
  await db.stop();
});

const {
  newShop,
  newParty,
  accountFor,
  inTransaction,
  insertTransaction,
  insertPosting,
  expectViolation,
} = createFixtures(() => pool);

const rs = (paisa: bigint): Money => Money.of(paisa);
const today = '2026-12-16';

async function newId(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('SELECT uuid_generate_v7() AS id');
  const row = rows[0];
  if (row === undefined) throw new Error('no id');
  return row.id;
}

async function shopWithLedger() {
  const shop = await newShop();
  return {
    shop,
    receivables: await accountFor(shop, 'receivables'),
    sales: await accountFor(shop, 'sales'),
    customer: await newParty(shop),
  };
}
type Ledger = Awaited<ReturnType<typeof shopWithLedger>>;

async function postSale(ledger: Ledger, paisa = 120_000n): Promise<Transaction> {
  const tx = buildTransaction({
    id: await newId(),
    kind: 'credit_given',
    occurredOn: '2026-12-01',
    postings: [
      debit(ledger.receivables, rs(paisa), ledger.customer),
      credit(ledger.sales, rs(paisa)),
    ],
  });
  await repo.post(ledger.shop, tx);
  return tx;
}

const balance = async (account: string): Promise<bigint> => {
  const { rows } = await pool.query<{ total: string }>(
    'SELECT coalesce(sum(amount_minor), 0)::text AS total FROM postings WHERE account_id = $1',
    [account],
  );
  return BigInt(rows[0]?.total ?? '0');
};

async function expectRepositoryError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(RepositoryError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('LedgerRepository.reverse', () => {
  it('returns every account balance to what it was and keeps the original intact', async () => {
    const ledger = await shopWithLedger();
    const before = await balance(ledger.receivables);
    const original = await postSale(ledger, 75_000n);
    expect(await balance(ledger.receivables)).toBe(before + 75_000n);

    const reversal = await repo.reverse(ledger.shop, original.id, {
      id: await newId(),
      occurredOn: today,
      memo: 'Entered by mistake',
    });

    expect(await balance(ledger.receivables)).toBe(before);
    expect(await balance(ledger.sales)).toBe(0n);
    expect(await repo.get(ledger.shop, original.id)).toEqual(original);
    expect(await repo.get(ledger.shop, reversal.id)).toEqual(reversal);
    expect(reversal.reversesId).toBe(original.id);
  });

  it('finds the reversal from the original, and none while it has not been reversed', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger);
    expect(await repo.findReversal(ledger.shop, original.id)).toBeUndefined();
    const reversal = await repo.reverse(ledger.shop, original.id, {
      id: await newId(),
      occurredOn: today,
    });
    expect(await repo.findReversal(ledger.shop, original.id)).toEqual(reversal);
    expect(await repo.findReversal(await newShop(), original.id)).toBeUndefined();
  });

  it('refuses a second reversal, in sequence and when two race', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger);
    await repo.reverse(ledger.shop, original.id, { id: await newId(), occurredOn: today });
    await expectRepositoryError(
      repo.reverse(ledger.shop, original.id, { id: await newId(), occurredOn: today }),
      'ALREADY_REVERSED',
    );

    const raced = await postSale(ledger);
    const results = await Promise.allSettled([
      repo.reverse(ledger.shop, raced.id, { id: await newId(), occurredOn: today }),
      repo.reverse(ledger.shop, raced.id, { id: await newId(), occurredOn: today }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((r) => r.status === 'rejected');
    expect(failure?.reason).toMatchObject({ code: 'ALREADY_REVERSED' });
    expect(await repo.findReversal(ledger.shop, raced.id)).toBeDefined();
  });

  it('refuses to reverse a reversal', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger);
    const reversal = await repo.reverse(ledger.shop, original.id, {
      id: await newId(),
      occurredOn: today,
    });
    await expect(
      repo.reverse(ledger.shop, reversal.id, { id: await newId(), occurredOn: today }),
    ).rejects.toMatchObject({ code: 'INVALID_REVERSAL' });
  });

  it('does not find unknown transactions or those of another shop', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger);
    const input = async () => ({ id: await newId(), occurredOn: today });
    await expectRepositoryError(
      repo.reverse(ledger.shop, await newId(), await input()),
      'TRANSACTION_NOT_FOUND',
    );
    await expectRepositoryError(
      repo.reverse(await newShop(), original.id, await input()),
      'TRANSACTION_NOT_FOUND',
    );
  });
});

describe('LedgerRepository.correct', () => {
  it('reverses the mistake and posts the replacement together', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 100_000n);
    const replacement = buildTransaction({
      id: await newId(),
      kind: 'credit_given',
      occurredOn: '2026-12-01',
      memo: 'Corrected amount',
      postings: [
        debit(ledger.receivables, rs(10_000n), ledger.customer),
        credit(ledger.sales, rs(10_000n)),
      ],
    });
    const { reversal } = await repo.correct(
      ledger.shop,
      original.id,
      { id: await newId(), occurredOn: today },
      replacement,
    );

    expect(await balance(ledger.receivables)).toBe(10_000n);
    expect(await repo.get(ledger.shop, replacement.id)).toEqual(replacement);
    expect(await repo.findReversal(ledger.shop, original.id)).toEqual(reversal);
  });

  it('stores nothing when the replacement is rejected', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 100_000n);
    const unknownAccount = await newId();
    const replacement = buildTransaction({
      id: await newId(),
      kind: 'credit_given',
      occurredOn: '2026-12-01',
      postings: [debit(ledger.receivables, rs(5n)), credit(unknownAccount, rs(5n))],
    });
    await expectRepositoryError(
      repo.correct(ledger.shop, original.id, { id: await newId(), occurredOn: today }, replacement),
      'REFERENCE_NOT_FOUND',
    );
    expect(await repo.findReversal(ledger.shop, original.id)).toBeUndefined();
    expect(await balance(ledger.receivables)).toBe(100_000n);
  });

  it('refuses a reversal as the replacement, and a transaction already reversed', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger);
    const other = await postSale(ledger);
    const asReversal = reverseTransaction(other, { id: await newId(), occurredOn: today });
    await expectRepositoryError(
      repo.correct(ledger.shop, original.id, { id: await newId(), occurredOn: today }, asReversal),
      'INVALID_CORRECTION',
    );

    await repo.reverse(ledger.shop, original.id, { id: await newId(), occurredOn: today });
    await expectRepositoryError(
      repo.correct(
        ledger.shop,
        original.id,
        { id: await newId(), occurredOn: today },
        await postSale(ledger),
      ),
      'ALREADY_REVERSED',
    );
  });
});

describe('the database refuses reversals that do not mirror the original', () => {
  const { CHECK_VIOLATION } = SQLSTATE;

  /** Inserts a reversal of `original` with hand-written postings, bypassing the repository. */
  async function rawReversal(
    ledger: Ledger,
    original: Transaction,
    postings: { account: string; party: string | null; amount: bigint; currency?: string }[],
  ): Promise<void> {
    await inTransaction(async (client) => {
      const id = await insertTransaction(client, ledger.shop, 'reversal', original.id);
      for (const p of postings) {
        await insertPosting(client, ledger.shop, id, p.account, p.party, p.amount, p.currency);
      }
    });
  }

  it('accepts the exact mirror', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 500n);
    await rawReversal(ledger, original, [
      { account: ledger.receivables, party: ledger.customer, amount: -500n },
      { account: ledger.sales, party: null, amount: 500n },
    ]);
  });

  it('rejects a reversal with a different amount, account, party, sign or currency', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 500n);
    const other = await newParty(ledger.shop);
    const cash = await accountFor(ledger.shop, 'cash');
    const attempts = [
      // Balanced but for less than the original.
      [
        { account: ledger.receivables, party: ledger.customer, amount: -400n },
        { account: ledger.sales, party: null, amount: 400n },
      ],
      // Right amounts on the wrong account.
      [
        { account: ledger.receivables, party: ledger.customer, amount: -500n },
        { account: cash, party: null, amount: 500n },
      ],
      // Right amounts for the wrong customer.
      [
        { account: ledger.receivables, party: other, amount: -500n },
        { account: ledger.sales, party: null, amount: 500n },
      ],
      // Same signs as the original: it repeats the sale instead of cancelling it.
      [
        { account: ledger.receivables, party: ledger.customer, amount: 500n },
        { account: ledger.sales, party: null, amount: -500n },
      ],
      // Right numbers in another currency.
      [
        { account: ledger.receivables, party: ledger.customer, amount: -500n, currency: 'USD' },
        { account: ledger.sales, party: null, amount: 500n, currency: 'USD' },
      ],
    ];
    for (const postings of attempts) {
      await expect(rawReversal(ledger, original, postings)).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'reversal_mirrors_original',
      });
    }
  });

  it('rejects a reversal with a posting missing or added', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 500n);
    await expect(
      rawReversal(ledger, original, [
        { account: ledger.receivables, party: ledger.customer, amount: -500n },
        { account: ledger.sales, party: null, amount: 250n },
        { account: ledger.sales, party: null, amount: 250n },
      ]),
    ).rejects.toMatchObject({ constraint: 'reversal_mirrors_original' });
    await expect(
      rawReversal(ledger, original, [
        { account: ledger.receivables, party: ledger.customer, amount: -500n },
        { account: ledger.sales, party: null, amount: 500n },
        { account: ledger.sales, party: null, amount: 1n },
        { account: ledger.sales, party: null, amount: -1n },
      ]),
    ).rejects.toMatchObject({ constraint: 'reversal_mirrors_original' });
  });

  it('compares repeated postings as a multiset', async () => {
    const ledger = await shopWithLedger();
    const original = buildTransaction({
      id: await newId(),
      kind: 'expense',
      occurredOn: '2026-12-01',
      postings: [
        debit(ledger.receivables, rs(10n)),
        debit(ledger.receivables, rs(10n)),
        credit(ledger.sales, rs(10n)),
        credit(ledger.sales, rs(10n)),
      ],
    });
    await repo.post(ledger.shop, original);
    // Same accounts and amounts as the mirror, balanced, but each posting only once instead of twice.
    await expect(
      rawReversal(ledger, original, [
        { account: ledger.receivables, party: null, amount: -10n },
        { account: ledger.sales, party: null, amount: 10n },
      ]),
    ).rejects.toMatchObject({ constraint: 'reversal_mirrors_original' });
    // Two postings of 10 do not match one of 20 once mirrored.
    await expect(
      rawReversal(ledger, original, [
        { account: ledger.receivables, party: null, amount: -20n },
        { account: ledger.sales, party: null, amount: 20n },
      ]),
    ).rejects.toMatchObject({ constraint: 'reversal_mirrors_original' });
    await rawReversal(ledger, original, [
      { account: ledger.receivables, party: null, amount: -10n },
      { account: ledger.receivables, party: null, amount: -10n },
      { account: ledger.sales, party: null, amount: 10n },
      { account: ledger.sales, party: null, amount: 10n },
    ]);
  });

  it('rejects a reversal of a reversal even when it mirrors it', async () => {
    const ledger = await shopWithLedger();
    const original = await postSale(ledger, 500n);
    const reversal = await repo.reverse(ledger.shop, original.id, {
      id: await newId(),
      occurredOn: today,
    });
    await expect(
      rawReversal(ledger, reversal, [
        { account: ledger.receivables, party: ledger.customer, amount: 500n },
        { account: ledger.sales, party: null, amount: -500n },
      ]),
    ).rejects.toMatchObject({ constraint: 'reversal_target_is_original' });
  });

  it('can reverse a transaction created in the same database transaction', async () => {
    const ledger = await shopWithLedger();
    await inTransaction(async (client) => {
      const original = await insertTransaction(client, ledger.shop, 'expense');
      await insertPosting(client, ledger.shop, original, ledger.receivables, null, 30);
      await insertPosting(client, ledger.shop, original, ledger.sales, null, -30);
      const reversal = await insertTransaction(client, ledger.shop, 'reversal', original);
      await insertPosting(client, ledger.shop, reversal, ledger.receivables, null, -30);
      await insertPosting(client, ledger.shop, reversal, ledger.sales, null, 30);
    });
    expect(await balance(ledger.receivables)).toBe(0n);
  });

  it('does not slow down or touch ordinary transactions', async () => {
    const ledger = await shopWithLedger();
    await expectViolation(
      inTransaction((client) => insertTransaction(client, ledger.shop, 'expense')),
      CHECK_VIOLATION,
    );
    await postSale(ledger);
  });
});
