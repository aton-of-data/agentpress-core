// Several replicas on one database: a cached write on one (a rollout halted, a
// setting, a plugin toggle) reaches the others over LISTEN/NOTIFY, and a lost
// listener resyncs everything when it comes back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { TEST_DATABASE_URL } from './helpers.mjs'

async function replicas(n = 2, opts = {}) {
  const { newPool } = await import('../packages/core/src/db.js')
  const { PgStore } = await import('../packages/core/src/pgstore.js')
  const schema = `t_${randomBytes(6).toString('hex')}`
  const admin = await newPool({ connectionString: TEST_DATABASE_URL, max: 1 })
  await admin.query(`CREATE SCHEMA ${schema}`)
  await admin.end()
  const pools = []
  const stores = []
  for (let i = 0; i < n; i++) {
    const pool = await newPool({ connectionString: TEST_DATABASE_URL, options: `-c search_path=${schema},public`, max: 3 })
    const store = new PgStore({ pool, listen: true, ...opts })
    await store.init()
    pools.push(pool)
    stores.push(store)
  }
  return {
    stores,
    close: async () => {
      for (const s of stores) { await s.close(); await s.auditQueue }
      await pools[0].query(`DROP SCHEMA ${schema} CASCADE`)
      for (const p of pools) await p.end()
    },
  }
}

/** Wait until `fn()` is truthy (a notification is asynchronous). */
async function until(fn, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 20)) }
  return false
}

test('replicas: rollout, settings and plugin rows follow writes on another replica', async t => {
  const { stores: [a, b], close } = await replicas(2)
  t.after(close)
  const events = []
  b.onChange(e => events.push(e))

  const tenant = await a.createTenant({ slug: 'rep', name: 'Rep', spec: { name: 'Rep', theme: { welcome: 'V1' } } })
  assert.ok(await until(() => b.getTenant(tenant.id)), 'a client created on A appears on B')

  await a.publish(tenant.id, { note: 'v1', by: 'x' })
  await a.updateDraft(tenant.id, { name: 'Rep', theme: { welcome: 'V2' } })
  const v2 = await a.submitRelease(tenant.id, { status: 'approved', by: 'x' })
  await a.setRollout(tenant.id, { stable: 1, alpha: { version: v2, percent: 30 } })
  assert.ok(await until(() => b.getTenant(tenant.id).rollout.alpha?.percent === 30), 'B serves the canary A opened')
  assert.ok(events.some(e => e.kind === 'tenant' && e.tenantId === tenant.id), 'B tells the runtime to drop old sessions')

  await a.setRollout(tenant.id, { stable: 1 })
  assert.ok(await until(() => !b.getTenant(tenant.id).rollout.alpha), 'halting on A stops the canary on B')

  await a.setSetting('global_policy', { monthlyBudgetUsd: 7 })
  assert.ok(await until(() => b.getSetting('global_policy', {}).monthlyBudgetUsd === 7))
  await a.setTenantPlugin(tenant.id, 'greeting', { enabled: true, settings: { hi: 1 } })
  assert.ok(await until(() => b.getTenantPlugin(tenant.id, 'greeting')?.enabled === true))
  await a.setPluginGlobal('greeting', { allowed: false })
  assert.ok(await until(() => b.getPluginGlobal('greeting').allowed === false))

  const before = events.length
  await b.updateDraft(tenant.id, { name: 'Rep', theme: { welcome: 'V3' } })
  await new Promise(r => setTimeout(r, 150))
  assert.equal(events.length, before, 'a replica ignores its own notices')
  assert.ok(await until(() => a.getTenant(tenant.id).draft.theme.welcome === 'V3'), 'and the other way round')

  await a.deleteTenant(tenant.id)
  assert.ok(await until(() => !b.getTenant(tenant.id) && !b.getTenantPlugin(tenant.id, 'greeting')), 'a deleted client disappears everywhere')
  assert.equal(b.syncStatus().connected, true)
})

test('replicas: a listener that drops reconnects and resyncs what it missed', async t => {
  const { stores: [a, b], close } = await replicas(2)
  t.after(close)
  const tenant = await a.createTenant({ slug: 'drop', name: 'Drop', spec: { name: 'Drop' } })
  assert.ok(await until(() => b.getTenant(tenant.id)))
  const resyncs = []
  b.onChange(e => { if (e.kind === 'resync') resyncs.push(e.reason) })
  // Kill B's listener connection from the server side, then write while it is gone.
  const pid = (await b.sync.client.query('SELECT pg_backend_pid() AS p')).rows[0].p
  await a.pool.query('SELECT pg_terminate_backend($1)', [pid])
  await a.setTenantStatus(tenant.id, 'paused')
  assert.ok(await until(() => b.getTenant(tenant.id).status === 'paused', 6000), 'the change made while B was deaf arrives after it reconnects')
  assert.ok(resyncs.includes('reconnect'))
  assert.ok(await until(() => b.syncStatus().connected))
})

test('replicas: stores in other schemas ignore the notices', async t => {
  const one = await replicas(1)
  const two = await replicas(1)
  t.after(async () => { await one.close(); await two.close() })
  const seen = []
  two.stores[0].onChange(e => seen.push(e))
  await one.stores[0].setSetting('x', 1)
  await new Promise(r => setTimeout(r, 200))
  assert.deepEqual(seen, [])
  assert.equal(two.stores[0].getSetting('x'), undefined)
})

test('replicas: a deaf instance catches up at its next request, and does not publish the same thing twice', async t => {
  const { stores: [a, b], close } = await replicas(2, { listen: false })
  t.after(close)
  const resyncs = []
  b.onChange(e => resyncs.push(e.kind))
  const tenant = await a.createTenant({ slug: 'deaf', name: 'Deaf', spec: { name: 'Deaf' } })
  assert.equal(b.getTenant(tenant.id), undefined)
  await b.fresh()
  assert.equal(b.getTenant(tenant.id).slug, 'deaf')
  await a.publish(tenant.id, { note: 'v1', by: 'x' })
  assert.equal(b.getTenant(tenant.id).publishedVersion, 0)
  await Promise.all([b.fresh(), b.fresh(), b.fresh()])
  assert.equal(b.getTenant(tenant.id).publishedVersion, 1)

  // Nothing changed, or only its own writes: no reload, so live sessions are kept.
  const before = resyncs.length
  await b.setSetting('x', 1)
  await b.fresh()
  assert.equal(resyncs.length, before)
  // Both wrote: each ends with both.
  await a.setSetting('y', 2)
  await b.setSetting('z', 3)
  await Promise.all([a.fresh(), b.fresh()])
  for (const s of [a, b]) assert.deepEqual([s.getSetting('x'), s.getSetting('y'), s.getSetting('z')], [1, 2, 3])
})
