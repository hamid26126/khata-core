import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LedgerErrorCode } from './errors.js';
import { Money } from './money.js';
import {
  buildTransaction,
  credit,
  debit,
  MAX_MEMO_LENGTH,
  type PostingInput,
  TRANSACTION_KINDS,
  type TransactionInput,
} from './transaction.js';

const TX = '01890a5d-ac96-774b-bcce-b302099a8057';
const OTHER_TX = '01890a5d-ac96-774b-bcce-b302099a8058';
const RECEIVABLES = '01890a5d-ac96-774b-bcce-b302099a8101';
const SALES = '01890a5d-ac96-774b-bcce-b302099a8102';
const CASH = '01890a5d-ac96-774b-bcce-b302099a8103';
const ALI = '01890a5d-ac96-774b-bcce-b302099a8201';

const rs = (paisa: bigint, currency?: string): Money => Money.of(paisa, currency);

function creditGiven(overrides: Partial<TransactionInput> = {}): TransactionInput {
  return {
    id: TX,
    kind: 'credit_given',
    occurredOn: '2026-12-06',
    postings: [debit(RECEIVABLES, rs(120_000n), ALI), credit(SALES, rs(120_000n))],
    ...overrides,
  };
}

function expectCode(input: TransactionInput, code: LedgerErrorCode): void {
  expect(() => buildTransaction(input)).toThrow(expect.objectContaining({ code }));
}

describe('buildTransaction', () => {
  it('builds the credit-given example from the architecture doc', () => {
    const tx = buildTransaction(creditGiven({ memo: 'Groceries' }));
    expect(tx.currency).toBe('PKR');
    expect(tx.memo).toBe('Groceries');
    expect(tx.reversesId).toBeUndefined();
    expect(tx.postings.map((p) => p.amount.amountMinor)).toEqual([120_000n, -120_000n]);
    expect(tx.postings[0]?.partyId).toBe(ALI);
    expect(tx.postings[1]?.partyId).toBeUndefined();
  });

  it('accepts every kind except reversal without a reference', () => {
    for (const kind of TRANSACTION_KINDS.filter((k) => k !== 'reversal')) {
      expect(buildTransaction(creditGiven({ kind })).kind).toBe(kind);
    }
  });

  it('builds a reversal that references another transaction', () => {
    const tx = buildTransaction(
      creditGiven({
        id: OTHER_TX,
        kind: 'reversal',
        reversesId: TX,
        postings: [credit(RECEIVABLES, rs(120_000n), ALI), debit(SALES, rs(120_000n))],
      }),
    );
    expect(tx.reversesId).toBe(TX);
  });

  it('allows more than two postings', () => {
    const tx = buildTransaction(
      creditGiven({
        postings: [
          debit(CASH, rs(50_000n)),
          debit(RECEIVABLES, rs(70_000n), ALI),
          credit(SALES, rs(120_000n)),
        ],
      }),
    );
    expect(tx.postings).toHaveLength(3);
  });

  it('is frozen, and later changes to the input do not affect it', () => {
    const postings: PostingInput[] = [debit(CASH, rs(5n)), credit(SALES, rs(5n))];
    const tx = buildTransaction(creditGiven({ postings }));
    postings.pop();
    expect(tx.postings).toHaveLength(2);
    expect(Object.isFrozen(tx)).toBe(true);
    expect(Object.isFrozen(tx.postings)).toBe(true);
    expect(Object.isFrozen(tx.postings[0])).toBe(true);
  });

  it('rejects fewer than two postings', () => {
    expectCode(creditGiven({ postings: [] }), 'TOO_FEW_POSTINGS');
    expectCode(creditGiven({ postings: [debit(CASH, rs(5n))] }), 'TOO_FEW_POSTINGS');
  });

  it('rejects postings that do not sum to zero', () => {
    expectCode(
      creditGiven({ postings: [debit(CASH, rs(100n)), credit(SALES, rs(99n))] }),
      'UNBALANCED',
    );
  });

  it('rejects a zero posting even when the rest balances', () => {
    expectCode(
      creditGiven({
        postings: [debit(CASH, rs(5n)), credit(SALES, rs(5n)), { accountId: CASH, amount: rs(0n) }],
      }),
      'ZERO_POSTING',
    );
  });

  it('rejects mixed currencies even when each currency nets to zero', () => {
    expectCode(
      creditGiven({
        postings: [
          debit(CASH, rs(5n)),
          credit(SALES, rs(5n)),
          debit(CASH, rs(7n, 'USD')),
          credit(SALES, rs(7n, 'USD')),
        ],
      }),
      'CURRENCY_MISMATCH',
    );
  });

  it('rejects bad ids, kinds, dates and memos', () => {
    expectCode(creditGiven({ id: 'nope' }), 'INVALID_ID');
    expectCode(
      creditGiven({ postings: [debit('nope', rs(5n)), credit(SALES, rs(5n))] }),
      'INVALID_ID',
    );
    expectCode(
      creditGiven({ postings: [debit(CASH, rs(5n), 'nope'), credit(SALES, rs(5n))] }),
      'INVALID_ID',
    );
    expectCode(creditGiven({ kind: 'gift' }), 'INVALID_TRANSACTION_KIND');
    expectCode(creditGiven({ memo: 'x'.repeat(MAX_MEMO_LENGTH + 1) }), 'INVALID_MEMO');
    expect(buildTransaction(creditGiven({ memo: 'x'.repeat(MAX_MEMO_LENGTH) })).memo).toHaveLength(
      MAX_MEMO_LENGTH,
    );
  });

  it.each([
    '',
    '2026-2-3',
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '0000-01-01',
    '2026-12-06T10:00',
    ' 2026-12-06',
  ])('rejects the date %j', (occurredOn) => {
    expectCode(creditGiven({ occurredOn }), 'INVALID_DATE');
  });

  it.each(['2026-02-28', '2028-02-29', '2026-12-31'])('accepts the date %s', (occurredOn) => {
    expect(buildTransaction(creditGiven({ occurredOn })).occurredOn).toBe(occurredOn);
  });

  it('enforces the reversal reference rules', () => {
    expectCode(creditGiven({ reversesId: TX }), 'INVALID_REVERSAL');
    expectCode(creditGiven({ kind: 'reversal' }), 'INVALID_REVERSAL');
    expectCode(creditGiven({ kind: 'reversal', reversesId: TX }), 'INVALID_REVERSAL');
  });
});

