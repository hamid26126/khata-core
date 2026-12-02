# 0001. Monorepo and stack

Status: accepted

## Context

khata-core has a server, a browser client and logic that must behave identically in both places: money arithmetic, transaction validation and the sync protocol. The project is built and maintained by one developer, so low coordination overhead and fast feedback matter more than independent deployability.

## Decision

- **One repository using npm workspaces.** Applications live in `apps/` (`api`, `web`) and shared code in `packages/` (`ledger`, `sync-protocol`, `sync-client`). Workspaces need no extra tooling beyond npm.
- **TypeScript in strict mode on Node 22 LTS** everywhere, so the domain and sync logic is written once and shared between server and client. `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on from the start.
- **PostgreSQL 16** as the only datastore. The integrity rules that must never be broken (balanced transactions, immutability, tenant isolation) are enforced in the database with constraints, triggers and Row-Level Security, not only in application code.
- **Kysely with plain SQL migrations (node-pg-migrate).** Kysely gives typed queries without hiding SQL. Migrations stay hand-written SQL because triggers and RLS policies are not something an ORM schema can express well.
- **Fastify with Zod** for the API, so request validation, TypeScript types and the generated OpenAPI spec share one schema.
- **Vitest, fast-check and Testcontainers** for tests: unit tests, property tests for invariants such as the zero-sum rule, and integration tests against a real PostgreSQL.
- **React with Vite and Dexie (IndexedDB)** for the offline-first web client.

## Consequences

- Shared packages can be changed and tested together with their consumers in a single commit, and the lockfile has a single version of each dependency.
- Everything builds and tests from one `npm run check`, which is also what CI runs.
- The domain packages must stay free of I/O and framework imports so that they run unchanged in Node and in the browser. This is enforced by keeping them dependency-light and reviewing imports.
- Integration tests need Docker for Testcontainers. Environments without it can still run lint, typecheck and unit tests.
- A single repository means a single release cadence. If the API and client ever needed independent releases, the packages could be published separately without restructuring.
