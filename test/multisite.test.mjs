// Multisite: the network (rede) decides what exists and what is forced; each
// client decides inside that. Runs on PgStore.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp } from './helpers.mjs'
import { definePressPlugin } from '../packages/core/src/sdk.js'

const plugin = (id, extra = {}) => definePressPlugin({
  id, name: id.toUpperCase(), description: 'd', version: '1',
  settings: [{ key: 'tone', label: 'Tom', type: 'string', default: 'neutro' }, { key: 'key', label: 'Chave', type: 'secret' }],
  ...extra,
}).pressPlugin

async function boot(t) {
  const app = await startApp()
  t.after(app.close)
  app.registry.registerPlugin(plugin('extra'), { source: 'test' })
  app.registry.registerPlugin(plugin('starter', { defaultEnabled: true }), { source: 'test' })
  const mk = async slug => (await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug, spec: { name: slug, agents: [{ slug: 'a', name: 'A' }] } }) } })).data
  return { app, mk, view: async id => (await app.api('GET', `/tenants/${id}`)).data, find: (v, id) => v.plugins.find(p => p.id === id) }
}

test('changing a network default never changes existing clients; new clients get it', async t => {
  const { app, mk, view, find } = await boot(t)
  const old = await mk('old')
  assert.equal(find(await view(old.id), 'starter').enabled, true, 'default_on from the plugin author')
  assert.equal(find(await view(old.id), 'extra').enabled, false)

  assert.equal((await app.api('PUT', '/global/plugins/starter', { body: { mode: 'available' } })).status, 200)
  assert.equal((await app.api('PUT', '/global/plugins/extra', { body: { mode: 'default_on' } })).status, 200)
  const v = await view(old.id)
  assert.equal(find(v, 'starter').enabled, true, 'kept what it had')
  assert.equal(find(v, 'extra').enabled, false, 'kept what it had')

  const fresh = await mk('fresh')
  assert.equal(find(await view(fresh.id), 'starter').enabled, false)
  assert.equal(find(await view(fresh.id), 'extra').enabled, true)
})

test('required wins over the client: on everywhere, no switch, local deny ignored', async t => {
  const { app, mk, view, find } = await boot(t)
  const c = await mk('cliente')
  await app.api('PUT', `/tenants/${c.id}/policy`, { body: { policy: { deniedPlugins: ['extra'] } } })
  await app.api('PUT', '/global/plugins/extra', { body: { mode: 'required' } })
  const p = find(await view(c.id), 'extra')
  assert.equal(p.enabled, true)
  assert.equal(p.required, true)
  const off = await app.api('PUT', `/tenants/${c.id}/plugins/extra`, { body: { enabled: false } })
  assert.equal(off.status, 403)
  assert.match(off.data.error, /obrigatório/)

  // Leaving required does not switch it off in silence either.
  await app.api('PUT', '/global/plugins/extra', { body: { mode: 'available' } })
  assert.equal(app.registry.isEnabled(app.store.getTenant(c.id), 'extra', app.registry.policyFor({ ...app.store.getTenant(c.id), policy: {} })), true)
})

test('blocked hides the plugin from clients and refuses it', async t => {
  const { app, mk, view, find } = await boot(t)
  const c = await mk('cliente')
  await app.api('PUT', '/global/plugins/starter', { body: { mode: 'blocked' } })
  assert.equal(find(await view(c.id), 'starter'), undefined)
  assert.equal((await app.api('PUT', `/tenants/${c.id}/plugins/starter`, { body: { enabled: true } })).status, 403)
  const g = (await app.api('GET', '/global/plugins')).data.find(p => p.id === 'starter')
  assert.equal(g.mode, 'blocked')
  assert.equal(g.usage.enabled, 0)

  // The older two-state switch still works and maps onto the modes.
  await app.api('PUT', '/global/plugins/starter', { body: { allowed: true } })
  assert.equal(app.registry.networkMode('starter'), 'default_on')
})

test('a plugin listed in the old global deniedPlugins shows as blocked and unblocking clears it', async t => {
  const { app } = await boot(t)
  await app.api('PUT', '/global/policy', { body: { policy: { deniedPlugins: ['extra'] } } })
  assert.equal(app.registry.networkMode('extra'), 'blocked')
  await app.api('PUT', '/global/plugins/extra', { body: { mode: 'available' } })
  assert.equal(app.registry.networkMode('extra'), 'available')
  assert.deepEqual((await app.api('GET', '/global/policy')).data.deniedPlugins, [])
})

test('a setting locked by the network beats the client value and cannot be changed there', async t => {
  const { app, mk, view, find } = await boot(t)
  const c = await mk('cliente')
  await app.api('PUT', `/tenants/${c.id}/plugins/starter`, { body: { settings: { tone: 'informal' } } })
  assert.equal(app.registry.settingsFor(app.store.getTenant(c.id), 'starter').tone, 'informal')

  await app.api('PUT', '/global/plugins/starter', { body: { settings: { tone: 'formal' }, locked: ['tone', 'key'] } })
  assert.deepEqual(app.registry.lockedSettings('starter'), ['tone'], 'secrets cannot be locked')
  assert.equal(app.registry.settingsFor(app.store.getTenant(c.id), 'starter').tone, 'formal')
  const p = find(await view(c.id), 'starter')
  assert.equal(p.settingsSchema.find(f => f.key === 'tone').locked, true)
  assert.equal(p.settings.tone, 'formal')
  const r = await app.api('PUT', `/tenants/${c.id}/plugins/starter`, { body: { settings: { tone: 'gírias' } } })
  assert.equal(r.status, 403)

  // Unlocking gives the client its own value back.
  await app.api('PUT', '/global/plugins/starter', { body: { locked: [] } })
  assert.equal(app.registry.settingsFor(app.store.getTenant(c.id), 'starter').tone, 'informal')
})

test('rules: the network sets them for all, a client adds its own in the draft', async t => {
  const { app, mk, view } = await boot(t)
  const c = await mk('cliente')
  assert.equal((await app.api('PUT', '/global/rules', { body: { rules: ['Nunca peça senha.', '  '] } })).status, 200)
  assert.deepEqual((await view(c.id)).networkRules, ['Nunca peça senha.'])
  assert.equal((await app.api('PUT', '/global/rules', { body: { rules: 'texto' } })).status, 422)

  const draft = (await view(c.id)).draft
  assert.equal((await app.api('PUT', `/tenants/${c.id}/draft`, { body: { spec: { ...draft, rules: ['Valores em reais.'] } } })).status, 200)
  assert.deepEqual((await view(c.id)).draft.rules, ['Valores em reais.'])
  assert.equal((await app.api('PUT', `/tenants/${c.id}/draft`, { body: { spec: { ...draft, rules: [42] } } })).status, 422)

  // A client owner reads the network rules but cannot change them.
  const own = await app.api('POST', `/tenants/${c.id}/members`, { body: { email: 'o@c.com', role: 'owner', issueToken: true } })
  assert.equal((await app.api('PUT', '/global/rules', { token: own.data.token, body: { rules: [] } })).status, 403)
  assert.deepEqual((await app.api('GET', `/tenants/${c.id}`, { token: own.data.token })).data.networkRules, ['Nunca peça senha.'])
})
