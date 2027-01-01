# khata-core

[![CI](https://github.com/hamid26126/khata-core/actions/workflows/ci.yml/badge.svg)](https://github.com/hamid26126/khata-core/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An offline-first digital ledger (khata) for small shopkeepers.

## Why

Small shops in Pakistan run on credit. A shopkeeper gives udhaar to customers, takes payments later, buys stock from suppliers and pays expenses, and today most of that lives in a paper notebook. Paper is fragile, hard to total up and impossible to share. Mobile apps help, but shop connectivity is unreliable, so a ledger that only works online fails exactly when it is needed.

khata-core aims to be a ledger that stays correct and keeps working with no internet:

- **Correct**: double-entry accounting. Every transaction balances to exactly zero, enforced in the domain code and in the database.
- **Immutable**: posted entries are never edited or deleted. Mistakes are fixed with reversal entries, so the audit trail is complete.
- **Exact money**: integer paisa, never floating point.
- **Multi-tenant**: every shop's data is isolated with PostgreSQL Row-Level Security.
- **Offline-first**: devices record entries locally and sync safely when a connection is available.

## Status

Early development. So far there is the repository scaffold (workspaces, strict TypeScript, linting, formatting, tests), CI on GitHub Actions, a local Postgres 16 via Docker Compose, the design documentation (architecture, the double-entry model and three decision records) and database schema v1: plain SQL migrations for shops, users, accounts, parties, transactions and postings, with integration tests that attack the constraints against a real PostgreSQL. The domain package has its first value types: an exact, currency-safe `Money` over `bigint` with PKR formatting, and distinct UUIDv7 id types, covered by unit and property tests. It also validates transactions in the pure domain layer: `buildTransaction` checks that postings balance to zero, share one currency and follow the debit and credit sign convention. The database enforces the same rules with triggers: transactions must balance at commit, and posted rows can never be updated, deleted or added to. A Kysely repository posts transactions atomically, reads them back through the same domain rules and pages through an account's history. Mistakes are undone with reversals that the database checks are exact mirrors of the original, and a correction posts the reversal and its replacement together (see ADR 0004). Account and per-customer balances, running balances and a trial balance are derived from the postings, with a property test that runs random sequences of entries, reversals and corrections and checks the books after each step. The API is a skeleton: validated configuration, structured logs with request ids, health and readiness endpoints, graceful shutdown, Zod request validation, one error format for every failure and a generated OpenAPI document at `/openapi.json`. It has no ledger endpoints yet, and there is no client. See [docs/architecture.md](docs/architecture.md) for how it fits together, [ROADMAP.md](ROADMAP.md) for the plan and [PROGRESS.md](PROGRESS.md) for what has been done.

## Stack

TypeScript (strict) on Node 22, PostgreSQL 16, Fastify, Kysely, React with IndexedDB for the web client, Vitest and fast-check for tests. The full list is in [CONVENTIONS.md](CONVENTIONS.md).

## Quick start

Requires Node 22 or newer. Docker is only needed for the local database.

```bash
npm install
npm run check   # lint, format check, typecheck, tests
cp .env.example .env
npm run dev:db  # Postgres on localhost:5432 (user, password and database: khata)
export DATABASE_URL=postgres://khata:khata@localhost:5432/khata
npm run db:migrate
npm run dev:api # http://127.0.0.1:3000/ready
```

Useful scripts:

| Command                    | What it does                                                                  |
| -------------------------- | ----------------------------------------------------------------------------- |
| `npm run lint`             | ESLint with type-aware rules                                                  |
| `npm run format`           | Format everything with Prettier                                               |
| `npm run typecheck`        | TypeScript across all workspaces                                              |
| `npm test`                 | Unit tests (no database needed)                                               |
| `npm run test:integration` | Database tests: start Postgres via Testcontainers, or set `TEST_DATABASE_URL` |
| `npm run dev:api`          | Run the API and restart it on changes                                         |
| `npm run start:api`        | Run the API                                                                   |
| `npm run db:migrate`       | Apply pending migrations to `DATABASE_URL`                                    |
| `npm run db:migrate:down`  | Revert the latest migration                                                   |
| `npm run test:watch`       | Run tests in watch mode                                                       |

## Repository layout

```
apps/
  api/       Fastify HTTP API
packages/
  ledger/    Pure domain logic, no I/O
  db/        Migration runner, ledger repository, integration test harness
db/
  migrations/  Plain SQL migrations (schema and integrity rules)
docs/
  architecture.md  Components, double-entry model, tenancy, data model
  adr/             Architecture decision records
```

More packages appear as the roadmap progresses.

## License

[MIT](LICENSE)
