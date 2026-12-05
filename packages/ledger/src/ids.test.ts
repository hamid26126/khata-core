import fc from 'fast-check';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AccountId,
  parseAccountId,
  parsePartyId,
  parseTransactionId,
  type TransactionId,
} from './ids.js';

const VALID = '01890a5d-ac96-774b-bcce-b302099a8057';

describe.each([
  ['parseAccountId', parseAccountId],
  ['parseTransactionId', parseTransactionId],
  ['parsePartyId', parsePartyId],
])('%s', (_name, parse) => {
  it('accepts a UUIDv7 and returns it in lower case', () => {
    expect(parse(VALID)).toBe(VALID);
    expect(parse(VALID.toUpperCase())).toBe(VALID);
  });

  it.each([
    '',
    'not-an-id',
    ` ${VALID}`,
    `${VALID}\n`,
    VALID.replaceAll('-', ''),
    '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7b9f0a3c', // version 4
    '01890a5d-ac96-774b-3cce-b302099a8057', // wrong variant
  ])('rejects %j', (value) => {
    expect(() => parse(value)).toThrow(expect.objectContaining({ code: 'INVALID_ID' }));
  });

  it('rejects values that are not strings', () => {
    expect(() => parse(undefined as unknown as string)).toThrow(
      expect.objectContaining({ code: 'INVALID_ID' }),
    );
  });
});

describe('id types', () => {
  it('accepts any generated UUIDv7', () => {
    fc.assert(
      fc.property(fc.uuid({ version: 7 }), (uuid) => {
        expect(parseAccountId(uuid)).toBe(uuid.toLowerCase());
      }),
    );
  });

  it('keeps the kinds of id apart at compile time', () => {
    expectTypeOf<AccountId>().not.toEqualTypeOf<TransactionId>();
    expectTypeOf<string>().not.toExtend<AccountId>();
  });
});
