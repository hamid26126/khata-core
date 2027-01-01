# Architecture

This document describes how khata-core is put together and why. It covers the components, the double-entry model, tenancy and the planned data flow. Sections about code that does not exist yet are marked as planned; the README and `PROGRESS.md` say what has been built.

## Components

```mermaid
flowchart LR
  subgraph Device["Shopkeeper device (offline-capable)"]
    UI["apps/web<br/>React UI"]
    Store[("IndexedDB<br/>local state + op queue")]
    SC["packages/sync-client<br/>push / pull loop"]
    UI --> Store
    UI --> SC
    SC --> Store
  end

  subgraph Server["Server"]
    API["apps/api<br/>Fastify + Zod"]
    DB[("PostgreSQL 16<br/>RLS, triggers")]
    API --> DB
  end

  subgraph Shared["Shared packages (no I/O)"]
    Ledger["packages/ledger<br/>Money, postings, validation"]
    Proto["packages/sync-protocol<br/>operations, clocks, merge rules"]
  end

  SC <-->|"HTTPS: push / pull"| API
  UI -. uses .-> Ledger
  API -. uses .-> Ledger
  API -. uses .-> Proto
  SC -. uses .-> Proto
```

| Component                | Responsibility                                                                          | Status  |
| ------------------------ | --------------------------------------------------------------------------------------- | ------- |
| `packages/ledger`        | Pure domain logic: `Money`, transactions, postings and their validation. No I/O.        | started |
| `packages/sync-protocol` | Operation envelopes, hybrid logical clocks and merge rules shared by client and server. | planned |
| `packages/sync-client`   | Storage-agnostic client sync engine: local queue, push and pull, retry.                 | planned |
| `apps/api`               | HTTP API: auth, tenancy, transactions, parties, reports, sync endpoints.                | planned |
| `apps/web`               | React client that reads and writes local storage first and syncs in the background.     | planned |
| `db/migrations`          | Plain SQL migrations, the source of truth for the schema and its integrity rules.       | started |
| `packages/db`            | Migration runner, Kysely ledger repository and the PostgreSQL integration test harness. | started |

The domain package has no dependency on Fastify, Kysely or the browser. The same validation code runs on the device before an entry is queued and on the server before it is posted, so the two cannot disagree about what a valid transaction is.

## Double-entry model

A **transaction** is a business event, for example "Ali took goods worth Rs 1,200 on credit". It is made of two or more **postings**. Each posting moves an amount into or out of one **account**.

- Amounts are signed integers in minor units (paisa). A positive amount is a **debit**, a negative amount is a **credit**.
- The postings of one transaction sum to exactly zero. This is checked in the domain layer and again by a deferred constraint trigger in PostgreSQL, so no code path can persist an unbalanced transaction.
- All postings of one transaction share one currency (default PKR).
- Posted transactions and postings are immutable. A mistake is corrected by a **reversal**: a new transaction with opposite postings that references the original. The original is never touched, and a transaction can be reversed at most once.

### Accounts and parties

Every shop gets a small chart of accounts created on registration:

| Account        | Type      | Increases with |
| -------------- | --------- | -------------- |
| Cash           | asset     | debit          |
| Receivables    | asset     | debit          |
| Payables       | liability | credit         |
| Sales          | income    | credit         |
| Purchases      | expense   | debit          |
| Other expenses | expense   | debit          |

**Parties** are customers and suppliers. A party is not an account. Instead, postings to Receivables or Payables carry an optional `party_id`, which makes Receivables and Payables control accounts with a sub-ledger per party. A customer's balance is the sum of the postings to Receivables that carry that customer's id. This keeps the chart of accounts small and fixed while still giving a per-person running balance.

### Transaction templates

The API takes high-level templates and expands them into balanced postings. Debits are positive, credits negative.

| Template              | Debit                  | Credit                 |
| --------------------- | ---------------------- | ---------------------- |
| Credit given (udhaar) | Receivables (customer) | Sales                  |
| Sale for cash         | Cash                   | Sales                  |
| Payment received      | Cash                   | Receivables (customer) |
| Purchase on credit    | Purchases              | Payables (supplier)    |
| Purchase for cash     | Purchases              | Cash                   |
| Payment to supplier   | Payables (supplier)    | Cash                   |
| Expense               | Other expenses         | Cash                   |

Worked example: Ali takes goods worth Rs 1,200 on credit, then pays Rs 500.

| Transaction     | Account     | Party | Amount (paisa) |
| --------------- | ----------- | ----- | -------------- |
| 1. Credit given | Receivables | Ali   | +120000        |
|                 | Sales       |       | -120000        |
| 2. Payment      | Cash        |       | +50000         |
|                 | Receivables | Ali   | -50000         |

Ali's balance is 120000 - 50000 = 70000 paisa, so he owes Rs 700. Summed across every account, all postings total zero. That is the trial balance, which the system checks as an invariant.

## Data model

The diagram shows schema v1 as created by the migrations in `db/migrations` (session S4). Column lists are abridged to the ones that carry the design. Balance enforcement and immutability are added by the S7 triggers described below, and Row-Level Security by a later migration (S14).

