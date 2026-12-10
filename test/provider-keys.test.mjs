import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { seal, open, ProviderKeys, SETTING } from '../packages/core/src/provider-keys.js'
import { startApp, testStore } from './helpers.mjs'

const providers = createRequire(import.meta.url)('../packages/core/src/providers.cjs')
const { loadCatalog } = providers
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const SECRET = 'a-long-random-press-secret-value'
const KEY = 'sk-test-abcdef1234567890'
const mk = (store, env = {}, secret = SECRET) => new ProviderKeys({ store, secret, env, dotenv: () => ({}) })

test('seal/open: round trip, nothing readable at rest, bound to secret, name and bytes', () => {
  const s = seal(KEY, SECRET, 'DEEPSEEK_API_KEY')
  assert.match(s, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/)
  assert.ok(!s.includes(KEY) && !Buffer.from(s.split('.')[3], 'base64url').toString().includes('sk-test'))
  assert.equal(open(s, SECRET, 'DEEPSEEK_API_KEY'), KEY)
  assert.notEqual(seal(KEY, SECRET, 'X'), seal(KEY, SECRET, 'X'), 'a fresh IV each time')
  assert.throws(() => open(s, 'another-secret', 'DEEPSEEK_API_KEY'))
  assert.throws(() => open(s, SECRET, 'OPENAI_API_KEY'), 'moving a ciphertext to another provider fails')
  const [v, iv, tag, ct] = s.split('.')
  const flipped = Buffer.from(ct, 'base64url'); flipped[0] ^= 1
  assert.throws(() => open([v, iv, tag, flipped.toString('base64url')].join('.'), SECRET, 'DEEPSEEK_API_KEY'))
  assert.throws(() => open('garbage', SECRET))
  assert.throws(() => seal(KEY, '', 'X'), /PRESS_SECRET/)
})

test('provider keys: saved sealed, reported without the value, env wins, survives a cold start', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const keys = mk(store)
  assert.deepEqual(keys.status('DEEPSEEK_API_KEY'), { source: null, last4: '' })
  await keys.save('DEEPSEEK_API_KEY', ` ${KEY} `)
  assert.deepEqual(keys.status('DEEPSEEK_API_KEY'), { source: 'studio', last4: KEY.slice(-4) })
  const stored = store.getSetting(SETTING)
  assert.ok(!JSON.stringify(stored).includes(KEY), 'only the sealed form is stored')
  assert.equal(open(stored.DEEPSEEK_API_KEY, SECRET, 'DEEPSEEK_API_KEY'), KEY)

  // a new process (serverless cold start) reads it from the database
  const cold = mk(store)
  cold.reload()
  assert.equal(cold.value('DEEPSEEK_API_KEY'), KEY)
  // another PRESS_SECRET cannot read it, and says nothing is saved
  const other = mk(store, {}, 'a-different-secret-value-here')
  other.reload()
  assert.equal(other.status('DEEPSEEK_API_KEY').source, null)

  // the environment wins, and editing is refused
  const withEnv = mk(store, { DEEPSEEK_API_KEY: 'sk-from-env-0000' })
  withEnv.reload()
  assert.equal(withEnv.value('DEEPSEEK_API_KEY'), 'sk-from-env-0000')
  assert.deepEqual(withEnv.status('DEEPSEEK_API_KEY'), { source: 'env', last4: '0000' })
  assert.equal(withEnv.studioValue('DEEPSEEK_API_KEY'), undefined)
  await assert.rejects(withEnv.save('DEEPSEEK_API_KEY', 'sk-other-1234567890'), e => e.status === 409)
  assert.equal(withEnv.effectiveEnv().DEEPSEEK_API_KEY, 'sk-from-env-0000')

  // input and secret checks
  await assert.rejects(keys.save('OPENAI_API_KEY', 'short'), e => e.status === 422)
  await assert.rejects(keys.save('OPENAI_API_KEY', 'has a space inside 12345'), e => e.status === 422)
  await assert.rejects(mk(store, {}, '').save('OPENAI_API_KEY', KEY), /PRESS_SECRET/)

  await keys.remove('DEEPSEEK_API_KEY')
  assert.equal(keys.status('DEEPSEEK_API_KEY').source, null)
})

