import { LedgerError } from './errors.js';

declare const brand: unique symbol;
type Id<Name extends string> = string & { readonly [brand]: Name };

/** Lower-case canonical UUIDv7 of a ledger account. */
export type AccountId = Id<'AccountId'>;
/** Lower-case canonical UUIDv7 of a transaction. */
export type TransactionId = Id<'TransactionId'>;
/** Lower-case canonical UUIDv7 of a customer or supplier. */
export type PartyId = Id<'PartyId'>;

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function canonicalUuidV7(value: string, label: string): string {
  // Lower-cased so that equal ids are equal strings, matching how PostgreSQL prints them.
  const canonical = typeof value === 'string' ? value.toLowerCase() : '';
  if (!UUID_V7.test(canonical)) {
    throw new LedgerError('INVALID_ID', `${label} must be a UUIDv7`);
  }
  return canonical;
}

export function parseAccountId(value: string): AccountId {
  return canonicalUuidV7(value, 'Account id') as AccountId;
}

export function parseTransactionId(value: string): TransactionId {
  return canonicalUuidV7(value, 'Transaction id') as TransactionId;
}

export function parsePartyId(value: string): PartyId {
  return canonicalUuidV7(value, 'Party id') as PartyId;
}
