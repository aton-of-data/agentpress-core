import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCheckin, checkinMode, checkinTarget, buildPayload, readAnswer, keyId } from '../packages/core/src/checkin.js'
import { readLicense } from '../packages/core/src/edition.js'
import { PLATFORM_VERSION } from '../packages/core/src/product.js'
import { isNewer } from '../packages/core/src/semver.js'
import { startApp } from './helpers.mjs'

const fakeKey = (kid, jti, extra) => `apl2.${Buffer.from(JSON.stringify({ kid, jti, extra })).toString('base64url')}.sig.sig`
const KEYS = ['v', 'instance', 'version', 'edition', 'keyId', 'licensee', 'features', 'ee', 'usage', 'limits', 'atCap', 'runtime', 'node', 'os']
const DAY = 86_400_000

/** A memory store with the members the module uses, shared by "replicas". */
const memStore = (tenants = []) => {
  const m = new Map()
  return { getSetting: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), setSetting: async (k, v) => { m.set(k, structuredClone(v)) }, listTenants: () => tenants, m }
}
const registryOf = (edition, plugins = []) => ({ edition, plugins: new Map(plugins.map(([id, source]) => [id, { source }])) })
const answer = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
const mk = (over = {}) => {
  const store = over.store ?? memStore()
  const calls = []
  const fetchFn = over.fetchFn ?? (async (url, init) => { calls.push({ url, init }); return answer({ latest: '9.9.9', url: 'https://example.test/r', notice: null })() })
  const c = createCheckin({ store, registry: over.registry ?? registryOf(readLicense(null)), env: over.env ?? {}, fetchFn, now: over.now ?? (() => 1_000_000_000_000), logger: over.logger })
  return { c, store, calls }
}

test('mode: env variants', () => {
  assert.equal(checkinMode({}), 'on')
  for (const v of ['off', 'OFF', '0', 'false']) assert.equal(checkinMode({ PRESS_TELEMETRY: v }), 'off', v)
  assert.equal(checkinMode({ DO_NOT_TRACK: '1' }), 'off')
  assert.equal(checkinMode({ NODE_TEST_CONTEXT: 'child-v8' }), 'off')
  assert.equal(checkinMode({ PRESS_TELEMETRY: 'print' }), 'print')
  assert.equal(checkinMode({ NODE_ENV: 'test' }), 'off')
  assert.equal(checkinMode(), 'off', 'process.env under the test runner')
})

test('payload has exactly the documented fields and no tenant or user strings', async () => {
  const tenants = [{ id: 't1', slug: 'acme-secret-slug', name: 'Acme Secret Name', draft: { agents: [{ slug: 'a', name: 'Agent Secret' }, { slug: 'b' }] } }]
  const store = memStore(tenants)
  const { c } = mk({ store, registry: registryOf(readLicense(null), [['kanban', 'builtin'], ['sso_x', 'ee']]) })
  const p = await c.payload()
  assert.deepEqual(Object.keys(p), KEYS)
  assert.equal(p.v, 1)
  assert.equal(p.version, PLATFORM_VERSION)
  assert.equal(p.edition, 'community')
  assert.equal(p.keyId, null)
  assert.equal(p.licensee, null)
  assert.deepEqual(p.usage, { projects: 1, agents: 2 })
  assert.deepEqual(p.limits, { projects: 3, agents: 10 })
  assert.equal(p.atCap, false)
  assert.deepEqual(p.ee, ['sso_x'])
  assert.match(p.instance, /^[0-9a-f-]{36}$/)
  assert.ok(['node', 'docker', 'vercel'].includes(p.runtime))
  const json = JSON.stringify(p)
  for (const s of ['Acme', 'acme-secret', 'Secret', 'example.test', 'localhost']) assert.ok(!json.includes(s), s)
})

test('atCap, keyId and licensee for an enterprise key', () => {
  const ed = { ...readLicense(null), edition: 'enterprise', licensee: 'Example Ltd', projects: 2, agents: null, features: ['sso'] }
  const p = buildPayload({ edition: ed, usage: { projects: 2, agents: 1 }, instance: 'i'.repeat(36), key: fakeKey('k1', 'J'.repeat(22)) })
  assert.equal(p.atCap, true)
  assert.equal(p.licensee, 'Example Ltd')
  assert.match(p.keyId, /^[0-9a-f]{16}$/)
  assert.equal(p.keyId, keyId(fakeKey('k1', 'J'.repeat(22), 'other')), 'only kid and jti count')
  assert.notEqual(p.keyId, keyId(fakeKey('k1', 'K'.repeat(22))))
  assert.equal(keyId('apl1.a.b'), null)
  assert.ok(!JSON.stringify(p).includes('SIGNATUREPART'))
  assert.equal(p.limits.agents, null)
  assert.equal(keyId('nope'), null)
})

