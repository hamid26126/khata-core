import { LedgerError } from './errors.js';

/** ISO 4217 code used when a shop does not choose a currency. */
export const DEFAULT_CURRENCY = 'PKR';

/** Number of minor units (paisa) in one major unit (rupee) of the default currency. */
export const DEFAULT_MINOR_UNITS_PER_MAJOR = 100;

const CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * Throws unless `code` is three upper-case ASCII letters, the same shape the database accepts.
 * It does not check the code against the ISO 4217 list.
 */
export function assertCurrencyCode(code: string): void {
  if (!CURRENCY_CODE.test(code)) {
    throw new LedgerError('INVALID_CURRENCY', `Invalid currency code: ${JSON.stringify(code)}`);
  }
}
