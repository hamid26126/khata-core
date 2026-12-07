import { LedgerError } from './errors.js';
import {
  type AccountId,
  parseAccountId,
  parsePartyId,
  parseTransactionId,
  type PartyId,
  type TransactionId,
} from './ids.js';
import { Money } from './money.js';

/** Mirrors the `kind` check constraint on the `transactions` table. */
export const TRANSACTION_KINDS = [
  'credit_given',
  'sale_cash',
  'payment_received',
  'purchase_credit',
  'purchase_cash',
  'payment_to_supplier',
  'expense',
  'reversal',
] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

/** Mirrors the length check on `transactions.memo`. */
export const MAX_MEMO_LENGTH = 500;

/** One line of a transaction. The amount is signed: positive is a debit, negative a credit. */
export interface Posting {
  readonly accountId: AccountId;
  readonly partyId?: PartyId;
  readonly amount: Money;
}

export interface PostingInput {
  readonly accountId: string;
  readonly partyId?: string;
  readonly amount: Money;
}

/**
 * A balanced business event. Values of this type are only created by {@link buildTransaction},
 * so holding one means: at least two postings, none of them zero, all in one currency, and a sum
 * of exactly zero. Instances are deeply frozen.
 */
export interface Transaction {
  readonly id: TransactionId;
  readonly kind: TransactionKind;
  /** Calendar date as `YYYY-MM-DD`, in the shop's own day rather than a UTC instant. */
  readonly occurredOn: string;
  readonly memo?: string;
  /** Present exactly when `kind` is `reversal`. */
  readonly reversesId?: TransactionId;
  readonly postings: readonly Posting[];
  readonly currency: string;
}

export interface TransactionInput {
  readonly id: string;
  readonly kind: string;
  readonly occurredOn: string;
  readonly memo?: string;
  readonly reversesId?: string;
  readonly postings: readonly PostingInput[];
}

/** A debit posting. `amount` must be positive. */
export function debit(accountId: string, amount: Money, partyId?: string): PostingInput {
  if (!amount.isPositive()) {
    throw new LedgerError('INVALID_AMOUNT', 'A debit amount must be positive');
  }
  return partyId === undefined ? { accountId, amount } : { accountId, partyId, amount };
}

/** A credit posting. `amount` is given as a positive number and stored negated. */
export function credit(accountId: string, amount: Money, partyId?: string): PostingInput {
  if (!amount.isPositive()) {
    throw new LedgerError('INVALID_AMOUNT', 'A credit amount must be positive');
  }
  const signed = amount.negate();
  return partyId === undefined
    ? { accountId, amount: signed }
    : { accountId, partyId, amount: signed };
}

function parseKind(kind: string): TransactionKind {
  const found = TRANSACTION_KINDS.find((known) => known === kind);
  if (found === undefined) {
    throw new LedgerError('INVALID_TRANSACTION_KIND', `Unknown transaction kind: ${kind}`);
  }
  return found;
}

function assertCalendarDate(value: string): void {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const [year, month, day] = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  // Round-tripping rejects dates like 2026-02-30 that the regex alone lets through.
  const real =
    match !== null &&
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  if (!real) {
    throw new LedgerError('INVALID_DATE', 'occurredOn must be a real date as YYYY-MM-DD');
  }
}

function buildPostings(inputs: readonly PostingInput[]): { postings: Posting[]; currency: string } {
  const [first] = inputs;
  if (first === undefined || inputs.length < 2) {
    throw new LedgerError('TOO_FEW_POSTINGS', 'A transaction needs at least two postings');
  }
  const currency = first.amount.currency;
  const postings = inputs.map((input): Posting => {
    if (input.amount.isZero()) {
      throw new LedgerError('ZERO_POSTING', 'A posting amount cannot be zero');
    }
    const accountId = parseAccountId(input.accountId);
    return Object.freeze(
      input.partyId === undefined
        ? { accountId, amount: input.amount }
        : { accountId, partyId: parsePartyId(input.partyId), amount: input.amount },
    );
  });
  // Throws CURRENCY_MISMATCH if any posting differs from the first.
  const total = Money.sum(
    postings.map((posting) => posting.amount),
    currency,
  );
  if (!total.isZero()) {
    throw new LedgerError(
      'UNBALANCED',
      `Postings sum to ${total.amountMinor.toString()}, expected 0`,
    );
  }
  return { postings, currency };
}

/**
 * Validates `input` and returns a {@link Transaction}. Throws a {@link LedgerError} naming the
 * first rule broken. This is the same rule set the database enforces, so a transaction that
 * passes here is one the database accepts.
 */
export function buildTransaction(input: TransactionInput): Transaction {
  const id = parseTransactionId(input.id);
  const kind = parseKind(input.kind);
  assertCalendarDate(input.occurredOn);
  if (input.memo !== undefined && input.memo.length > MAX_MEMO_LENGTH) {
    throw new LedgerError(
      'INVALID_MEMO',
      `Memo is longer than ${MAX_MEMO_LENGTH.toString()} characters`,
    );
  }
  if ((kind === 'reversal') !== (input.reversesId !== undefined)) {
    throw new LedgerError(
      'INVALID_REVERSAL',
      'Only a reversal references another transaction, and every reversal must',
    );
  }
  const reversesId =
    input.reversesId === undefined ? undefined : parseTransactionId(input.reversesId);
  if (reversesId === id) {
    throw new LedgerError('INVALID_REVERSAL', 'A transaction cannot reverse itself');
  }
  const { postings, currency } = buildPostings(input.postings);

  const base = {
    id,
    kind,
    occurredOn: input.occurredOn,
    postings: Object.freeze(postings),
    currency,
  };
  const withMemo = input.memo === undefined ? base : { ...base, memo: input.memo };
  return Object.freeze(reversesId === undefined ? withMemo : { ...withMemo, reversesId });
}
