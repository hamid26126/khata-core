import {
  buildTransaction,
  type ReversalInput,
  reverseTransaction,
  Money,
  type PartyId,
  type Transaction,
  type TransactionId,
  type TransactionKind,
  parseAccountId,
  parsePartyId,
  parseTransactionId,
} from '@khata/ledger';
import { Kysely, PostgresDialect, sql, type Transaction as KyselyTransaction } from 'kysely';
import type pg from 'pg';
import type { Database } from './schema.js';

export type RepositoryErrorCode =
  | 'TRANSACTION_EXISTS'
  | 'REFERENCE_NOT_FOUND'
  | 'ALREADY_REVERSED'
  | 'INVALID_REVERSAL'
  | 'INVALID_CORRECTION'
  | 'TRANSACTION_NOT_FOUND'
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
  /**
   * Running balance once this posting was recorded: the sum of it and every earlier posting of
   * the same account and currency, and of the same party when the list is filtered by party.
   * "Earlier" means recorded before, not dated before.
   */
  readonly balanceAfter: Money;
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
      await this.db.transaction().execute((trx) => insert(trx, shopId, transaction));
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Cancels a posted transaction by posting its mirror image as a reversal, and returns it.
   * The original is never touched (ADR 0004); the reversal points back at it. The result is the
   * stored form, with postings in the order `get` returns them.
   *
   * @throws RepositoryError `TRANSACTION_NOT_FOUND` if the shop has no such transaction,
   * `ALREADY_REVERSED` if it was reversed before. Throws a LedgerError `INVALID_REVERSAL` if it
   * is itself a reversal.
   */
  async reverse(shopId: string, originalId: string, input: ReversalInput): Promise<Transaction> {
    const original = await this.requireOriginal(shopId, originalId);
    const reversal = reverseTransaction(original, input);
    await this.post(shopId, reversal);
    return this.stored(shopId, reversal.id);
  }

  /**
   * Corrects a mistake: reverses `originalId` and posts `replacement` in its place, in one
   * database transaction. Either both are stored or neither is, so the books are never left
   * without the original effect or with it counted twice.
   *
   * @throws RepositoryError `INVALID_CORRECTION` if the replacement is itself a reversal, plus
   * everything {@link reverse} and {@link post} throw.
   */
  async correct(
    shopId: string,
    originalId: string,
    input: ReversalInput,
    replacement: Transaction,
  ): Promise<{ reversal: Transaction; replacement: Transaction }> {
    if (replacement.kind === 'reversal') {
      throw new RepositoryError(
        'INVALID_CORRECTION',
        'A replacement must be a new transaction, not a reversal',
      );
    }
    const original = await this.requireOriginal(shopId, originalId);
    const reversal = reverseTransaction(original, input);
    try {
      await this.db.transaction().execute(async (trx) => {
        await insert(trx, shopId, reversal);
        await insert(trx, shopId, replacement);
      });
    } catch (error) {
      throw translate(error);
    }
    return {
      reversal: await this.stored(shopId, reversal.id),
      replacement: await this.stored(shopId, replacement.id),
    };
  }

  /** The reversal that cancels this transaction, or `undefined` if it has not been reversed. */
  async findReversal(shopId: string, originalId: string): Promise<Transaction | undefined> {
    const row = await this.db
      .selectFrom('transactions')
      .select('id')
      .where('shop_id', '=', shopId)
      .where('reverses_id', '=', parseTransactionId(originalId))
      .executeTakeFirst();
    return row === undefined ? undefined : this.get(shopId, row.id);
  }

  /** Reads back what was just written, so callers hold exactly what later reads return. */
  private async stored(shopId: string, id: string): Promise<Transaction> {
    const found = await this.get(shopId, id);
    if (found === undefined)
      throw new Error(`Transaction ${id} vanished right after it was posted`);
    return found;
  }

  private async requireOriginal(shopId: string, originalId: string): Promise<Transaction> {
    const original = await this.get(shopId, originalId);
    if (original === undefined) {
      throw new RepositoryError('TRANSACTION_NOT_FOUND', 'No such transaction in this shop');
    }
    return original;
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
        // Window functions run after WHERE, and a cursor only removes newer postings, so every
        // page still sums from the first posting. That makes a page cost grow with history.
        sql<string>`(sum(p.amount_minor) OVER (PARTITION BY p.currency ORDER BY p.id))::text`.as(
          'balance_after',
        ),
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
      balanceAfter: Money.of(BigInt(row.balance_after), row.currency),
    }));
    const last = entries.at(-1);
    return rows.length > limit && last !== undefined
      ? { entries, nextCursor: last.postingId }
      : { entries };
  }
}

async function insert(
  trx: KyselyTransaction<Database>,
  shopId: string,
  transaction: Transaction,
): Promise<void> {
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
  if (
    code === '23514' &&
    (constraint === 'reversal_mirrors_original' || constraint === 'reversal_target_is_original')
  ) {
    return new RepositoryError(
      'INVALID_REVERSAL',
      'The reversal does not exactly cancel an original transaction',
      { cause: error },
    );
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
