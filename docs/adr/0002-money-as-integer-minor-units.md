# 0002. Money as integer minor units

Status: accepted

## Context

A ledger that is off by a paisa is wrong. Floating point numbers cannot represent most decimal fractions exactly (`0.1 + 0.2 !== 0.3`), and rounding errors accumulate across many entries. The zero-sum rule for transactions only works if arithmetic is exact.

## Decision

- An amount of money is an **integer number of minor units** (paisa for PKR) together with an ISO 4217 **currency code**. Rs 1,200.50 is stored as `120050` PKR. Floats are not used for money anywhere: not in the domain, the API, the database or the client.
- In the database, amounts are `bigint`. A `bigint` holds roughly 9.2 x 10^18 minor units, far beyond any shop's totals.
- In TypeScript, the `Money` type wraps a `bigint` amount and a currency. `bigint` avoids the 2^53 precision limit of `number` and makes accidental mixing with floats a type error. `Money` rejects values outside the `bigint` column range. At the JSON boundary it is `{ "amount": "120050", "currency": "PKR" }`: amounts travel as canonical integer strings, because JSON numbers are parsed as doubles by many clients.
- Operations on `Money` are currency-safe: adding or comparing two different currencies throws instead of silently producing nonsense.
- **Debits are positive and credits are negative**, so "the postings of a transaction sum to zero" is a plain integer equality.
- Division and percentages do not exist on `Money`. If a feature ever needs them it must say how the remainder is allocated, so that the parts always add back to the whole.
- Display formatting (`Rs 1,200.50`) happens only at the edge, in the formatting helper of the ledger package.

## Consequences

- Sums and the zero-sum check are exact, so they can be enforced with a database constraint and tested with property tests.
- Every API consumer must treat amounts as integer strings in minor units. This is documented in the OpenAPI spec.
- A currency with a different number of minor-unit digits (for example three for some Gulf currencies) needs a small currency table. The default PKR uses two. Multi-currency is a stretch goal and not required for v1.
- Entering amounts means converting from what the shopkeeper types into minor units at the UI edge, and that parsing must be strict about decimals and separators.
