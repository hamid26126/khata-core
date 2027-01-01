# khata-core: Progress

This file is updated at the end of every working session. It is how the next session picks up where the last one stopped.

## Status

- Current session: **S13** (not started)
- Sessions completed: 12 of 44
- Last updated: 2027-01-01

## Session log

Newest entries go at the top. Format for each entry:

```
### S<N>: <title> (<date>)
- Done: what was built
- Decisions: key choices and why
- Follow-ups: anything left over for later (or "none")
- Commits: short hashes and messages
```

### S12: Error model and validation (2027-01-01)

- Done: `mapError` and `AppError` in `apps/api`, a central error and not-found handler, Zod request and response schemas through `fastify-type-provider-zod`, and an OpenAPI 3.1 document at `/openapi.json`.
- Decisions: status tables are typed over the domain code unions, so a new code fails the type check until it has a status. Only errors known to be safe pass their message to the caller; a status code on an unknown error is ignored. Request bodies should be strict objects.
- Follow-ups: `LedgerError` from reading corrupted rows would map to 422. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(api): add a consistent error envelope, Zod validation and OpenAPI`; plus a docs commit with the architecture, README and tracker updates.

### S11: Fastify app skeleton (2027-01-01)

- Done: new `apps/api` with `buildApp`, Zod-validated configuration, pino logging with request ids, `/health`, `/ready` and graceful shutdown on SIGINT and SIGTERM. 21 new unit tests and 2 integration tests. The server was also started against a real database, answered `/ready` and stopped on SIGTERM.
- Decisions: `tsx` runs the TypeScript sources, because Node's type stripping does not resolve the `.js` import specifiers used in the packages. A caller's request id is reused only if it matches a short safe pattern, so it cannot inject text into logs. The listen address defaults to localhost. Readiness runs `SELECT 1` with a time limit and hides the reason from the response.
- Follow-ups: readiness does not check for pending migrations. Error responses are still Fastify's defaults (S12). The production build and start command are S40. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(api): add Fastify skeleton with config, health checks and graceful shutdown`; plus a docs commit with the architecture, README and tracker updates.

### S10: Balances and trial balance (2027-01-01)

- Done: `BalanceQueries` in `packages/db` with `accountBalance` (optionally for one party) and `trialBalance` (per currency, with debit and credit totals). `listByAccount` entries now carry `balanceAfter`. 9 new integration tests (89 in total), including a fast-check property that runs random credits, payments, reversals and corrections against PostgreSQL, checks the trial balance after every step and compares all balances with an in-memory model.
- Decisions: balances are summed from the postings on every read, never stored, so they cannot drift. Running balances follow recording order, which matches the history paging. A party balance is asked for on a named account, because parties are not accounts. `accountBalance` is in the shop's currency; the trial balance shows every currency and never adds two together.
- Follow-ups: the posting currency is still not required to match the shop currency (noted in S7), so a stray currency shows in the trial balance but not in `accountBalance`. Each history page now sums all earlier postings; review in S39. No date-bounded balances yet (S19, S31). Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(db): add account balances, running balances and a trial balance`; plus a docs commit with the architecture, README and tracker updates.

### S9: Reversals and corrections (2026-12-17)

- Done: `reverseTransaction` in `packages/ledger` (mirror image, refuses to reverse a reversal). Migration `1796212805000_reversal-mirror-trigger.sql` with a deferred trigger that requires a reversal's postings to be the exact negation of the original's, as multisets, and rejects reversals of reversals. `LedgerRepository.reverse`, `correct` (reversal plus replacement in one database transaction) and `findReversal`, with new error codes `INVALID_REVERSAL`, `INVALID_CORRECTION` and `TRANSACTION_NOT_FOUND`. ADR 0004 on immutability and corrections. 8 new unit tests (117 in total) and 15 new integration tests (80 in total). The trigger tests write reversals by hand in SQL, bypassing the repository. I broke the multiset comparison, the reversal-of-reversal check and the atomicity of `correct` in turn and confirmed that a test fails each time; the first of these needed a stronger test before it was caught.
- Decisions: the database checks that a reversal mirrors its original, not only the application, so a buggy or hostile writer cannot cancel the wrong amount. The comparison uses `numeric` so negating the smallest 64-bit amount cannot overflow. Reversals cannot be reversed, since that would silently re-apply the mistake; the way to redo something is a new transaction. `reverse` and `correct` return the stored form (re-read after writing), because posting order is not stored and callers should hold exactly what later reads return. The reversal carries the date of the correction, never the original's date. The S4 fixture that posts a reversal now flips the signs, as the new trigger requires.
- CI: the integration job failed twice with Docker Hub HTTP 429 while pulling the PostgreSQL image, before any test ran, so the service container now uses the official image from the AWS public mirror.
- Follow-ups: a replacement is not linked to the transaction it replaces; a `corrects_id` column can be added if the UI needs it. Staff permissions for reversal come with S15. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(ledger): build reversals as the exact mirror of a transaction`; `feat(db): require reversals to mirror their original and add reverse and correct`; plus a docs commit with ADR 0004, the architecture, README and tracker updates.