test('sends once, stores instance, last and latest; the next day it sends again', async () => {
  let t = 1_000_000_000_000
  const { c, store, calls } = mk({ now: () => t })
  assert.equal(await c.tick(), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://agentpress.com.br/press/v1/checkin')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(Object.keys(JSON.parse(calls[0].init.body)), KEYS)
  assert.ok(store.m.get('checkin_instance'))
  assert.equal(store.m.get('checkin_last'), new Date(t).toISOString())
  assert.equal(store.m.get('checkin_latest').latest, '9.9.9')
  assert.equal(await c.tick(), false)
  t += DAY - 1000
  assert.equal(await c.tick(), false)
  t += 2000
  assert.equal(await c.tick(), true)
  assert.equal(calls.length, 2)
  assert.equal(JSON.parse(calls[1].init.body).instance, JSON.parse(calls[0].init.body).instance)
})

test('a restart (a second instance on the same settings) does not ping within 24 h', async () => {
  const store = memStore()
  const a = mk({ store })
  const b = mk({ store })
  await a.c.tick()
  assert.equal(await b.c.tick(), false)
  assert.equal(b.calls.length, 0)
})

test('off by env: nothing is sent or stored', async () => {
  for (const env of [{ PRESS_TELEMETRY: 'off' }, { PRESS_TELEMETRY: '0' }, { PRESS_TELEMETRY: 'false' }, { DO_NOT_TRACK: '1' }, { NODE_TEST_CONTEXT: '1' }]) {
    const { c, store, calls } = mk({ env })
    assert.equal(c.status().enabled, false)
    assert.equal(await c.tick(), false)
    c.start(); c.stop()
    assert.equal(calls.length, 0)
    assert.equal(store.m.size, 0)
  }
})

test('print mode logs the payload once and sends nothing', async () => {
  const lines = []
  const { c, calls } = mk({ env: { PRESS_TELEMETRY: 'print' }, logger: { info: (...a) => lines.push(a) } })
  await c.tick(); await c.tick()
  assert.equal(calls.length, 0)
  assert.equal(lines.length, 1)
  assert.equal(c.status().mode, 'print')
  assert.deepEqual(Object.keys(JSON.parse(lines[0][1])), KEYS)
})

test('first boot logs one disclosure line', async () => {
  const lines = []
  const { c } = mk({ logger: { info: (...a) => lines.push(a.join(' ')) } })
  await c.tick()
  assert.equal(lines.length, 1)
  assert.match(lines[0], /PRESS_TELEMETRY=off/)
  assert.match(lines[0], /docs\/telemetry\.md/)
})

test('bad answers are ignored; failures never throw', async () => {
  for (const body of ['not json', '[]', '{}', { latest: 'v1' }, { latest: '1.0' }, { latest: 7 }, null]) {
    const { c, store } = mk({ fetchFn: answer(body) })
    await c.tick()
    assert.equal(store.m.get('checkin_latest'), undefined, JSON.stringify(body))
  }
  await assert.doesNotReject(mk({ fetchFn: async () => { throw new Error('down') } }).c.tick())
  await assert.doesNotReject(mk({ fetchFn: answer({}, false) }).c.tick())
  assert.equal(readAnswer({ latest: '1.2.3', url: 'http://insecure.test/', notice: 'x'.repeat(999) }).url, null)
  assert.equal(readAnswer({ latest: '1.2.3', url: 'javascript:alert(1)' }).url, null)
  assert.equal(readAnswer({ latest: '1.2.3', url: 'https://example.test/' + 'a'.repeat(400) }).url, null)
  assert.equal(readAnswer({ latest: '1.2.3', notice: 'x'.repeat(999) }).notice.length, 300)
})

test('PRESS_CHECKIN_URL: https, or http to this machine only, never credentials; otherwise nothing is sent', async () => {
  for (const ok of ['https://own.example.test/checkin', 'http://localhost:8790/c', 'http://127.0.0.1/c', 'http://[::1]:9/c']) assert.ok(checkinTarget(ok), ok)
  for (const bad of ['http://own.example.test/checkin', 'https://user:pw@own.example.test/c', 'https://u@own.example.test/', 'ftp://own.example.test/', 'http://localhost.evil.test/', 'file:///etc/passwd', 'not a url', 'https://own.example.test/#x']) assert.equal(checkinTarget(bad), null, bad)
  const warns = []
  const bad = mk({ env: { PRESS_CHECKIN_URL: 'http://own.example.test/checkin' }, logger: { warn: (...a) => warns.push(a.join(' ')) } })
  assert.equal(bad.c.status().enabled, false)
  assert.equal(await bad.c.tick(), false)
  assert.equal(bad.calls.length, 0)
  assert.equal(bad.store.m.size, 0)
  assert.equal(warns.length, 1)
  assert.ok(!warns[0].includes('own.example.test'), 'the address is not logged')
  const own = mk({ env: { PRESS_CHECKIN_URL: 'https://own.example.test/checkin' } })
  await own.c.tick()
  assert.equal(own.calls[0].url, 'https://own.example.test/checkin')
  const blank = mk({ env: { PRESS_CHECKIN_URL: '  ' } })
  await blank.c.tick()
  assert.equal(blank.calls[0].url, 'https://agentpress.com.br/press/v1/checkin')
})

test('payload fields are sanitised: odd ids, long names and bad counts never pass', () => {
  const ed = { ...readLicense(null), edition: 'enterprise', licensee: 'L'.repeat(900), features: ['sso', '../etc/passwd', 'ok_1', 7] }
  const p = buildPayload({ edition: ed, usage: { projects: -1, agents: 1.5 }, instance: 'i'.repeat(36), key: 'a.b.c', ee: ['sso_oidc', 'C:\\secret dir', 'x'.repeat(80)] })
  assert.equal(p.licensee.length, 200)
  assert.deepEqual(p.features, ['sso', 'ok_1'])
  assert.deepEqual(p.ee, ['sso_oidc'])
  assert.deepEqual(p.usage, { projects: 0, agents: 0 })
  assert.match(p.version, /^\d+\.\d+\.\d+/)
  assert.deepEqual(Object.keys(p), KEYS)
})

test('status shows a newer version only', async () => {
  const { c } = mk()
  await c.tick()
  assert.deepEqual({ ...c.status(), last: undefined }, { enabled: true, mode: 'on', last: undefined, latest: '9.9.9', url: 'https://example.test/r', updateAvailable: true })
  const old = mk({ fetchFn: answer({ latest: '0.0.1' }) })
  await old.c.tick()
  assert.equal(old.c.status().updateAvailable, false)
  assert.ok(isNewer('1.10.0', '1.9.9'))
  assert.ok(!isNewer('1.2.0', '1.2.0'))
  assert.ok(!isNewer('bad', '1.0.0'))
})

test('GET /global/license/report needs policy.global.edit and matches the payload plus generatedAt', async t => {
  const app = await startApp()
  t.after(app.close)
  const tenant = (await app.api('POST', '/tenants', { body: { name: 'Report Tenant', slug: 'report-co' } })).data
  const editor = (await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'ed@example.test', role: 'editor', issueToken: true } })).data.token
  assert.equal((await app.api('GET', '/global/license/report', { token: editor })).status, 403)
  assert.equal((await app.api('GET', '/global/license/report', { token: null })).status, 401)
  const r = await app.api('GET', '/global/license/report')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-disposition'), /attachment; filename="agentpress-usage-\d{4}-\d{2}-\d{2}\.json"/)
  assert.deepEqual(Object.keys(r.data), [...KEYS, 'generatedAt'])
  assert.equal(r.data.usage.projects, 1)
  assert.ok(!JSON.stringify(r.data).includes('Report Tenant'))
  assert.ok(!JSON.stringify(r.data).includes('report-co'))
  assert.equal((await app.api('GET', '/global/license')).data.checkin.enabled, false)
})

