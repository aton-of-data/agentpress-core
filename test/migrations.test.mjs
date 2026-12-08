// Versioned schema migrations against a real Postgres, in a throwaway schema.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testStore } from './helpers.mjs'
import { MIGRATIONS, runMigrations, latestVersion } from '../packages/core/src/migrations.js'
import { PgStore } from '../packages/core/src/pgstore.js'

/** One transaction on its own connection, as the store runs them. */
async function inTx(pool, fn) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const out = await fn(async (text, values = []) => (await c.query(text, values)).rows)
    await c.query('COMMIT')
    return out
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally { c.release() }
}
const recorded = pool => pool.query('SELECT version, name FROM press_schema_migrations ORDER BY version').then(r => r.rows)

test('schema migrations', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const pool = store.pool

  await t.test('a fresh database records every migration once', async () => {
    const rows = await recorded(pool)
    assert.deepEqual(rows.map(r => r.version), MIGRATIONS.map(m => m.version))
    assert.equal(rows[0].name, 'baseline')
    assert.equal(await store.schemaVersion(), latestVersion())
    const [row] = (await pool.query('SELECT applied_at, platform_version FROM press_schema_migrations WHERE version = 1')).rows
    assert.match(row.applied_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
    assert.ok(row.platform_version)
  })

  await t.test('booting again applies nothing new', async () => {
    const again = await new PgStore({ pool }).init()
    assert.equal((await recorded(pool)).length, MIGRATIONS.length)
    assert.equal(await again.schemaVersion(), latestVersion())
  })

  await t.test('an appended migration runs once and in order; concurrent runs do not double-apply', async () => {
    const order = []
    const extra = [
      ...MIGRATIONS,
      { version: 1000, name: 'second', up: async q => { order.push(1000); await q('CREATE TABLE press_mig_probe (n INTEGER)') } },
      { version: 1001, name: 'third', up: async q => { order.push(1001); await q('INSERT INTO press_mig_probe VALUES (1)') } },
    ]
    const results = await Promise.all([1, 2, 3].map(() => inTx(pool, q => runMigrations(q, { migrations: [...extra].reverse(), platformVersion: 'test' }))))
    assert.deepEqual(order, [1000, 1001])
    assert.equal(results.filter(r => r.applied.length).length, 1)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM press_mig_probe')).rows[0].n, 1)
    assert.deepEqual((await recorded(pool)).slice(-2).map(r => r.name), ['second', 'third'])
    assert.equal((await inTx(pool, q => runMigrations(q, { migrations: extra }))).applied.length, 0)
  })

  await t.test('a database ahead of this code refuses to start', async () => {
    await assert.rejects(
      new PgStore({ pool, migrations: MIGRATIONS }).init(),
      /database schema is at version 1001, this platform knows up to 1: upgrade the platform, do not downgrade/,
    )
  })

  await t.test('a failing migration rolls back and is not recorded', async () => {
    const bad = [...MIGRATIONS, { version: 2000, name: 'bad', up: async q => { await q('CREATE TABLE press_mig_bad (n INTEGER)'); throw new Error('boom') } }]
    await assert.rejects(inTx(pool, q => runMigrations(q, { migrations: bad })), /^Error: (database schema|boom)/)
    assert.equal((await pool.query("SELECT to_regclass('press_mig_bad') AS t")).rows[0].t, null)
  })
})
