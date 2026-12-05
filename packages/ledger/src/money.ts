import { assertCurrencyCode, DEFAULT_CURRENCY } from './currency.js';
import { LedgerError } from './errors.js';

/** Smallest and largest amounts that fit the database `bigint` column. */
export const MIN_AMOUNT_MINOR = -(2n ** 63n);
export const MAX_AMOUNT_MINOR = 2n ** 63n - 1n;

/** Canonical integer string: no plus sign, leading zeros, "-0", separators or whitespace. */
const INTEGER_STRING = /^(0|-?[1-9][0-9]{0,18})$/;

/** Wire form of {@link Money}. The amount is a string because JSON numbers lose precision. */
export interface MoneyJson {
  readonly amount: string;
  readonly currency: string;
}

/**
 * An exact amount of money: a signed integer number of minor units in one currency.
 *
 * Instances are immutable and always within the database `bigint` range. Operations on two
 * amounts throw if the currencies differ. There is deliberately no multiplication or division
 * (see ADR 0002).
 */
export class Money {
  readonly #amountMinor: bigint;
  readonly #currency: string;

  private constructor(amountMinor: bigint, currency: string) {
    this.#amountMinor = amountMinor;
    this.#currency = currency;
  }

  /** Creates an amount from minor units. Rejects numbers, even from untyped callers. */
  static of(amountMinor: bigint, currency: string = DEFAULT_CURRENCY): Money {
    if (typeof amountMinor !== 'bigint') {
      throw new LedgerError('INVALID_AMOUNT', 'Amount must be a bigint number of minor units');
    }
    if (amountMinor < MIN_AMOUNT_MINOR || amountMinor > MAX_AMOUNT_MINOR) {
      throw new LedgerError('AMOUNT_OUT_OF_RANGE', 'Amount does not fit in 64 bits');
    }
    assertCurrencyCode(currency);
    return new Money(amountMinor, currency);
  }

  static zero(currency: string = DEFAULT_CURRENCY): Money {
    return Money.of(0n, currency);
  }

  /** Parses the wire form, accepting only canonical integer strings. */
  static fromJSON(json: MoneyJson): Money {
    if (typeof json.amount !== 'string' || !INTEGER_STRING.test(json.amount)) {
      throw new LedgerError('INVALID_AMOUNT', 'Amount must be a canonical integer string');
    }
    return Money.of(BigInt(json.amount), json.currency);
  }

  /**
   * Adds up amounts of one currency; an empty list is zero. Only the final total has to be in
   * range, so the result never depends on the order of the amounts.
   */
  static sum(amounts: Iterable<Money>, currency: string = DEFAULT_CURRENCY): Money {
    const zero = Money.zero(currency);
    let total = 0n;
    for (const amount of amounts) {
      zero.#assertSameCurrency(amount);
      total += amount.#amountMinor;
    }
    return Money.of(total, currency);
  }

  get amountMinor(): bigint {
    return this.#amountMinor;
  }

  get currency(): string {
    return this.#currency;
  }

  add(other: Money): Money {
    this.#assertSameCurrency(other);
    return Money.of(this.#amountMinor + other.#amountMinor, this.#currency);
  }

  subtract(other: Money): Money {
    this.#assertSameCurrency(other);
    return Money.of(this.#amountMinor - other.#amountMinor, this.#currency);
  }

  /** Flips the sign, turning a debit into a credit. Throws for the most negative amount. */
  negate(): Money {
    return Money.of(-this.#amountMinor, this.#currency);
  }

  /** Returns -1, 0 or 1. Throws for different currencies, which have no order. */
  compare(other: Money): -1 | 0 | 1 {
    this.#assertSameCurrency(other);
    if (this.#amountMinor === other.#amountMinor) return 0;
    return this.#amountMinor < other.#amountMinor ? -1 : 1;
  }

  /** Same amount of the same currency. Like {@link compare}, throws for different currencies. */
  equals(other: Money): boolean {
    return this.compare(other) === 0;
  }

  isZero(): boolean {
    return this.#amountMinor === 0n;
  }

  isPositive(): boolean {
    return this.#amountMinor > 0n;
  }

  isNegative(): boolean {
    return this.#amountMinor < 0n;
  }

  toJSON(): MoneyJson {
    return { amount: this.#amountMinor.toString(), currency: this.#currency };
  }

  #assertSameCurrency(other: Money): void {
    if (other.#currency !== this.#currency) {
      throw new LedgerError(
        'CURRENCY_MISMATCH',
        `Cannot combine ${this.#currency} with ${other.#currency}`,
      );
    }
  }
}