test('GET /global/license carries the check-in state read-only', async t => {
  const { c } = mk()
  await c.tick()
  const app = await startApp({ checkin: c })
  t.after(app.close)
  const lic = (await app.api('GET', '/global/license')).data
  assert.equal(lic.checkin.latest, '9.9.9')
  assert.equal(lic.checkin.updateAvailable, true)
  assert.ok(!('notice' in lic.checkin))
})

test('public chat: branding shows by default; theme.hide_branding hides it only with white_label', async t => {
  const app = await startApp()
  t.after(app.close)
  const imp = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ format: 1, slug: 'brand-co', spec: { name: 'Brand', agents: [{ slug: 'a', name: 'A' }], theme: { hide_branding: true } } }) } })
  assert.equal(imp.status, 200, JSON.stringify(imp.data))
  const site = async () => (await (await fetch(`${app.base}/press/v1/site/brand-co`)).json()).branding
  const shown = b => b?.text === 'Feito com AgentPress' && b.url === 'https://agentpress.com.br/?utm_source=chat&utm_medium=powered_by'
  assert.ok(shown(await site()), 'no edition: shown')
  app.registry.edition = readLicense('')
  assert.ok(shown(await site()), 'Community: shown')
  app.registry.edition = { ...readLicense(''), edition: 'enterprise', features: ['white_label'] }
  assert.equal(await site(), null, 'Enterprise white_label with the key set: hidden')
  const other = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ format: 1, slug: 'plain-co', spec: { name: 'Plain', agents: [{ slug: 'a', name: 'A' }] } }) } })
  assert.equal(other.status, 200)
  assert.ok(shown((await (await fetch(`${app.base}/press/v1/site/plain-co`)).json()).branding), 'key not set: shown')
  const html = await (await fetch(`${app.base}/c/brand-co`)).text()
  assert.match(html, /<meta name="generator" content="AgentPress">/)
  assert.ok(!html.includes('__GENERATOR__'))
  const bad = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ format: 1, slug: 'bad-co', spec: { name: 'Bad', agents: [{ slug: 'a', name: 'A' }], theme: { hide_branding: 'yes' } } }) } })
  assert.equal(bad.status, 400)
  assert.match(JSON.stringify(bad.data), /hide_branding/)
})
