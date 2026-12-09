import {
  buildTransaction,
  Money,
  type PartyId,
  type Transaction,
  type TransactionId,
  type TransactionKind,
  parseAccountId,
  parsePartyId,
  parseTransactionId,
} from '@khata/ledger';
import { Kysely, PostgresDialect, sql } from 'kysely';
import type pg from 'pg';
import type { Database } from './schema.js';

export type RepositoryErrorCode =
  | 'TRANSACTION_EXISTS'
  | 'REFERENCE_NOT_FOUND'
  | 'ALREADY_REVERSED'
  | 'INVALID_CURSOR'
  | 'INVALID_LIMIT';

/** A failure a caller can act on. `code` is stable; `message` is for logs. */
export class RepositoryError extends Error {
  override readonly name = 'RepositoryError';

  constructor(
    readonly code: RepositoryErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Kysely client over an existing pool. The pool stays owned by the caller. */
export function createKysely(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** One posting of an account's history, with the facts of its transaction. */
export interface AccountEntry {
  readonly postingId: string;
  readonly transactionId: TransactionId;
  readonly kind: TransactionKind;
  /** `YYYY-MM-DD`, the shop's own calendar day. */
  readonly occurredOn: string;
  readonly memo?: string;
  readonly partyId?: PartyId;
  readonly amount: Money;
}

export interface AccountPage {
  readonly entries: readonly AccountEntry[];
  /** Pass as `cursor` to get the next page. Absent on the last page. Treat it as opaque. */
  readonly nextCursor?: string;
}

export interface ListOptions {
  /** 1 to {@link MAX_PAGE_SIZE}; defaults to {@link DEFAULT_PAGE_SIZE}. */
  readonly limit?: number;
  readonly cursor?: string;
  /** Only postings that carry this party, for a customer's or supplier's ledger. */
  readonly partyId?: string;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Reads and writes ledger transactions for one database.
 *
 * Every query is scoped by `shopId`; Row-Level Security (S14) will enforce the same boundary
 * underneath. Transactions come out through `buildTransaction`, so data read back is held to the
 * same rules as data written.
 */
export class LedgerRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Stores a transaction and all its postings atomically. The balance trigger runs at COMMIT, so
   * a transaction the domain layer accepted but the database rejects leaves nothing behind.
   *
   * @throws RepositoryError `TRANSACTION_EXISTS` if the id is taken, `REFERENCE_NOT_FOUND` if the
   * shop, an account, a party or the reversed transaction is unknown or belongs to another shop,
   * `ALREADY_REVERSED` if the reversed transaction already has a reversal.
   */
  async post(shopId: string, transaction: Transaction): Promise<void> {
    try {
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('transactions')
          .values({
            id: transaction.id,
            shop_id: shopId,
            kind: transaction.kind,
            occurred_on: transaction.occurredOn,
            memo: transaction.memo ?? null,
            reverses_id: transaction.reversesId ?? null,
          })
          .execute();
        await trx
          .insertInto('postings')
          .values(
            transaction.postings.map((posting) => ({
              shop_id: shopId,
              transaction_id: transaction.id,
              account_id: posting.accountId,
              party_id: posting.partyId ?? null,
              amount_minor: posting.amount.amountMinor.toString(),
              currency: posting.amount.currency,
            })),
          )
          .execute();
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Returns the transaction, or `undefined` if the shop has none with this id. Postings come back
   * debits first, then by account and id; the order they were given in is not kept.
   */
  async get(shopId: string, id: string): Promise<Transaction | undefined> {
    const transactionId = parseTransactionId(id);
    const header = await this.db
      .selectFrom('transactions')
      .select([
        'id',
        'kind',
        'memo',
        'reverses_id',
        sql<string>`occurred_on::text`.as('occurred_on'),
      ])
      .where('shop_id', '=', shopId)
      .where('id', '=', transactionId)
      .executeTakeFirst();
    if (header === undefined) return undefined;

    const rows = await this.db
      .selectFrom('postings')
      .select(['account_id', 'party_id', 'currency', 'amount_minor'])
      .where('shop_id', '=', shopId)
      .where('transaction_id', '=', transactionId)
      .orderBy(sql`amount_minor desc`)
      .orderBy('account_id')
      .orderBy('id')
      .execute();

    return buildTransaction({
      id: header.id,
      kind: header.kind,
      occurredOn: header.occurred_on,
      ...(header.memo === null ? {} : { memo: header.memo }),
      ...(header.reverses_id === null ? {} : { reversesId: header.reverses_id }),
      postings: rows.map((row) => ({
        accountId: row.account_id,
        ...(row.party_id === null ? {} : { partyId: row.party_id }),
        amount: Money.of(BigInt(row.amount_minor), row.currency),
      })),
    });
  }

  /**
   * Lists the postings of one account, newest first, one page at a time.
   *
   * Order is by posting id, which is a UUIDv7 and so follows insertion time. Within one
   * millisecond the order is arbitrary but fixed, so paging never skips or repeats a posting that
   * was committed before the first page was read.
   *
   * @throws RepositoryError `INVALID_LIMIT` or `INVALID_CURSOR`.
   */
  async listByAccount(
    shopId: string,
    accountId: string,
    options: ListOptions = {},
  ): Promise<AccountPage> {
    const account = parseAccountId(accountId);
    const limit = options.limit ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw new RepositoryError(
        'INVALID_LIMIT',
        `limit must be an integer from 1 to ${MAX_PAGE_SIZE.toString()}`,
      );
    }
    if (options.cursor !== undefined && !UUID.test(options.cursor)) {
      throw new RepositoryError('INVALID_CURSOR', 'cursor is not one returned by this API');
    }
    const party = options.partyId === undefined ? undefined : parsePartyId(options.partyId);

    let query = this.db
      .selectFrom('postings as p')
      .innerJoin('transactions as t', (join) =>
        join.onRef('t.shop_id', '=', 'p.shop_id').onRef('t.id', '=', 'p.transaction_id'),
      )
      .select([
        'p.id as posting_id',
        'p.transaction_id',
        'p.party_id',
        'p.currency',
        'p.amount_minor',
        't.kind',
        't.memo',
        sql<string>`t.occurred_on::text`.as('occurred_on'),
      ])
      .where('p.shop_id', '=', shopId)
      .where('p.account_id', '=', account);
    if (options.cursor !== undefined) query = query.where('p.id', '<', options.cursor);
    if (party !== undefined) query = query.where('p.party_id', '=', party);

    // One extra row tells us whether another page exists.
    const rows = await query
      .orderBy('p.id', 'desc')
      .limit(limit + 1)
      .execute();
    const pageRows = rows.slice(0, limit);

    const entries = pageRows.map((row): AccountEntry => ({
      postingId: row.posting_id,
      transactionId: parseTransactionId(row.transaction_id),
      kind: row.kind as TransactionKind,
      occurredOn: row.occurred_on,
      ...(row.memo === null ? {} : { memo: row.memo }),
      ...(row.party_id === null ? {} : { partyId: parsePartyId(row.party_id) }),
      amount: Money.of(BigInt(row.amount_minor), row.currency),
    }));
    const last = entries.at(-1);
    return rows.length > limit && last !== undefined
      ? { entries, nextCursor: last.postingId }
      : { entries };
  }
}

/** Maps the PostgreSQL errors a caller can act on; anything else passes through unchanged. */
function translate(error: unknown): unknown {
  if (!(error instanceof Error) || !('code' in error)) return error;
  const { code } = error;
  const constraint = 'constraint' in error ? error.constraint : undefined;
  if (code === '23505' && constraint === 'transactions_reverses_id_key') {
    return new RepositoryError('ALREADY_REVERSED', 'That transaction has already been reversed', {
      cause: error,
    });
  }
  if (
    code === '23505' &&
    typeof constraint === 'string' &&
    constraint.startsWith('transactions_')
  ) {
    return new RepositoryError('TRANSACTION_EXISTS', 'A transaction with this id already exists', {
      cause: error,
    });
  }
  if (code === '23503') {
    return new RepositoryError(
      'REFERENCE_NOT_FOUND',
      'The shop, an account, a party or the reversed transaction does not exist in this shop',
      { cause: error },
    );
  }
  return error;
}
