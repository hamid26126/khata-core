import {
  buildTransaction,
  credit,
  debit,
  Money,
  type PostingInput,
  type Transaction,
} from '@khata/ledger';
import fc from 'fast-check';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BalanceQueries } from './balances.js';
import { createFixtures } from './fixtures.js';
import { createKysely, LedgerRepository } from './ledger-repository.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

let db: TestDatabase;
let pool: pg.Pool;
let repo: LedgerRepository;
let balances: BalanceQueries;

beforeAll(async () => {
  db = await startTestDatabase();
  pool = db.pool;
  const kysely = createKysely(pool);
  repo = new LedgerRepository(kysely);
  balances = new BalanceQueries(kysely);
});

afterAll(async () => {
  await db.stop();
});

const { newShop, newParty, accountFor } = createFixtures(() => pool);

const DATE = '2026-12-30';

async function newId(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('SELECT uuid_generate_v7() AS id');
  const row = rows[0];
  if (row === undefined) throw new Error('no id');
  return row.id;
}

async function newLedger() {
  const shop = await newShop();
  return {
    shop,
    cash: await accountFor(shop, 'cash'),
    receivables: await accountFor(shop, 'receivables'),
    sales: await accountFor(shop, 'sales'),
    customers: [await newParty(shop), await newParty(shop)] as const,
  };
}
type Ledger = Awaited<ReturnType<typeof newLedger>>;

const build = async (kind: string, postings: PostingInput[]): Promise<Transaction> =>
  buildTransaction({ id: await newId(), kind, occurredOn: DATE, postings });

const creditGiven = (ledger: Ledger, customer: string, paisa: bigint) =>
  build('credit_given', [
    debit(ledger.receivables, Money.of(paisa), customer),
    credit(ledger.sales, Money.of(paisa)),
  ]);

const paymentReceived = (ledger: Ledger, customer: string, paisa: bigint) =>
  build('payment_received', [
    debit(ledger.cash, Money.of(paisa)),
    credit(ledger.receivables, Money.of(paisa), customer),
  ]);

const paisa = async (ledger: Ledger, account: string, partyId?: string): Promise<bigint> =>
  (await balances.accountBalance(ledger.shop, account, partyId === undefined ? {} : { partyId }))
    .amountMinor;

describe('accountBalance', () => {
  it('separates customers and adds them up in the control account', async () => {
    const ledger = await newLedger();
    const [ali, sara] = ledger.customers;
    await repo.post(ledger.shop, await creditGiven(ledger, ali, 120_000n));
    await repo.post(ledger.shop, await creditGiven(ledger, sara, 30_000n));
    await repo.post(ledger.shop, await paymentReceived(ledger, ali, 50_000n));

    expect(await paisa(ledger, ledger.receivables, ali)).toBe(70_000n);
    expect(await paisa(ledger, ledger.receivables, sara)).toBe(30_000n);
    expect(await paisa(ledger, ledger.receivables)).toBe(100_000n);
    expect(await paisa(ledger, ledger.sales)).toBe(-150_000n);
  });

  it('is zero without postings, and negative when a customer pays in advance', async () => {
    const ledger = await newLedger();
    const [ali] = ledger.customers;
    expect(await paisa(ledger, ledger.receivables, ali)).toBe(0n);
    await repo.post(ledger.shop, await paymentReceived(ledger, ali, 500n));
    expect(await paisa(ledger, ledger.receivables, ali)).toBe(-500n);
  });

  it("refuses another shop's account or party", async () => {
    const mine = await newLedger();
    const theirs = await newLedger();
    const notFound = { code: 'REFERENCE_NOT_FOUND' };

    await expect(balances.accountBalance(mine.shop, theirs.cash)).rejects.toMatchObject(notFound);
    await expect(
      balances.accountBalance(mine.shop, mine.receivables, { partyId: theirs.customers[0] }),
    ).rejects.toMatchObject(notFound);
  });
});

describe('running balance in listByAccount', () => {
  it('carries the party balance across pages', async () => {
    const ledger = await newLedger();
    const [ali, sara] = ledger.customers;
    await repo.post(ledger.shop, await creditGiven(ledger, ali, 100n));
    await repo.post(ledger.shop, await creditGiven(ledger, sara, 999n));
    await repo.post(ledger.shop, await creditGiven(ledger, ali, 40n));
    await repo.post(ledger.shop, await paymentReceived(ledger, ali, 60n));

    const first = await repo.listByAccount(ledger.shop, ledger.receivables, {
      partyId: ali,
      limit: 2,
    });
    const second = await repo.listByAccount(ledger.shop, ledger.receivables, {
      partyId: ali,
      limit: 2,
      cursor: first.nextCursor ?? '',
    });

    const after = [...first.entries, ...second.entries].map((e) => e.balanceAfter.amountMinor);
    expect(after).toEqual([80n, 140n, 100n]);
  });

  it('runs a separate total for each currency', async () => {
    const ledger = await newLedger();
    for (const [amount, currency] of [
      [100n, 'PKR'],
      [7n, 'USD'],
      [5n, 'PKR'],
    ] as const) {
      await repo.post(
        ledger.shop,
        await build('sale_cash', [
          debit(ledger.cash, Money.of(amount, currency)),
          credit(ledger.sales, Money.of(amount, currency)),
        ]),
      );
    }

    const { entries } = await repo.listByAccount(ledger.shop, ledger.cash);

    expect(entries.map((entry) => entry.balanceAfter.toJSON())).toEqual([
      { amount: '105', currency: 'PKR' },
      { amount: '7', currency: 'USD' },
      { amount: '100', currency: 'PKR' },
    ]);
  });
});

