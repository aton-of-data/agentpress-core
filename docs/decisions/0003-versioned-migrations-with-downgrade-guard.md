# 0003. Versioned migrations with a downgrade guard

- Status: Accepted
- Date: 2026-12-07

## Context

The schema used to be one block of `CREATE TABLE IF NOT EXISTS` text. That does not record which
version a database is at, cannot run a data backfill once, and lets an older platform start on a
database a newer one changed. Replicas that boot together must not apply the same change twice.

## Decision

`packages/core/src/migrations.js` holds an ordered list of migrations, each with a `version`, a
`name` and an `up(q, ctx)` function.

- `runMigrations` runs inside the caller's transaction, under a transaction-scoped advisory lock
  (`MIGRATION_LOCK`), so replicas apply each migration once.
- Each applied migration is recorded in `press_schema_migrations` with the platform version.
- Versions are unique integers from 1. A bad or duplicate version throws.
- If the recorded version is higher than the highest this code knows, the migration step throws. The
  process stays up and logs the error, `/press/health` reports `ready: false` and `bootFailed: true`,
  and nothing is served: "upgrade the platform, do not downgrade". This is the downgrade guard, and
  [stability.md](../stability.md#versions) states it as part of the contract.
- Rules for a new migration: append it, never edit a released one, number it one above the last,
  write it so a second run does no harm, and test it.
- Migration 1, `baseline`, is today's schema.

## Consequences

- Rolling back the platform after an upgrade needs a database restore, not just an older image.
  [RELEASING.md](../../RELEASING.md) says to back up before an upgrade that adds a migration.
- A released migration is permanent. A mistake is fixed by a later migration.
- There are no `down` migrations. This keeps each migration simple, and the guard prevents silent
  misuse.

## Alternatives

- **Keep `IF NOT EXISTS` only.** Rejected: no version, no one-time backfill, no downgrade protection.
- **An external migration tool** (a new runtime dependency, a second place for the schema).
  Rejected: the list is small and the project avoids new runtime dependencies without a reason.
- **`down` migrations.** Rejected: untested down paths give false confidence; restoring a backup is
  the honest rollback.
