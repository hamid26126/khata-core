import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, Money } from './money.js';
import { reverseTransaction } from './reversal.js';
import { buildTransaction, credit, debit, type Transaction } from './transaction.js';

const ORIGINAL = '01890a5d-ac96-774b-bcce-b302099a8057';
const REVERSAL = '01890a5d-ac96-774b-bcce-b302099a8058';
const RECEIVABLES = '01890a5d-ac96-774b-bcce-b302099a8101';
const SALES = '01890a5d-ac96-774b-bcce-b302099a8102';
const ALI = '01890a5d-ac96-774b-bcce-b302099a8201';

const rs = (paisa: bigint): Money => Money.of(paisa);

function original(paisa = 120_000n): Transaction {
  return buildTransaction({
    id: ORIGINAL,
    kind: 'credit_given',
    occurredOn: '2026-12-01',
    memo: 'Groceries',
    postings: [debit(RECEIVABLES, rs(paisa), ALI), credit(SALES, rs(paisa))],
  });
}

/** Net amount per account over some transactions. */
function net(...transactions: Transaction[]): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const tx of transactions) {
    for (const posting of tx.postings) {
      totals.set(
        posting.accountId,
        (totals.get(posting.accountId) ?? 0n) + posting.amount.amountMinor,
      );
    }
  }
  return totals;
}

describe('reverseTransaction', () => {
  it('mirrors every posting and links back to the original', () => {
    const reversal = reverseTransaction(original(), { id: REVERSAL, occurredOn: '2026-12-05' });
    expect(reversal.kind).toBe('reversal');
    expect(reversal.reversesId).toBe(ORIGINAL);
    expect(reversal.occurredOn).toBe('2026-12-05');
    expect(reversal.postings.map((p) => [p.accountId, p.partyId, p.amount.amountMinor])).toEqual([
      [RECEIVABLES, ALI, -120_000n],
      [SALES, undefined, 120_000n],
    ]);
  });

  it('carries the memo only when one is given', () => {
    const plain = reverseTransaction(original(), { id: REVERSAL, occurredOn: '2026-12-05' });
    expect(plain.memo).toBeUndefined();
    const noted = reverseTransaction(original(), {
      id: REVERSAL,
      occurredOn: '2026-12-05',
      memo: 'Wrong customer',
    });
    expect(noted.memo).toBe('Wrong customer');
  });

  it('leaves the original untouched', () => {
    const before = original();
    reverseTransaction(before, { id: REVERSAL, occurredOn: '2026-12-05' });
    expect(before).toEqual(original());
  });

  it('refuses to reverse a reversal', () => {
    const reversal = reverseTransaction(original(), { id: REVERSAL, occurredOn: '2026-12-05' });
    expect(() =>
      reverseTransaction(reversal, {
        id: '01890a5d-ac96-774b-bcce-b302099a8059',
        occurredOn: '2026-12-06',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REVERSAL' }));
  });

  it('refuses a reversal that would reuse the original id', () => {
    expect(() =>
      reverseTransaction(original(), { id: ORIGINAL, occurredOn: '2026-12-05' }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REVERSAL' }));
  });

  it('reverses amounts at the top of the 64-bit range exactly', () => {
    const large = buildTransaction({
      id: ORIGINAL,
      kind: 'expense',
      occurredOn: '2026-12-01',
      postings: [debit(RECEIVABLES, rs(MAX_AMOUNT_MINOR)), credit(SALES, rs(MAX_AMOUNT_MINOR))],
    });
    const reversal = reverseTransaction(large, { id: REVERSAL, occurredOn: '2026-12-05' });
    for (const total of net(large, reversal).values()) expect(total).toBe(0n);
  });

  it('cannot mirror the smallest 64-bit amount, which has no positive counterpart', () => {
    const extreme = buildTransaction({
      id: ORIGINAL,
      kind: 'expense',
      occurredOn: '2026-12-01',
      postings: [
        { accountId: SALES, amount: rs(MIN_AMOUNT_MINOR) },
        { accountId: RECEIVABLES, amount: rs(MAX_AMOUNT_MINOR) },
        { accountId: RECEIVABLES, amount: rs(1n) },
      ],
    });
    expect(() => reverseTransaction(extreme, { id: REVERSAL, occurredOn: '2026-12-05' })).toThrow(
      expect.objectContaining({ code: 'AMOUNT_OUT_OF_RANGE' }),
    );
  });

  it('cancels the original on every account, for any amounts', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        (a, b) => {
          const tx = buildTransaction({
            id: ORIGINAL,
            kind: 'sale_cash',
            occurredOn: '2026-12-01',
            postings: [
              debit(RECEIVABLES, rs(a + b), ALI),
              credit(SALES, rs(a)),
              credit(SALES, rs(b)),
            ],
          });
          const reversal = reverseTransaction(tx, { id: REVERSAL, occurredOn: '2026-12-02' });
          for (const total of net(tx, reversal).values()) expect(total).toBe(0n);
        },
      ),
    );
  });
});
