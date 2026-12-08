/**
 * Versioned schema migrations. Each one runs once, in order, inside the
 * transaction that `runMigrations` is given, under an advisory lock, and is
 * recorded in `press_schema_migrations`.
 *
 * Rules for a new migration: append it, never edit a released one, number it
 * one above the last, write it so a second run would not harm (`IF NOT EXISTS`,
 * guarded backfills), and test it.
 *
 * @module
 */

const NOW = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"

/** Held for the whole run so replicas booting together apply each migration once. */
export const MIGRATION_LOCK = 'press_schema_migrations'

/**
 * @typedef {(text: string, values?: any[]) => Promise<any[]>} Query rows of one statement, inside the open transaction.
 * @typedef {{ version: number, name: string, up: (q: Query, ctx: any) => Promise<void> }} Migration
 */

/**
 * The migrations, oldest first. `ctx.ddl` and `ctx.releases` are the schema
 * text and release-columns step the store owns: the baseline is today's schema.
 * @type {Migration[]}
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    async up(q, ctx) {
      await q(ctx.ddl)
      const has = await q("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'press_tenant_versions' AND column_name = 'status'")
      if (!has.length) await q(ctx.releases)
    },
  },
]

/** The highest version of a migration list (0 when empty). */
export function latestVersion(migrations = MIGRATIONS) {
  return migrations.reduce((m, x) => Math.max(m, x.version), 0)
}

/**
 * Apply the migrations the database has not seen. Call inside a transaction.
 * Throws when the database is ahead of this code.
 * @param {Query} q
 * @param {{ platformVersion?: string, lock?: string, migrations?: Migration[], ctx?: any }} [o]
 * @returns {Promise<{ applied: number[], version: number }>}
 */
export async function runMigrations(q, { platformVersion, lock = MIGRATION_LOCK, migrations = MIGRATIONS, ctx = {} } = {}) {
  const list = [...migrations].sort((a, b) => a.version - b.version)
  for (let i = 0; i < list.length; i++) {
    if (!Number.isInteger(list[i].version) || list[i].version < 1 || (i && list[i].version === list[i - 1].version)) {
      const why = `migrations: bad or duplicate version ${list[i].version}`
      throw new Error(why)
    }
  }
  await q('SELECT pg_advisory_xact_lock(hashtext($1))', [lock])
  await q(`CREATE TABLE IF NOT EXISTS press_schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT ${NOW}, platform_version TEXT)`)
  const current = Number((await q('SELECT COALESCE(MAX(version), 0) AS v FROM press_schema_migrations'))[0].v)
  const known = latestVersion(list)
  if (current > known) {
    const why = `database schema is at version ${current}, this platform knows up to ${known}: upgrade the platform, do not downgrade`
    throw new Error(why)
  }
  const applied = []
  for (const m of list) {
    if (m.version <= current) continue
    await m.up(q, ctx)
    await q('INSERT INTO press_schema_migrations (version, name, platform_version) VALUES ($1, $2, $3)', [m.version, m.name, platformVersion ?? null])
    applied.push(m.version)
  }
  return { applied, version: Math.max(current, known) }
}

/** The recorded schema version (0 before any migration ran). */
export async function readSchemaVersion(q) {
  const t = await q("SELECT to_regclass('press_schema_migrations') AS t")
  if (!t[0].t) return 0
  return Number((await q('SELECT COALESCE(MAX(version), 0) AS v FROM press_schema_migrations'))[0].v)
}