test('catalog: a provider becomes available after its key is saved in Studio, and goes back when removed', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const keys = mk(store)
  const avail = () => loadCatalog({ env: keys.effectiveEnv() }).available.map(m => m.provider)
  assert.deepEqual(avail(), [])
  await keys.save('ANTHROPIC_API_KEY', KEY)
  assert.deepEqual([...new Set(avail())], ['anthropic'])
  await keys.remove('ANTHROPIC_API_KEY')
  assert.deepEqual(avail(), [])
})

test('credentials service: the Studio key is served only when the service finds nothing', async t => {
  const { store, close } = await testStore()
  t.after(close)
  class Creds {
    constructor(found) { this.found = found }
    async resolve(ref) { return this.found[ref] ? { value: this.found[ref], source: 'env' } : undefined }
    async describe(ref) { return this.found[ref] ? { configured: true, source: 'env', writable: true } : { configured: false, writable: true } }
  }
  const svc = new Creds({ OPENAI_API_KEY: 'sk-service-env-1111' })
  const ctx = { get: n => (n === 'credentials' ? svc : undefined) }
  const keys = mk(store)
  await keys.save('OPENAI_API_KEY', KEY)
  await keys.save('DEEPSEEK_API_KEY', 'sk-ds-studio-22222222')
  assert.equal(keys.attach(ctx), 'credentials')
  assert.equal(keys.attach(ctx), 'credentials', 'idempotent')
  assert.equal((await svc.resolve('OPENAI_API_KEY')).value, 'sk-service-env-1111', 'what the service finds wins')
  assert.equal((await svc.resolve('DEEPSEEK_API_KEY')).value, 'sk-ds-studio-22222222')
  assert.deepEqual(await svc.describe('DEEPSEEK_API_KEY'), { configured: true, source: 'file', writable: false })
  assert.equal(await svc.resolve('GEMINI_API_KEY'), undefined)
  await keys.remove('DEEPSEEK_API_KEY')
  assert.equal(await svc.resolve('DEEPSEEK_API_KEY'), undefined)
})

test('without a credentials service the key goes into process env, never over a real value', async t => {
  const { store, close } = await testStore()
  t.after(close)
  const env = { OPENAI_API_KEY: 'sk-real-env-33333333' }
  const keys = mk(store, env)
  keys.logger = undefined
  await keys.save('DEEPSEEK_API_KEY', KEY)
  assert.equal(keys.attach({}), 'env')
  assert.equal(env.DEEPSEEK_API_KEY, KEY)
  assert.equal(env.OPENAI_API_KEY, 'sk-real-env-33333333')
  assert.equal(keys.status('DEEPSEEK_API_KEY').source, 'studio', 'an injected value is not mistaken for a real one')
  await keys.remove('DEEPSEEK_API_KEY')
  assert.equal(env.DEEPSEEK_API_KEY, undefined)
})

