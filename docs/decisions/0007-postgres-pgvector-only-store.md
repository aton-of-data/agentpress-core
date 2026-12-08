# 0007. Postgres with pgvector as the only store

- Status: Accepted
- Date: 2026-12-07

## Context

The platform stores clients, drafts and releases, conversations, audit and telemetry, settings,
and knowledge chunks with embeddings. Several stores would mean several things to run, back up and
keep consistent. Multi-tenant isolation is easier to prove with one query layer.

## Decision

- Postgres is the only store. Vector search uses the `pgvector` extension, in the same database and
  the same query as the text search (`pgvector.js`, hybrid search in one query).
- The pool lives in `db.js` and is shared. Schema changes go through the
  [versioned migrations](0003-versioned-migrations-with-downgrade-guard.md).
- Tests run against the `press_test` database of a Postgres with pgvector
  (`pgvector/pgvector:pg17` in CI) and use a throwaway schema per test.
- Plugins never write SQL. They use `ctx.kv` and the SDK services.

## Consequences

- Operators run one database and one backup. Neon works for Vercel deployments
  ([deployment.md](../deployment.md)).
- The database needs the `vector` extension. A Postgres without it is not supported.
- Postgres outage affects everything. Telemetry is buffered in a bounded buffer and a long outage can
  lose telemetry rows ([stability.md](../stability.md#known-limits)).
- Very large knowledge bases are limited by what pgvector handles in one database. The project makes
  no claim about scale.

## Alternatives

- **A dedicated vector database** (Qdrant, Pinecone). Rejected: another service, another backup, and
  hybrid search in one query is simpler.
- **SQLite for small installs.** Rejected: two backends to test and keep equal.
- **Postgres for data, a search engine for text.** Rejected: more moving parts, no need shown.