### S8: Ledger repository (2026-12-10)

- Done: in `packages/db`, Kysely table types for schema v1 (`schema.ts`) and `LedgerRepository` with `post`, `get` and `listByAccount`, plus `createKysely` and a typed `RepositoryError`. `post` is atomic and maps taken ids, unknown or foreign-shop references and double reversals to error codes. `get` rebuilds through `buildTransaction`. `listByAccount` pages newest first with a keyset cursor and an optional party filter. 20 new integration tests, 65 in total against PostgreSQL 16. I broke the cursor direction, the date cast, the shop filter and the next-page check in turn and confirmed that a test fails each time.
- Decisions: the repository lives in `packages/db` and depends on `@khata/ledger`, which stays free of I/O. Reads go back through the domain builder, so corrupted rows fail loudly instead of leaking out. `amount_minor` is typed as a string and dates are cast to text in SQL, so no `bigint` becomes a float and no date moves with the server time zone. Cursors are the last posting id, validated as a UUID, and callers treat them as opaque. Postings are returned debits first, since the posting order is not stored. Page size defaults to 50 with a maximum of 200.
- Follow-ups: keyset paging on posting id assumes commit order matches id order, which is not guaranteed under concurrent writers; sync (S23) uses server sequence numbers instead. A transaction id that exists in another shop reports `TRANSACTION_EXISTS`, which hints at its existence; S14 revisits this with Row-Level Security. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(db): add Kysely ledger repository with atomic posting and paged account history`; plus a docs commit with the architecture, README and tracker updates.

### S7: Database-level balance enforcement (2026-12-10)

- Done: migration `1796212804000_ledger-integrity-triggers.sql`. A deferred constraint trigger checks at COMMIT that each transaction has at least two postings, one currency and a zero sum. Triggers reject UPDATE and DELETE on `transactions` and `postings` and TRUNCATE on `postings`. A guard rejects postings added to a transaction that was committed earlier. New `integrity.integration.test.ts` with 19 tests that attack each rule directly in SQL. The S4 tests moved to shared fixtures (`packages/db/src/fixtures.ts`) that post balanced transactions. 45 integration tests now pass against PostgreSQL 16.
- Decisions: the balance check is a deferred trigger on `transactions` only, since the guard guarantees all postings arrive in the same database transaction. That guard exists because a later balanced pair of postings would pass the zero-sum check and still rewrite history. It relies on `created_at` being forced to `now()` by a trigger. The sum is a `numeric` so two postings of the maximum `bigint` cannot overflow it. Immutability errors use SQLSTATE `23001` and balance errors `23514`. A separate TRUNCATE trigger on `transactions` was left out because the foreign key and the postings trigger already stop it, and the tests could not prove it separately. I disabled each remaining trigger in turn and confirmed that tests fail without it.
- Follow-ups: the triggers bind superusers too, but a superuser can still disable them, so S14 must run the application as a role that is not the table owner. The ADR on immutability and corrections planned for S9 should cover this trigger design. The posting currency is not yet required to match the shop currency. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(db): enforce balance and immutability with triggers`; plus a docs commit with the architecture, README and tracker updates.

### S6: Transaction and posting domain model (2026-12-07)