test('API: admins save and remove keys; the value never comes back; the audit has no value', async t => {
  const env = {}
  const { app, keys: k } = await startAppWithKeys(env)
  t.after(app.close)

  let r = await app.api('GET', '/global/provider-keys')
  assert.equal(r.status, 200)
  assert.equal(r.data.editable, true)
  const ds = r.data.providers.find(p => p.env === 'DEEPSEEK_API_KEY')
  assert.deepEqual([ds.source, ds.last4, ds.available], [null, '', false])

  r = await app.api('PUT', '/global/provider-keys/DEEPSEEK_API_KEY', { body: { key: KEY } })
  assert.equal(r.status, 200)
  assert.equal(r.data.source, 'studio')
  assert.equal(r.data.llmMode, 'online', 'the running process switches to online without a restart')
  assert.ok(!JSON.stringify(r.data).includes(KEY))
  r = await app.api('GET', '/global/provider-keys')
  assert.ok(!JSON.stringify(r.data).includes(KEY))
  assert.equal(r.data.providers.find(p => p.env === 'DEEPSEEK_API_KEY').last4, KEY.slice(-4))
  assert.equal((await app.api('GET', '/meta')).data.llmMode, 'online')
  assert.equal((await app.api('GET', '/meta')).data.providers.providers.find(p => p.id === 'deepseek').available, true)

  await app.store.auditQueue
  const audit = JSON.stringify(await app.store.listAudit(null))
  assert.match(audit, /provider_key\.set/)
  assert.ok(!audit.includes(KEY) && !audit.includes(KEY.slice(0, 12)), 'the audit never carries the key')

  // unknown names, wrong people
  assert.equal((await app.api('PUT', '/global/provider-keys/PATH', { body: { key: KEY } })).status, 404)
  assert.equal((await app.api('PUT', '/global/provider-keys/OPENAI_API_KEY', { body: { key: 'tiny' } })).status, 422)
  const viewer = await app.store.upsertUser({ email: 'aud@acme.com', name: 'Aud', globalRole: 'auditor' })
  const vt = await app.store.issueToken(viewer, 't')
  assert.equal((await app.api('PUT', '/global/provider-keys/OPENAI_API_KEY', { token: vt, body: { key: KEY } })).status, 403)
  assert.equal((await app.api('DELETE', '/global/provider-keys/DEEPSEEK_API_KEY', { token: vt })).status, 403)
  const seen = await app.api('GET', '/global/provider-keys', { token: vt })
  assert.equal(seen.data.editable, false)
  assert.equal(seen.data.providers.find(p => p.env === 'DEEPSEEK_API_KEY').last4, '', 'only editors see the last 4')

  // the environment wins and locks the field
  env.OPENAI_API_KEY = 'sk-openai-from-env-9999'
  r = await app.api('GET', '/global/provider-keys')
  assert.equal(r.data.providers.find(p => p.env === 'OPENAI_API_KEY').source, 'env')
  assert.equal((await app.api('PUT', '/global/provider-keys/OPENAI_API_KEY', { body: { key: KEY } })).status, 409)

  r = await app.api('DELETE', '/global/provider-keys/DEEPSEEK_API_KEY')
  assert.equal(r.status, 200)
  assert.equal(r.data.llmMode, 'online', 'the OPENAI key from the environment keeps it online')
  assert.equal(k.status('DEEPSEEK_API_KEY').source, null)
})

/** An app with the key manager and a live llm view wired the way index.js does. */
async function startAppWithKeys(env) {
  const state = { mode: 'offline', catalog: loadCatalog({ env: {} }) }
  let keys
  const refresh = () => {
    keys.reload()
    state.catalog = loadCatalog({ env: keys.effectiveEnv() })
    state.mode = state.catalog.available.length ? 'online' : 'offline'
  }
  const delegate = { get secret() { return keys.secret }, status: n => keys.status(n), save: (n, v) => keys.save(n, v), remove: n => keys.remove(n) }
  const app = await startApp({ http: { llm: { get mode() { return state.mode }, get catalog() { return state.catalog } }, onProviderKeys: refresh, providerKeys: delegate } })
  keys = mk(app.store, env)
  return { app, keys }
}

test('a provider turned off with enabled: false gets no route, even with a key (no key sent to it)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'press-prov-'))
  const file = join(dir, 'providers.yaml')
  writeFileSync(file, 'providers:\n  on: { apiKeyEnv: ON_KEY, baseURL: "https://on.example/v1", models: [{ id: on-m }] }\n  off: { enabled: false, apiKeyEnv: OFF_KEY, baseURL: "https://off.example/v1", models: [{ id: off-m }] }\n')
  const routes = providers.piAiProviders({ file, env: { ON_KEY: 'k-on-0123456789', OFF_KEY: 'k-off-0123456789' } })
  assert.ok(routes.on, 'an enabled provider keeps its route')
  assert.equal(routes.off, undefined, 'a disabled provider has no route, so its key can never be sent')
})
