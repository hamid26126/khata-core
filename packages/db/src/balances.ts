import { Money, parseAccountId, parsePartyId, type AccountId } from '@khata/ledger';
import { type Kysely, sql } from 'kysely';
import { RepositoryError } from './ledger-repository.js';
import type { AccountsTable, Database } from './schema.js';

export interface BalanceOptions {
  /** Only postings that carry this party: what one customer owes, or one supplier is owed. */
  readonly partyId?: string;
}

export interface TrialBalanceLine {
  readonly accountId: AccountId;
  readonly code: string;
  readonly name: string;
  readonly type: AccountsTable['type'];
  /** Net of the account's postings: positive is a debit balance, negative a credit balance. */
  readonly balance: Money;
}

/** The accounts of one currency. In sound books `totalDebit` equals `totalCredit`. */
export interface TrialBalance {
  readonly currency: string;
  /** Every account with postings in this currency, by code, including those that net to zero. */
  readonly lines: readonly TrialBalanceLine[];
  /** Sum of the debit balances. */
  readonly totalDebit: Money;
  /** Sum of the credit balances, as a positive amount. */
  readonly totalCredit: Money;
}

/**
 * Balances derived from the postings on every call. Nothing is stored, so a balance cannot
 * drift from the entries behind it. Each method is one statement and so sees one snapshot.
 */
export class BalanceQueries {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * The balance of an account in the shop's currency, optionally for one party. Positive is a
   * debit balance (a customer owes the shop), negative a credit balance (the shop owes).
   *
   * @throws RepositoryError `REFERENCE_NOT_FOUND` if the shop has no such account or party.
   */
  async accountBalance(
    shopId: string,
    accountId: string,
    options: BalanceOptions = {},
  ): Promise<Money> {
    const account = parseAccountId(accountId);
    const party = options.partyId === undefined ? undefined : parsePartyId(options.partyId);
    const ofParty = party === undefined ? sql`` : sql`AND p.party_id = ${party}`;
    const partyExists =
      party === undefined
        ? sql``
        : sql`AND EXISTS (SELECT 1 FROM parties WHERE shop_id = ${shopId} AND id = ${party})`;

    const { rows } = await sql<{ currency: string; total: string }>`
      SELECT s.currency, coalesce(sum(p.amount_minor), 0)::text AS total
      FROM accounts a
      JOIN shops s ON s.id = a.shop_id
      LEFT JOIN postings p
        ON p.shop_id = a.shop_id AND p.account_id = a.id AND p.currency = s.currency ${ofParty}
      WHERE a.shop_id = ${shopId} AND a.id = ${account} ${partyExists}
      GROUP BY s.currency
    `.execute(this.db);

    const row = rows[0];
    if (row === undefined) {
      throw new RepositoryError('REFERENCE_NOT_FOUND', 'No such account or party in this shop');
    }
    return Money.of(BigInt(row.total), row.currency);
  }

  /**
   * The shop's trial balance, one per currency that has postings, ordered by currency. Currencies
   * are never added together. A shop with no postings has none.
   */
  async trialBalance(shopId: string): Promise<TrialBalance[]> {
    const { rows } = await sql<{
      currency: string;
      account_id: string;
      code: string;
      name: string;
      type: AccountsTable['type'];
      total: string;
    }>`
      SELECT p.currency, a.id AS account_id, a.code, a.name, a.type,
             sum(p.amount_minor)::text AS total
      FROM postings p
      JOIN accounts a ON a.shop_id = p.shop_id AND a.id = p.account_id
      WHERE p.shop_id = ${shopId}
      GROUP BY p.currency, a.id
      ORDER BY p.currency, a.code
    `.execute(this.db);

    const byCurrency = new Map<string, TrialBalanceLine[]>();
    for (const row of rows) {
      const lines = byCurrency.get(row.currency) ?? [];
      lines.push({
        accountId: parseAccountId(row.account_id),
        code: row.code,
        name: row.name,
        type: row.type,
        balance: Money.of(BigInt(row.total), row.currency),
      });
      byCurrency.set(row.currency, lines);
    }

    return [...byCurrency].map(([currency, lines]) => {
      const balances = lines.map((line) => line.balance);
      return {
        currency,
        lines,
        totalDebit: Money.sum(
          balances.filter((balance) => balance.isPositive()),
          currency,
        ),
        totalCredit: Money.sum(
          balances.filter((balance) => balance.isNegative()),
          currency,
        ).negate(),
      };
    });
  }
}
