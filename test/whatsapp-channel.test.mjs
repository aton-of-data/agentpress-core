// Regressions for the policy, blueprint, HTTP tool, WhatsApp and step-cap hardening.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { exportBlueprint, importBlueprint } from '../packages/core/src/blueprints.js'
import whatsapp from '../plugins/channel_whatsapp/index.js'
import { fakeCtx, testStore } from './helpers.mjs'

const BP = { slug: 'acme', spec: { name: 'Acme', agents: [{ slug: 'a', name: 'A', tools: ['knowledge_search'] }] }, knowledge: [] }

// ── blueprints ───────────────────────────────────────────────────────────────

function registryWith(store, ...plugins) {
  const reg = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  for (const p of plugins) reg.registerPlugin(p.pressPlugin, { source: 'test' })
  return reg
}

test('import: plugin secrets never land in the spec, and a reimport keeps them', async t => {
  const { store: s, close } = await testStore()
  t.after(close)
  const reg = registryWith(s, whatsapp)
  const bp = { ...BP, spec: { ...BP.spec, plugins: { channel_whatsapp: { enabled: true, phone_number_id: '123', access_token: 'SECRET-TOKEN' } } } }
  const { tenant } = await importBlueprint(s, reg, bp)
  assert.equal(tenant.draft.plugins, undefined)
  assert.equal(tenant.published.plugins, undefined)
  assert.equal(s.getTenantPlugin(tenant.id, 'channel_whatsapp').settings.access_token, 'SECRET-TOKEN')

  const yaml = await exportBlueprint(s, reg, tenant.id)
  assert.doesNotMatch(yaml, /SECRET-TOKEN/)
  await importBlueprint(s, reg, yaml)
  const after = s.getTenantPlugin(tenant.id, 'channel_whatsapp').settings
  assert.equal(after.access_token, 'SECRET-TOKEN', 'export → import must not erase stored credentials')
  assert.equal(after.phone_number_id, '123')
})

// ── WhatsApp ─────────────────────────────────────────────────────────────────

async function startWhatsApp(t, { tryAcquireTurn } = {}) {
  const ctx = fakeCtx()
  const { store, close } = await testStore()
  t.after(close)
  const registry = new PluginRegistry(ctx, store, { binding: () => undefined })
  const turns = []
  ctx.press = {
    store, registry,
    registerPlugin: (def, opts) => registry.registerPlugin(def, opts),
    registerChannel: () => () => {},
    runTurn: async input => { turns.push(input); return { reply: '' } },
    tryAcquireTurn: tryAcquireTurn ?? (() => () => {}),
  }
  whatsapp.apply(ctx, {})
  await importBlueprint(store, registry, { ...BP, spec: { ...BP.spec, channels: { whatsapp: { enabled: true } } } })
  const route = ctx.routes.find(r => r.path === '/press/channels/whatsapp')
  const server = createServer((req, res) => route.handler(req, res))
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise(r => { server.closeAllConnections?.(); server.close(r) }))
  const base = `http://127.0.0.1:${server.address().port}/press/channels/whatsapp/acme`
  const post = (from = '5511999990000', id = Math.random().toString(36)) => fetch(base, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id, from, text: { body: 'oi' } }] } }] }] }),
  })
  return { post, turns }
}

test('WhatsApp: a full platform answers 503 so Meta redelivers', async t => {
  const { post, turns } = await startWhatsApp(t, { tryAcquireTurn: () => undefined })
  const r = await post()
  assert.equal(r.status, 503)
  assert.equal(r.headers.get('retry-after'), '5')
  assert.equal(turns.length, 0)
})

test('WhatsApp: webhooks per client and messages per sender are rate-limited', async t => {
  const { post, turns } = await startWhatsApp(t)
  const codes = []
  for (let i = 0; i < 12; i++) codes.push((await post()).status)
  assert.ok(codes.every(c => c === 200))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(turns.length, 10, 'one sender gets 10 turns a minute; the rest are dropped')
  for (let i = 0; i < 108; i++) await post(String(5511000000000 + i))
  const over = await post('5511888880000')
  assert.equal(over.status, 429)
  assert.ok(Number(over.headers.get('retry-after')) >= 1)
})
