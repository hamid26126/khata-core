import { LedgerError } from './errors.js';
import { buildTransaction, type PostingInput, type Transaction } from './transaction.js';

export interface ReversalInput {
  /** Id of the new reversal transaction, not of the one being reversed. */
  readonly id: string;
  /** The day the correction is made, which may differ from the original's date. */
  readonly occurredOn: string;
  readonly memo?: string;
}

/**
 * Builds the transaction that cancels `original`: the same accounts and parties with every
 * amount negated, so each account's balance returns to what it was before.
 *
 * Posted transactions never change (ADR 0004), so this is how a mistake is undone. A reversal
 * cannot itself be reversed, because that would quietly re-apply the mistake; post a new
 * transaction instead.
 *
 * @throws LedgerError `INVALID_REVERSAL` for a reversal, `AMOUNT_OUT_OF_RANGE` if a posting is
 * the smallest 64-bit amount, which has no positive counterpart.
 */
export function reverseTransaction(original: Transaction, input: ReversalInput): Transaction {
  if (original.kind === 'reversal') {
    throw new LedgerError('INVALID_REVERSAL', 'A reversal cannot be reversed');
  }
  const postings: PostingInput[] = original.postings.map((posting) => ({
    accountId: posting.accountId,
    ...(posting.partyId === undefined ? {} : { partyId: posting.partyId }),
    amount: posting.amount.negate(),
  }));
  return buildTransaction({
    id: input.id,
    kind: 'reversal',
    occurredOn: input.occurredOn,
    ...(input.memo === undefined ? {} : { memo: input.memo }),
    reversesId: original.id,
    postings,
  });
}