```mermaid
erDiagram
  shops ||--o{ users : "has"
  shops ||--o{ accounts : "has"
  shops ||--o{ parties : "has"
  shops ||--o{ transactions : "has"
  shops ||--o{ postings : "has"
  transactions ||--|{ postings : "consists of"
  accounts ||--o{ postings : "receives"
  parties ||--o{ postings : "sub-ledger"
  transactions |o--o| transactions : "reverses"

  shops {
    uuid id PK
    text name
    text currency
    timestamptz created_at
  }
  users {
    uuid id PK
    uuid shop_id FK
    text email
    text password_hash
    text role
    timestamptz created_at
  }
  accounts {
    uuid id PK
    uuid shop_id FK
    text code
    text name
    text type
    timestamptz created_at
  }
  parties {
    uuid id PK
    uuid shop_id FK
    text kind
    text name
    text phone
    text notes
    boolean archived
    timestamptz created_at
    timestamptz updated_at
  }
  transactions {
    uuid id PK
    uuid shop_id FK
    text kind
    date occurred_on
    text memo
    uuid reverses_id FK
    timestamptz created_at
  }
  postings {
    uuid id PK
    uuid shop_id FK
    uuid transaction_id FK
    uuid account_id FK
    uuid party_id FK
    bigint amount_minor
    text currency
  }
```

Design points:

- Primary keys are UUIDv7. They are time-ordered, so inserts stay index-friendly, and they can be generated on a device that is offline. The database default is the `uuid_generate_v7()` function; a client-supplied id is accepted as is.
- User emails are unique across all shops and stored lower-case, because login looks the user up before the shop is known.
- `postings.amount_minor` is a `bigint` and the sign carries debit or credit. A check constraint forbids zero amounts.
- `postings.shop_id` is duplicated from the transaction so that Row-Level Security policies can be a simple equality check, and a composite foreign key ensures a posting, its transaction, its account and its party all belong to the same shop.
- `transactions.reverses_id` is unique, which makes a second reversal of the same transaction impossible at the database level.

### Integrity triggers (S7)

The domain layer and the database enforce the same rules, so no code path can persist a bad transaction. The triggers are in `db/migrations/1796212804000_ledger-integrity-triggers.sql`.

- **Balance.** A deferred constraint trigger on `transactions` runs at COMMIT and requires at least two postings, exactly one currency and a sum of zero. It runs at commit, so postings can be inserted one by one in any order. The sum is computed as a `numeric`, so it cannot overflow.
- **Immutability.** `UPDATE` and `DELETE` on `transactions` and `postings`, and `TRUNCATE` on `postings`, are rejected with SQLSTATE `23001` and a hint to post a reversal.
- **Closed once posted.** A posting can only be inserted in the database transaction that created its transaction. Otherwise a later balanced pair would pass the zero-sum check and still change history. A trigger forces `transactions.created_at` to `now()`, which is constant within a database transaction, and the posting guard compares against it.

These rules bind every role, superusers included, unless someone disables triggers on purpose. Making the application role unable to do that is part of the tenancy work in S14.

### Reversals and corrections (S9)

[ADR 0004](adr/0004-immutable-ledger-and-reversals.md) explains the model. In short, a mistake is cancelled by a `reversal` transaction that mirrors the original, and a correction is a reversal plus a replacement posted together.

- The domain function `reverseTransaction` builds the mirror image. It refuses to reverse a reversal.
- A second deferred constraint trigger (`transactions_reversal_mirrors`) checks at COMMIT that a reversal's postings are exactly the original's with the signs flipped, compared as multisets, and that the target is not itself a reversal. The unique index on `reverses_id` allows one reversal per transaction.
- `LedgerRepository.reverse`, `correct` and `findReversal` wrap this. `correct` posts the reversal and the replacement in one database transaction. Both return the stored form of what they wrote.

### Ledger repository (S8)

`LedgerRepository` in `packages/db` is the only code that reads and writes ledger rows.

- `post(shopId, transaction)` inserts the transaction and its postings in one database transaction, so the balance trigger decides at COMMIT and a rejected transaction leaves nothing behind. A taken id, an unknown or foreign-shop reference and a second reversal come back as typed `RepositoryError` codes.
- `get(shopId, id)` rebuilds the transaction through the domain layer's `buildTransaction`, so stored data is held to the same rules as new data. Postings come back debits first; the order they were posted in is not kept.
- `listByAccount(shopId, accountId, { limit, cursor, partyId })` returns an account's postings newest first. Paging is keyset on the posting id (a UUIDv7), so later inserts cannot shift a page. The cursor is opaque to callers. Each entry carries `balanceAfter`, the running balance in recording order.
- `bigint` amounts and `date` columns are cast in SQL, so neither floating point nor the server time zone can change a value.

Posting ids follow insertion time, not commit time. Two writers committing out of order could in principle make a posting appear behind a cursor that has already passed it. The sync log in S23 uses server-assigned sequence numbers for exactly this reason.

