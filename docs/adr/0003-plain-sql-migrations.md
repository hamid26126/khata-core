# 0003. Plain SQL migrations with node-pg-migrate

Status: accepted

## Context

The database is where the ledger's integrity rules live: check constraints, composite foreign keys, a unique index that blocks double reversal and, in later sessions, triggers and Row-Level Security policies. Those features are plain PostgreSQL. A schema builder that abstracts them away would hide the very things this project is meant to show, and would make some of them (deferred constraint triggers, partial unique indexes, policies) awkward or impossible to express.

## Decision

- Migrations are **plain `.sql` files** in `db/migrations`, named `<unix-ms-timestamp>_<name>.sql`, each with a `-- Up Migration` and a `-- Down Migration` section.
- They are applied by **node-pg-migrate**, wrapped by `migrate()` in `packages/db`. It records applied files in the `pgmigrations` table and takes an advisory lock, so two processes starting at once cannot apply the same migration twice.
- A migration that has been pushed is never edited. A change is a new migration.
- **UUIDv7** defaults come from a SQL function, `uuid_generate_v7()`, because PostgreSQL 16 has no built-in one. Clients on offline devices generate their own ids, so the function is only the default for rows created on the server.
- Integration tests run every migration against a real PostgreSQL 16 and attack the constraints directly in SQL. The harness (`startTestDatabase`) uses Testcontainers by default. When `TEST_DATABASE_URL` is set it creates a throwaway database on that server instead, which is what CI does with a service container and what works where Docker is unavailable.
- Unit tests (`npm test`) never touch a database. Integration tests are `*.integration.test.ts` and run with `npm run test:integration`.

## Consequences

- The schema reads as SQL that a reviewer can check against the architecture document without learning a builder API.
- Down migrations exist and are tested for the whole chain, which keeps local reset and rollback honest. They drop data and are for development, not production.
- node-pg-migrate pulls in a `glob` and `minimatch` version with two moderate advisories. They concern glob patterns in the migration directory, which are not user input, and CI audits at the `high` level. This is revisited with the full audit in S38.
- Kysely types for the schema are generated or written in S8, after the schema has settled.
