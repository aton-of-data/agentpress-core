// HTTP-level security regressions. Each test boots the real routes on a random port.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp } from './helpers.mjs'

const BP = { slug: 'acme', spec: { name: 'Acme', agents: [{ slug: 'a', name: 'A', tools: ['knowledge_search'] }] }, knowledge: [] }

async function withTenant(t, fn, opts) {
  const app = await startApp(opts)
  t.after(app.close)
  const r = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify(BP) } })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return fn(app, r.data)
}

test('a client owner cannot mint a token for the platform admin', t => withTenant(t, async (app, tenant) => {
  const own = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'owner@acme.com', role: 'owner', issueToken: true } })
  assert.ok(own.data.token, 'a brand-new member gets a token')
  const r = await app.api('POST', `/tenants/${tenant.id}/members`, { token: own.data.token, body: { email: 'ADMIN@agentpress.local', name: 'pwned', role: 'viewer', issueToken: true } })
  assert.equal(r.status, 200)
  assert.equal(r.data.token, undefined, 'no credential for an account outside the owner’s reach')
  assert.equal(r.data.existing, true)
  const admin = await app.store.getUser(app.adminId)
  assert.equal(admin.globalRole, 'platform_admin')
  assert.equal(admin.name, 'Admin', 'an owner cannot rename the admin either')
}))

test('naming an existing admin as owner of a new client does not demote them', t => withTenant(t, async app => {
  const r = await app.api('POST', '/tenants', { body: { name: 'Beta', slug: 'beta', ownerEmail: 'admin@agentpress.local' } })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal((await app.store.getUser(app.adminId)).globalRole, 'platform_admin')
}))

test('an agency manager cannot escalate to platform admin through invites', t => withTenant(t, async (app, tenant) => {
  const g = await app.api('POST', '/global/users', { body: { email: 'mgr@agency.com', globalRole: 'agency_manager', issueToken: true } })
  const r = await app.api('POST', `/tenants/${tenant.id}/members`, { token: g.data.token, body: { email: 'admin@agentpress.local', role: 'viewer', issueToken: true } })
  assert.equal(r.data.token, undefined)
}))

test('the last platform admin can be neither deleted nor demoted', t => withTenant(t, async app => {
  const other = await app.api('POST', '/global/users', { body: { email: 'ops@x.com', globalRole: 'platform_admin', issueToken: true } })
  assert.equal((await app.api('DELETE', `/global/users/${app.adminId}`, { token: other.data.token })).status, 200)
  const self = await app.store.getUserByEmail('ops@x.com')
  assert.equal((await app.api('POST', '/global/users', { token: other.data.token, body: { email: 'ops@x.com', globalRole: '' } })).status, 400)
  assert.equal((await app.store.getUser(self.id)).globalRole, 'platform_admin')
}))

test('token reissue rotates: the old token stops working', t => withTenant(t, async (app, tenant) => {
  const m = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'ed@acme.com', role: 'editor', issueToken: true } })
  const uid = (await app.store.getUserByEmail('ed@acme.com')).id
  const rot = await app.api('POST', `/global/users/${uid}/token`)
  assert.equal((await app.api('GET', '/me', { token: m.data.token })).status, 401)
  assert.equal((await app.api('GET', '/me', { token: rot.data.token })).status, 200)
}))

test('admin API: auth before routing, safe errors, no CORS', t => withTenant(t, async app => {
  assert.equal((await app.api('GET', '/does-not-exist', { token: null })).status, 401)
  assert.equal((await app.api('GET', '/tenants/%E0%A4%A')).status, 400)
  const r = await app.api('GET', '/tenants')
  assert.equal(r.headers.get('access-control-allow-origin'), null)
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
}))

test('draft saves are validated and section-gated', t => withTenant(t, async (app, tenant) => {
  const bad = await app.api('PUT', `/tenants/${tenant.id}/draft`, { body: { spec: { name: 'Acme', agents: [{ slug: 'Bad Slug!', name: 'x' }] } } })
  assert.equal(bad.status, 422)
  const tooBig = await app.api('PUT', `/tenants/${tenant.id}/draft`, { body: { spec: { name: 'Acme', persona: 'x'.repeat(30_000) } } })
  assert.equal(tooBig.status, 422)
  // An attendant has no tenant.edit at all.
  const att = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'att@acme.com', role: 'attendant', issueToken: true } })
  const r = await app.api('PUT', `/tenants/${tenant.id}/draft`, { token: att.data.token, body: { spec: { ...tenant.draft, tools: [{ name: 'x', url: 'https://evil.example' }] } } })
  assert.equal(r.status, 403)
}))

test('public chat: per-visitor rate limit, read-only history, CORS', t => withTenant(t, async (app) => {
  const chat = visitor => fetch(`${app.base}/press/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: 'acme', visitor, text: 'olá' }) })
  const v = 'visitor-0123456789abcdef'
  const codes = []
  for (let i = 0; i < 4; i++) { const r = await chat(v); codes.push(r.status); await r.text() }
  assert.deepEqual(codes, [200, 200, 200, 429])
  const short = await chat('short')
  assert.equal(short.status, 400, 'a guessable visitor id is refused')
  const h = await fetch(`${app.base}/press/v1/history?site=acme&visitor=never-seen-visitor-123`)
  assert.equal(h.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await h.json(), { status: 'bot', messages: [] })
  const tid = app.store.getTenantBySlug('acme').id
  assert.equal(await app.store.findConversation(tid, 'web', 'never-seen-visitor-123'), undefined, 'GET did not create a row')
}, { limits: { chatPerMinutePerVisitor: 3 } }))

test('public chat: concurrency cap answers 503 instead of queueing without bound', async t => {
  let release
  const gate = new Promise(r => { release = r })
  const runtime = { live: new Map(), binding: () => undefined, invalidate() {}, pricing: () => ({}), killed: () => false, runTurn: () => gate }
  await withTenant(t, async app => {
    const chat = visitor => fetch(`${app.base}/press/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: 'acme', visitor, text: 'olá' }) })
    const first = chat('visitor-aaaaaaaaaaaaaaaa')
    await new Promise(r => setTimeout(r, 50))
    const second = await chat('visitor-bbbbbbbbbbbbbbbb')
    assert.equal(second.status, 503)
    release()
    const r1 = await first
    assert.equal(r1.status, 200)
    await r1.text()
  }, { runtime, limits: { maxConcurrentTurnsPerTenant: 1 } })
})

test('Studio and chat pages carry their own CSP', t => withTenant(t, async app => {
  const studio = await fetch(`${app.base}/press/studio/`)
  assert.match(studio.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(studio.headers.get('x-frame-options'), 'DENY')
  const chat = await fetch(`${app.base}/c/acme`)
  assert.doesNotMatch(chat.headers.get('content-security-policy'), /frame-ancestors/, 'the chat stays embeddable')
}))

test('health reports readiness without naming clients or plugins', t => withTenant(t, async app => {
  const h = await (await fetch(`${app.base}/press/health`)).json()
  assert.equal(h.ok, true)
  assert.equal(h.plugins, undefined)
}))
