/**
 * The ONE Postgres pool of the process, shared by every module that uses
 * Postgres (knowledge/pgvector, telemetry, …). Enabled by DATABASE_URL, or
 * POSTGRES_URL as Vercel / Neon set it; use the POOLED url there.
 *
 * Convention for tables: `press_` prefix, `CREATE … IF NOT EXISTS` run once
 * at first use by the module that owns them, a `tenant_id TEXT` column on
 * every client row, and every query filtering by it in the SQL.
 *
 * @module
 */

let pools = new Map()

/** @returns {string | undefined} */
export const databaseUrl = (env = process.env) => env.DATABASE_URL || env.POSTGRES_URL || undefined

/**
 * Memoised per connection string. `undefined` when no URL is configured.
 * @returns {Promise<import('pg').Pool | undefined>}
 */
export async function pgPoolFromEnv({ env = process.env, logger } = {}) {
  const url = databaseUrl(env)
  if (!url) return undefined
  let p = pools.get(url)
  if (!p) {
    p = import('pg').then(({ default: pg }) => {
      const pool = new pg.Pool({ connectionString: url, max: Number(env.PG_POOL_MAX) || 5, idleTimeoutMillis: 30_000 })
      pool.on('error', e => logger?.warn?.('press: postgres pool error: %s', e?.message ?? e))
      return pool
    })
    pools.set(url, p)
  }
  return p
}

/** Close every pool (process shutdown, tests). */
export async function closePools() {
  const all = [...pools.values()]
  pools = new Map()
  await Promise.all(all.map(p => p.then(pool => pool.end()).catch(() => {})))
}

/** A separate pool with its own options (tests use one per throwaway schema). */
export async function newPool(options) {
  const { default: pg } = await import('pg')
  return new pg.Pool(options)
}
