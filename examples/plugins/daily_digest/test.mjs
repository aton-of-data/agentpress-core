import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin, { buildDigest, due, tick } from './index.js'

const NOW = Date.parse('2026-12-03T09:30:00Z')
const tenant = { id: 't1', slug: 'shop', name: 'Shop' }

/** A press stand-in with the few members the job uses. */
function fakePress({ enabled = true, settings = { webhook_url: 'https://hooks.example.com/x', hour_utc: 8 }, last } = {}) {
  const kv = new Map(last ? [['last_day', last]] : [])
  return {
    kv,
    store: {
      listTenants: () => [tenant],
      kvGet: async (_t, plugin, key) => { assert.equal(plugin, 'daily_digest'); return kv.get(key) },
      kvSet: async (_t, plugin, key, value) => { assert.equal(plugin, 'daily_digest'); kv.set(key, value) },
      usage: async () => ({ runs: '12', cost_usd: 0.123456 }),
      listLeads: async () => [{ created_at: '2026-12-03 07:00:00' }, { created_at: '2026-11-01 07:00:00' }],
    },
    registry: { isEnabled: () => enabled, settingsFor: () => settings },
  }
}
const okFetch = calls => () => async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: 204 }) }

test('the definition is valid and declares what it uses', () => {
  const def = plugin.pressPlugin
  assert.equal(def.id, 'daily_digest')
  assert.deepEqual(def.permissions, ['network:*', 'storage'])
  assert.equal(def.tools, undefined)
})

test('the digest counts the last 24 hours only', async () => {
  assert.deepEqual(await buildDigest(fakePress().store, tenant, NOW), { client: 'Shop', since: '2026-12-02 09:30:00', turns: 12, cost_usd: 0.1235, new_leads: 1 })
})

test('due: after the hour, once a day', () => {
  assert.equal(due(NOW, 8, undefined), true)
  assert.equal(due(NOW, 10, undefined), false)
  assert.equal(due(NOW, 8, '2026-12-03'), false)
  assert.equal(due(NOW, 8, '2026-12-02'), true)
})

test('tick posts once, then waits for tomorrow', async () => {
  const press = fakePress()
  const calls = []
  assert.deepEqual(await tick(press, { now: NOW, fetchFor: okFetch(calls) }), { sent: 1, failed: 0 })
  assert.deepEqual(await tick(press, { now: NOW + 60_000, fetchFor: okFetch(calls) }), { sent: 0, failed: 0 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://hooks.example.com/x')
  assert.equal(calls[0].body.new_leads, 1)
  assert.equal(press.kv.get('last_day'), '2026-12-03')
})

test('a failing webhook is retried on the next pass', async () => {
  const press = fakePress()
  const bad = () => async () => new Response('', { status: 500 })
  assert.deepEqual(await tick(press, { now: NOW, fetchFor: bad }), { sent: 0, failed: 1 })
  assert.equal(press.kv.has('last_day'), false)
  assert.deepEqual(await tick(press, { now: NOW + 60_000, fetchFor: okFetch([]) }), { sent: 1, failed: 0 })
})

test('a client without the plugin or without a URL is skipped', async () => {
  const calls = []
  assert.deepEqual(await tick(fakePress({ enabled: false }), { now: NOW, fetchFor: okFetch(calls) }), { sent: 0, failed: 0 })
  assert.deepEqual(await tick(fakePress({ settings: {} }), { now: NOW, fetchFor: okFetch(calls) }), { sent: 0, failed: 0 })
  assert.equal(calls.length, 0)
})
