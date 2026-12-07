export type LedgerErrorCode =
  | 'INVALID_AMOUNT'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'INVALID_CURRENCY'
  | 'CURRENCY_MISMATCH'
  | 'UNSUPPORTED_CURRENCY'
  | 'INVALID_ID'
  | 'INVALID_TRANSACTION_KIND'
  | 'INVALID_DATE'
  | 'INVALID_MEMO'
  | 'INVALID_REVERSAL'
  | 'TOO_FEW_POSTINGS'
  | 'ZERO_POSTING'
  | 'UNBALANCED';

/** Base class of every domain error. `code` is stable and safe to branch on; `message` is not. */
export class LedgerError extends Error {
  override readonly name = 'LedgerError';

  constructor(
    readonly code: LedgerErrorCode,
    message: string,
  ) {
    super(message);
  }
}
