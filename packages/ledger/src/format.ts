import { DEFAULT_CURRENCY, DEFAULT_MINOR_UNITS_PER_MAJOR } from './currency.js';
import { LedgerError } from './errors.js';
import type { Money } from './money.js';

/**
 * Formats a PKR amount for display, for example `Rs 1,200.50` or `-Rs 0.05`.
 *
 * Works on the integer amount only, so it is exact at any size and does not depend on the
 * runtime's locale data. Other currencies are rejected because their minor units may differ.
 */
export function formatMoney(money: Money): string {
  if (money.currency !== DEFAULT_CURRENCY) {
    throw new LedgerError('UNSUPPORTED_CURRENCY', `Cannot format currency ${money.currency}`);
  }
  const negative = money.isNegative();
  const magnitude = negative ? -money.amountMinor : money.amountMinor;
  const perMajor = BigInt(DEFAULT_MINOR_UNITS_PER_MAJOR);
  const rupees = (magnitude / perMajor).toString().replace(/\B(?=(\d{3})+$)/g, ',');
  const paisa = (magnitude % perMajor).toString().padStart(2, '0');
  return `${negative ? '-' : ''}Rs ${rupees}.${paisa}`;
}
