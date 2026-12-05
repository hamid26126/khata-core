import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LedgerError, type LedgerErrorCode } from './errors.js';
import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, Money } from './money.js';

function expectCode(action: () => unknown, code: LedgerErrorCode): void {
  expect(action).toThrow(LedgerError);
  expect(action).toThrow(expect.objectContaining({ code }));
}

const anyAmount = fc.bigInt({ min: MIN_AMOUNT_MINOR, max: MAX_AMOUNT_MINOR });
// Small enough that sums and differences of a few of them stay in range.
const safeAmount = fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n });
const safeMoney = safeAmount.map((amount) => Money.of(amount));

describe('Money construction', () => {
  it('defaults to PKR', () => {
    expect(Money.of(120_050n).currency).toBe('PKR');
    expect(Money.zero().isZero()).toBe(true);
  });

  it('accepts both ends of the 64-bit range', () => {
    expect(Money.of(MAX_AMOUNT_MINOR).amountMinor).toBe(9_223_372_036_854_775_807n);
    expect(Money.of(MIN_AMOUNT_MINOR).amountMinor).toBe(-9_223_372_036_854_775_808n);
  });

  it('rejects amounts outside the 64-bit range', () => {
    expectCode(() => Money.of(MAX_AMOUNT_MINOR + 1n), 'AMOUNT_OUT_OF_RANGE');
    expectCode(() => Money.of(MIN_AMOUNT_MINOR - 1n), 'AMOUNT_OUT_OF_RANGE');
  });

  it('rejects numbers from untyped callers', () => {
    expectCode(() => Money.of(100 as unknown as bigint), 'INVALID_AMOUNT');
  });

  it('rejects a malformed currency', () => {
    expectCode(() => Money.of(1n, 'rupees'), 'INVALID_CURRENCY');
  });
});

describe('Money arithmetic', () => {
  it('adds, subtracts and negates exactly beyond 2^53', () => {
    const big = Money.of(9_007_199_254_740_993n);
    expect(big.add(Money.of(2n)).amountMinor).toBe(9_007_199_254_740_995n);
    expect(big.subtract(Money.of(1n)).amountMinor).toBe(9_007_199_254_740_992n);
    expect(big.negate().amountMinor).toBe(-9_007_199_254_740_993n);
  });

  it('throws instead of overflowing', () => {
    expectCode(() => Money.of(MAX_AMOUNT_MINOR).add(Money.of(1n)), 'AMOUNT_OUT_OF_RANGE');
    expectCode(() => Money.of(MIN_AMOUNT_MINOR).subtract(Money.of(1n)), 'AMOUNT_OUT_OF_RANGE');
    expectCode(() => Money.of(MIN_AMOUNT_MINOR).negate(), 'AMOUNT_OUT_OF_RANGE');
  });

  it('refuses to mix currencies', () => {
    const rupees = Money.of(1n);
    const dollars = Money.of(1n, 'USD');
    expectCode(() => rupees.add(dollars), 'CURRENCY_MISMATCH');
    expectCode(() => rupees.subtract(dollars), 'CURRENCY_MISMATCH');
    expectCode(() => rupees.compare(dollars), 'CURRENCY_MISMATCH');
    expectCode(() => rupees.equals(dollars), 'CURRENCY_MISMATCH');
    expectCode(() => Money.sum([rupees, dollars]), 'CURRENCY_MISMATCH');
  });

  it('reports sign and order', () => {
    expect(Money.of(5n).isPositive()).toBe(true);
    expect(Money.of(-5n).isNegative()).toBe(true);
    expect(Money.zero().isPositive() || Money.zero().isNegative()).toBe(false);
    expect(Money.of(1n).compare(Money.of(2n))).toBe(-1);
    expect(Money.of(2n).compare(Money.of(1n))).toBe(1);
    expect(Money.of(2n).equals(Money.of(2n))).toBe(true);
  });

  it('sums an empty list to zero in the requested currency', () => {
    expect(Money.sum([], 'USD').toJSON()).toEqual({ amount: '0', currency: 'USD' });
  });

  it('sums in any order when only an intermediate total is out of range', () => {
    const amounts = [Money.of(MAX_AMOUNT_MINOR), Money.of(1n), Money.of(-1n)];
    expect(Money.sum(amounts).amountMinor).toBe(MAX_AMOUNT_MINOR);
    expectCode(() => Money.sum(amounts.slice(0, 2)), 'AMOUNT_OUT_OF_RANGE');
  });
});

describe('Money properties', () => {
  it('addition is commutative and associative', () => {
    fc.assert(
      fc.property(safeMoney, safeMoney, safeMoney, (a, b, c) => {
        expect(a.add(b).equals(b.add(a))).toBe(true);
        expect(
          a
            .add(b)
            .add(c)
            .equals(a.add(b.add(c))),
        ).toBe(true);
      }),
    );
  });

  it('subtraction undoes addition and negation cancels', () => {
    fc.assert(
      fc.property(safeMoney, safeMoney, (a, b) => {
        expect(a.add(b).subtract(b).equals(a)).toBe(true);
        expect(a.add(a.negate()).isZero()).toBe(true);
      }),
    );
  });

  it('a list and its negations sum to zero', () => {
    fc.assert(
      fc.property(fc.array(safeMoney), (amounts) => {
        const mirrored = [...amounts, ...amounts.map((amount) => amount.negate())];
        expect(Money.sum(mirrored).isZero()).toBe(true);
      }),
    );
  });

  it('compare agrees with the sign of the difference', () => {
    fc.assert(
      fc.property(safeMoney, safeMoney, (a, b) => {
        const difference = a.subtract(b).amountMinor;
        const sign = difference === 0n ? 0 : difference > 0n ? 1 : -1;
        expect(a.compare(b)).toBe(sign);
      }),
    );
  });

  it('round-trips through JSON text at any size', () => {
    fc.assert(
      fc.property(anyAmount, (amount) => {
        const text = JSON.stringify(Money.of(amount));
        const parsed = Money.fromJSON(JSON.parse(text) as { amount: string; currency: string });
        expect(parsed.amountMinor).toBe(amount);
      }),
    );
  });
});

describe('Money.fromJSON', () => {
  it.each(['', ' 1', '1 ', '+1', '01', '-0', '1.5', '1,000', '1e3', '0x10', 'NaN'])(
    'rejects the amount %j',
    (amount) => {
      expectCode(() => Money.fromJSON({ amount, currency: 'PKR' }), 'INVALID_AMOUNT');
    },
  );

  it('rejects a JSON number', () => {
    const json = { amount: 100 as unknown as string, currency: 'PKR' };
    expectCode(() => Money.fromJSON(json), 'INVALID_AMOUNT');
  });

  it('rejects a well-formed string that is too large', () => {
    const json = { amount: '9223372036854775808', currency: 'PKR' };
    expectCode(() => Money.fromJSON(json), 'AMOUNT_OUT_OF_RANGE');
  });
});