describe('trialBalance', () => {
  it('is empty for a shop with no postings', async () => {
    expect(await balances.trialBalance((await newLedger()).shop)).toEqual([]);
  });

  it('lists each account by code with equal debit and credit totals', async () => {
    const ledger = await newLedger();
    await repo.post(ledger.shop, await creditGiven(ledger, ledger.customers[0], 900n));
    await repo.post(ledger.shop, await paymentReceived(ledger, ledger.customers[0], 400n));

    const [trial, ...others] = await balances.trialBalance(ledger.shop);

    expect(others).toEqual([]);
    expect(trial?.lines.map((line) => [line.code, line.balance.amountMinor])).toEqual([
      ['cash', 400n],
      ['receivables', 500n],
      ['sales', -900n],
    ]);
    expect(trial?.totalDebit.amountMinor).toBe(900n);
    expect(trial?.totalCredit.amountMinor).toBe(900n);
  });

  it('keeps currencies apart', async () => {
    const ledger = await newLedger();
    await repo.post(ledger.shop, await creditGiven(ledger, ledger.customers[0], 100n));
    await repo.post(
      ledger.shop,
      await build('sale_cash', [
        debit(ledger.cash, Money.of(7n, 'USD')),
        credit(ledger.sales, Money.of(7n, 'USD')),
      ]),
    );

    const trials = await balances.trialBalance(ledger.shop);

    expect(trials.map((t) => [t.currency, t.totalDebit.amountMinor])).toEqual([
      ['PKR', 100n],
      ['USD', 7n],
    ]);
    // The single-account balance is in the shop's currency only.
    expect(await paisa(ledger, ledger.sales)).toBe(-100n);
  });
});

const step = fc.record({
  action: fc.constantFrom('credit', 'payment', 'reverse', 'correct'),
  customer: fc.nat(1),
  amount: fc.bigInt({ min: 1n, max: 10n ** 12n }),
  target: fc.nat(),
});

describe('random transaction sequences', () => {
  it('keep the trial balance at zero and agree with a model of the books', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
        const ledger = await newLedger();
        const posted: Transaction[] = [];
        /** Transactions that can still be reversed. */
        const open: Transaction[] = [];

        for (const { action, customer, amount, target } of steps) {
          const party = ledger.customers[customer] ?? ledger.customers[0];
          const index = open.length === 0 ? -1 : target % open.length;
          const original = open[index];
          if ((action === 'reverse' || action === 'correct') && original !== undefined) {
            const input = { id: await newId(), occurredOn: DATE };
            open.splice(index, 1);
            if (action === 'reverse') {
              posted.push(await repo.reverse(ledger.shop, original.id, input));
            } else {
              const replacement = await creditGiven(ledger, party, amount);
              const result = await repo.correct(ledger.shop, original.id, input, replacement);
              posted.push(result.reversal, result.replacement);
              open.push(result.replacement);
            }
          } else {
            const make = action === 'payment' ? paymentReceived : creditGiven;
            const transaction = await make(ledger, party, amount);
            await repo.post(ledger.shop, transaction);
            posted.push(transaction);
            open.push(transaction);
          }

          // Holds after every step, not only at the end.
          const [trial] = await balances.trialBalance(ledger.shop);
          expect(trial?.totalDebit.amountMinor).toBe(trial?.totalCredit.amountMinor);
        }

        const postings = posted.flatMap((transaction) => transaction.postings);
        const expected = (account: string, party?: string) =>
          postings
            .filter((p) => p.accountId === account)
            .filter((p) => party === undefined || p.partyId === party)
            .reduce((total, p) => total + p.amount.amountMinor, 0n);

        for (const account of [ledger.cash, ledger.receivables, ledger.sales]) {
          expect(await paisa(ledger, account)).toBe(expected(account));
        }
        for (const party of ledger.customers) {
          expect(await paisa(ledger, ledger.receivables, party)).toBe(
            expected(ledger.receivables, party),
          );
        }

        // Each running balance is the one before it plus its own amount, ending at the balance.
        const { entries } = await repo.listByAccount(ledger.shop, ledger.receivables);
        let running = 0n;
        for (const entry of [...entries].reverse()) {
          running += entry.amount.amountMinor;
          expect(entry.balanceAfter.amountMinor).toBe(running);
        }
        expect(running).toBe(expected(ledger.receivables));
      }),
      { numRuns: 25 },
    );
  }, 120_000);
});