describe('debit and credit helpers', () => {
  it('give debits positive and credits negative amounts', () => {
    expect(debit(CASH, rs(5n)).amount.amountMinor).toBe(5n);
    expect(credit(CASH, rs(5n)).amount.amountMinor).toBe(-5n);
  });

  it('reject zero and negative amounts', () => {
    for (const make of [debit, credit]) {
      expect(() => make(CASH, rs(0n))).toThrow(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
      expect(() => make(CASH, rs(-5n))).toThrow(
        expect.objectContaining({ code: 'INVALID_AMOUNT' }),
      );
    }
  });
});

describe('buildTransaction properties', () => {
  const nonZero = fc.bigInt({ min: 1n, max: 10n ** 12n });
  const accounts = [RECEIVABLES, SALES, CASH];
  const side = fc.record({
    accountId: fc.constantFrom(...accounts),
    paisa: nonZero,
  });

  /** Some debits and credits that always balance: the last posting absorbs the difference. */
  const balanced = fc
    .tuple(fc.array(side, { minLength: 1, maxLength: 6 }), fc.constantFrom(...accounts))
    .map(([debits, closingAccount]) => {
      const total = debits.reduce((sum, d) => sum + d.paisa, 0n);
      return [
        ...debits.map((d) => debit(d.accountId, rs(d.paisa))),
        credit(closingAccount, rs(total)),
      ];
    });

  it('accepts every balanced set of postings and keeps their sum at zero', () => {
    fc.assert(
      fc.property(balanced, (postings) => {
        const tx = buildTransaction(creditGiven({ postings }));
        expect(Money.sum(tx.postings.map((p) => p.amount)).isZero()).toBe(true);
      }),
    );
  });

  it('rejects the same postings once any amount is nudged', () => {
    fc.assert(
      fc.property(balanced, fc.nat(), nonZero, (postings, index, nudge) => {
        const target = postings[index % postings.length];
        if (target === undefined) return;
        const nudged = postings.map((p) =>
          p === target ? { ...p, amount: p.amount.add(rs(nudge)) } : p,
        );
        // A nudge that lands exactly on zero is a different error, so keep the check honest.
        fc.pre(nudged.every((p) => !p.amount.isZero()));
        expectCode(creditGiven({ postings: nudged }), 'UNBALANCED');
      }),
    );
  });

  it('is insensitive to the order of postings', () => {
    fc.assert(
      fc.property(
        balanced.chain((postings) =>
          fc.shuffledSubarray(postings, { minLength: postings.length, maxLength: postings.length }),
        ),
        (shuffled) => {
          expect(buildTransaction(creditGiven({ postings: shuffled })).postings).toHaveLength(
            shuffled.length,
          );
        },
      ),
    );
  });
});
