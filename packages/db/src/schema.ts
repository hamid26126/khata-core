import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely's view of schema v1 (`db/migrations`). Column types are what the `pg` driver returns,
 * so 64-bit integers are strings: `bigint` is never parsed to a JS number. Reads that need
 * another representation cast in SQL (see `ledger-repository.ts`).
 */

/** Set by the database on insert and never writable. */
type DbTimestamp = ColumnType<Date, never, never>;

export interface ShopsTable {
  id: Generated<string>;
  name: string;
  currency: Generated<string>;
  created_at: Generated<Date>;
}

export interface UsersTable {
  id: Generated<string>;
  shop_id: string;
  email: string;
  password_hash: string;
  role: 'owner' | 'staff';
  created_at: Generated<Date>;
}

export interface AccountsTable {
  id: Generated<string>;
  shop_id: string;
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'income' | 'expense';
  created_at: Generated<Date>;
}

export interface PartiesTable {
  id: Generated<string>;
  shop_id: string;
  kind: 'customer' | 'supplier';
  name: string;
  phone: string | null;
  notes: string | null;
  archived: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** Insert and update are restricted: rows are immutable once posted. */
export interface TransactionsTable {
  id: string;
  shop_id: string;
  kind: string;
  occurred_on: string;
  memo: string | null;
  reverses_id: string | null;
  created_at: DbTimestamp;
}

export interface PostingsTable {
  id: Generated<string>;
  shop_id: string;
  transaction_id: string;
  account_id: string;
  party_id: string | null;
  /** Signed minor units as a decimal string: positive is a debit, negative a credit. */
  amount_minor: string;
  currency: string;
}

export interface Database {
  shops: ShopsTable;
  users: UsersTable;
  accounts: AccountsTable;
  parties: PartiesTable;
  transactions: TransactionsTable;
  postings: PostingsTable;
}