- Done: `packages/ledger` gets `buildTransaction`, the `Transaction` and `Posting` types, the transaction kinds, and `debit` and `credit` helpers. Validation covers at least two postings, no zero amounts, a single currency, a zero sum, a real calendar date, a memo of at most 500 characters, and the rule that only reversals carry a `reversesId` (never their own id). Unit tests plus fast-check properties: balanced input is always accepted, nudging any amount is always rejected as unbalanced, and posting order does not matter. Unit tests went from 82 to 109.
- Decisions: the constants and rules mirror the S4 check constraints, so the domain and the database cannot disagree. A built `Transaction` is deeply frozen and only `buildTransaction` creates one, so holding one proves it was validated. `occurredOn` stays a `YYYY-MM-DD` string, the shop's own calendar day, because converting to an instant would move it across midnight. Callers pass plain strings for ids and the builder parses them. `credit` takes a positive amount and stores it negated, which keeps the sign convention in one place. Mixed currencies fail with `CURRENCY_MISMATCH` even when each currency nets to zero. Whether the accounts and parties exist, or belong to one shop, is a database and repository concern (S8, S14).
- Follow-ups: none. Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `feat(ledger): validate balanced, single-currency transactions in the domain layer`; plus a docs commit with the README and tracker updates.

### S5: Money and core value types (2026-12-06)

- Done: in `packages/ledger`, an immutable `Money` value (add, subtract, negate, compare, sum, JSON round trip), `formatMoney` for PKR, a typed `LedgerError` with stable codes, and branded `AccountId`, `TransactionId` and `PartyId` types with UUIDv7 parsers. Unit and fast-check property tests; the unit suite went from 2 tests to 82. CI on `main` was confirmed green for S4, including the database integration job.
- Decisions: `Money` is bounded to the database `bigint` range, so overflow fails in the domain. `Money.sum` checks the range only on the final total, so its result does not depend on order. `equals` throws across currencies, like `compare`, as ADR 0002 requires. The wire form is `{ amount, currency }` with canonical integer strings only. Formatting uses thousands grouping (`Rs 1,234,567.89`, not lakh grouping), is done on the integer without `Intl`, and rejects non-PKR currencies because their minor units may differ. Parsing what a shopkeeper types is left to the web client sessions.
- Follow-ups: Hamid still needs to run `npm run dev:db` and `npm run test:integration` once locally with Docker.
- Commits: `b0a58b8` feat(ledger): add currency-safe Money value type and PKR formatting; `03a8150` feat(ledger): add branded UUIDv7 types for account, transaction and party ids; plus a docs commit with the README and tracker updates.

### S4: Database schema v1 (2026-12-04)

- Done: plain SQL migrations in `db/migrations` for `uuid_generate_v7()`, `shops`, `users`, `accounts`, `parties`, `transactions` and `postings`, with check constraints, composite foreign keys that keep every row inside one shop, a unique partial index that blocks double reversal, and indexes for the planned queries. New `packages/db` with `migrate()` (node-pg-migrate), a CLI (`npm run db:migrate`, `db:migrate:down`) and the test harness `startTestDatabase()`. 26 integration tests that attack the constraints in SQL, check UUIDv7 format and ordering, and run the whole migration chain up, down and up again. CI gets a separate database integration job on a Postgres 16 service container. ADR 0003, architecture doc, ER diagram and README updated.
- Decisions: plain SQL migrations rather than a schema builder, because the integrity rules are the point of the project (ADR 0003). Tests split into unit (`npm test`, no database) and `*.integration.test.ts` (`npm run test:integration`) using Vitest projects. The harness uses Testcontainers by default and a throwaway database on `TEST_DATABASE_URL` when set; CI uses the second route. User emails are unique across shops and must be lower-case, since login happens before the shop is known. Transaction `kind` and account `type` are check-constrained text rather than enums, which are painful to change in migrations.
- Follow-ups: the Testcontainers path could not be run here because the Docker daemon is unavailable in the build workspace. The integration tests were run against a local PostgreSQL 16.15 through `TEST_DATABASE_URL` and the CI job uses the same route, but Hamid should run `npm run test:integration` once locally with Docker to confirm the Testcontainers path. `npm audit` (all dependencies) reports two moderate advisories in `glob` and `minimatch` under node-pg-migrate; CI audits production dependencies at the `high` level so it stays green. Revisit in S38. Confirm the new CI job is green on GitHub after this push. The balance and immutability triggers are S7 and Row-Level Security is S14, so the schema does not yet enforce zero-sum.
- Commits: `feat(db): add schema v1 migrations, runner and Postgres test harness`; `docs: add ADR 0003, update architecture and README, mark S4 complete`.

