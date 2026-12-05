import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatMoney } from './format.js';
import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, Money } from './money.js';

describe('formatMoney', () => {
  it.each([
    [0n, 'Rs 0.00'],
    [5n, 'Rs 0.05'],
    [-5n, '-Rs 0.05'],
    [100n, 'Rs 1.00'],
    [99_999n, 'Rs 999.99'],
    [100_000n, 'Rs 1,000.00'],
    [120_050n, 'Rs 1,200.50'],
    [-123_456_789n, '-Rs 1,234,567.89'],
    [MAX_AMOUNT_MINOR, 'Rs 92,233,720,368,547,758.07'],
    [MIN_AMOUNT_MINOR, '-Rs 92,233,720,368,547,758.08'],
  ])('formats %s paisa as %s', (amount, expected) => {
    expect(formatMoney(Money.of(amount))).toBe(expected);
  });

  it('loses no digits for any amount', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: MIN_AMOUNT_MINOR, max: MAX_AMOUNT_MINOR }), (amount) => {
        const text = formatMoney(Money.of(amount));
        expect(text).toMatch(/^-?Rs (0|[1-9]\d{0,2}(,\d{3})*)\.\d{2}$/);
        expect(BigInt(text.replace(/[^\d-]/g, ''))).toBe(amount);
      }),
    );
  });

  it('refuses currencies other than PKR', () => {
    expect(() => formatMoney(Money.of(1n, 'USD'))).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_CURRENCY' }),
    );
  });
});