### Balances and trial balance (S10)

`BalanceQueries` in `packages/db` derives every figure from the postings at read time. No balance is stored, so none can drift from its entries.

- `accountBalance(shopId, accountId, { partyId })` returns one account's balance in the shop's currency, for everyone or for one customer or supplier.
- `trialBalance(shopId)` returns every account's net balance with total debits and total credits, separately for each currency.
- Running balances follow recording order, not `occurred_on`: a back-dated entry appears where it was written down, as it would in a paper khata.

The cost of a balance, and of each history page with its running balance, grows with the number of postings behind it. The load tests in S39 decide whether snapshots are worth their complexity.

## API process (S11)

`apps/api` is a Fastify app. `buildApp` wires the routes without listening, so tests drive it in process, and `server.ts` adds the configuration, the connection pool and signal handling.

- **Configuration** is read once at start and validated with Zod. A missing or malformed variable stops the process, and the message never repeats values.
- **Request ids.** A caller's `x-request-id` is reused when it is short and plain, otherwise one is generated. It is returned in the response and logged as `requestId`.
- **Health and readiness.** `/health` says the process is up and never touches the database. `/ready` runs a query with a time limit and answers 503 without the reason, which goes to the log. It does not check that migrations have been applied.
- **Shutdown.** On SIGINT or SIGTERM the server stops accepting connections, finishes requests in flight, closes the pool and exits. A deadline forces a non-zero exit if that hangs.

## Errors, validation and API description (S12)

Every failed request gets the same body, `{ "error": { "code", "message", "details?" } }`, and one function (`mapError`) decides its status:

- Request schemas are Zod schemas. A failure is `400 VALIDATION_FAILED` with one entry in `details` per problem. Routes use strict objects, so a misspelt field is an error and not silently dropped.
- Domain and repository errors keep their own codes: 404 for a missing transaction, 409 for a conflict with what is stored, 422 for input that breaks a ledger rule. The tables are typed over the code unions, so a new code cannot be added without choosing a status.
- Client errors raised by Fastify (bad JSON, body too large, unknown media type) are wrapped in the same body.
- Anything else is `500 INTERNAL_ERROR` with a fixed message, and the cause is logged. This includes a response that does not match its own schema.

The same schemas generate an OpenAPI 3.1 document, served at `/openapi.json`, so the description follows the code.

A `LedgerError` raised while reading back corrupted rows would be reported as 422 although the fault is ours. The database constraints make such rows very unlikely.

## Tenancy

Every table that holds shop data has a `shop_id` column. Isolation is enforced by PostgreSQL Row-Level Security, not only by application `WHERE` clauses.

1. The API authenticates the request and reads the shop id from the verified token, never from the request body.
2. For each request it opens a transaction and sets the tenant with `SET LOCAL app.shop_id = '<uuid>'`.
3. RLS policies on every tenant table allow a row only when `shop_id = current_setting('app.shop_id')::uuid`, for both reads and writes.
4. The application connects as a role that does not own the tables and cannot bypass RLS.

If application code forgets a filter, the database still refuses to return another shop's rows. Tests in session S14 attempt cross-shop access, including with crafted ids.

## Data flow

**Recording a payment online** (planned):

1. The client builds a "payment received" template with a client-generated UUIDv7 and an `Idempotency-Key`.
2. The API validates the body with Zod and authorizes the user.
3. In one database transaction the tenant is set, the template is expanded into postings, the domain layer checks the balance, the rows are inserted and the deferred trigger re-checks the sum at commit.
4. A retry with the same `Idempotency-Key` returns the stored result instead of posting twice.

**Recording a payment offline** (planned):

1. The web client applies the entry to IndexedDB immediately and appends it to a local operation queue.
2. When a connection is available the sync client pushes queued operations. The server validates and records them in an operation log with server-assigned sequence numbers.
3. The client pulls operations from other devices since its last cursor and applies them locally.

Ledger entries are append-only, so they never conflict: the same set of entries always produces the same balances regardless of arrival order. Editable fields such as a party's name use field-level last-writer-wins with hybrid logical clocks. The sync design is written up in session S21.

## Invariants

These are the properties the tests exist to protect.

1. Every transaction's postings sum to zero.
2. Money is never a float and never mixes currencies within a transaction.
3. Posted rows are never updated or deleted.
4. A transaction is reversed at most once.
5. A shop can never read or write another shop's rows.
6. Replaying a write with the same idempotency key has no additional effect.
7. Across all accounts of a shop, postings sum to zero (the trial balance).
8. After sync, all devices of a shop converge to the same state.

## Decisions

- [ADR 0001: Monorepo and stack](adr/0001-monorepo-and-stack.md)
- [ADR 0002: Money as integer minor units](adr/0002-money-as-integer-minor-units.md)
- [ADR 0003: Plain SQL migrations with node-pg-migrate](adr/0003-plain-sql-migrations.md)
- [ADR 0004: Immutable ledger, corrected by reversals](adr/0004-immutable-ledger-and-reversals.md)