### S3: Architecture and domain model docs (2026-12-02)

- Done: `docs/architecture.md` with a component diagram, the double-entry model, the chart of accounts, transaction templates with a worked example, a Mermaid ER diagram of the planned schema, the tenancy model, online and offline data flow, and a list of system invariants. ADR 0001 (monorepo and stack) and ADR 0002 (money as integer minor units). README status and layout updated.
- Decisions: parties are not accounts. Receivables and Payables are control accounts and postings carry an optional `party_id`, which gives per-party running balances without a growing chart of accounts. Debits are positive and credits negative so the zero-sum rule is plain integer equality. `postings.shop_id` is duplicated from the transaction so RLS is a simple equality check, with composite foreign keys keeping everything in one shop. `transactions.reverses_id` is unique so double reversal is impossible in the database. Amounts cross the JSON boundary as integer strings, and `Money` will wrap `bigint` (settled in S5).
- Follow-ups: the ER diagram is a plan; S4 may adjust column details and should update the diagram if it does. Hamid still needs to run `npm run dev:db` once locally (Docker is not available in the build workspace). CI on `main` was confirmed green after S2.
- Commits: `docs: add architecture overview, ER diagram and ADRs 0001 and 0002`.

### S2: CI and local dev environment (2026-11-20)

- Done: GitHub Actions workflow (`.github/workflows/ci.yml`) with a check job (lint, format check, typecheck, tests on Node from `.nvmrc`) and an audit job. `docker-compose.yml` with Postgres 16 and a healthcheck. Scripts `dev:db`, `dev:db:stop`, `dev:db:reset`. CI and licence badges and a database quick start in the README. `DATABASE_URL` enabled in `.env.example`.
- Decisions: the audit job uses `npm audit --omit=dev --audit-level=high`, because the only open advisory (`picomatch` ReDoS) is in dev tooling and has no patched release; auditing dev dependencies would keep CI red for something that never ships. Workflow permissions are read-only and runs are cancelled when superseded. The database integration job is deferred to S4, when there are tests that need Postgres.
- Follow-ups: the Docker daemon is unavailable in the build workspace, so `npm run dev:db` was not run end to end here; the compose file passes `docker compose config`. Hamid should run it once locally. Confirm the first CI run is green on GitHub. Revisit full-tree audit in S38.
- Commits: `cb44352` ci: add GitHub Actions workflow and local Postgres via Docker Compose; plus a docs commit with the README and tracker updates.

### S1: Repo scaffold and tooling (2026-11-18)

- Done: npm workspaces monorepo (`apps/*`, `packages/*`), strict TypeScript base config, ESLint with the strict type-checked rules plus Prettier, Vitest with one root config, `.editorconfig`, `.gitignore`, `.nvmrc`, `.env.example`, MIT LICENSE, README with project vision. `packages/ledger` exists with the default currency constants and tests so the whole toolchain runs end to end. `npm run check` runs lint, format check, typecheck and tests.
- Decisions: pinned TypeScript 5 and ESLint 9 because typescript-eslint does not yet support TypeScript 7. Enabled `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` up front, since money and ledger code benefits from the extra strictness and retrofitting it later is painful. Tracker docs (`ROADMAP.md`, `PROGRESS.md`, `CONVENTIONS.md`) are in `.prettierignore` so they stay as written. Only `packages/ledger` was created; other workspaces are added by the sessions that need them rather than as empty folders.
- Follow-ups: `npm audit` reports a high-severity ReDoS in `picomatch` (dev tooling only, pulled in by Vitest and typescript-eslint) with no patched release available yet; revisit in S2 when CI adds the dependency audit, and again in S38. Revisit the TypeScript and ESLint pins when typescript-eslint supports newer majors.
- Commits: `d5ab917` docs: add roadmap, progress tracker and conventions; `1a4080e` chore: scaffold npm workspaces with strict TypeScript, ESLint, Prettier and Vitest; plus a final docs commit with the README and tracker updates.

## Open questions and blockers

_None._

## Roadmap changes

- 2026-12-06: renumbered the ADRs planned in S9, S15, S18 and S21 to 0004 to 0007, because 0003 was taken by the migrations decision in S4.

_Record any session that was split, merged, reordered or dropped, with the reason._
