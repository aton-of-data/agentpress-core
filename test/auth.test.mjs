// Studio sign-in with e-mail + password, session expiry, password changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { startApp } from './helpers.mjs'
import { hashPassword, verifyPassword, passwordProblem } from '../packages/core/src/password.js'

const login = (app, email, password) => fetch(`${app.base}/press/v1/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
}).then(async r => ({ status: r.status, data: await r.json() }))

test('password hashes verify, reject a wrong password and a malformed hash', async () => {
  const h = await hashPassword('correct horse battery')
  assert.match(h, /^scrypt\$/)
  assert.equal(await verifyPassword('correct horse battery', h), true)
  assert.equal(await verifyPassword('wrong horse battery', h), false)
  assert.equal(await verifyPassword('x', 'garbage'), false)
  assert.ok(passwordProblem('short'))
  assert.equal(passwordProblem('long enough pw'), undefined)
})

test('sign in with e-mail + password returns a working session token; wrong password does not', async t => {
  const app = await startApp()
  t.after(app.close)
  await app.store.setPasswordHash(app.adminId, await hashPassword('admin-password-1'))

  const bad = await login(app, 'admin@agentpress.local', 'nope-nope-nope')
  assert.equal(bad.status, 401)
  const unknown = await login(app, 'ghost@nowhere.com', 'admin-password-1')
  assert.equal(unknown.status, 401)
  assert.equal(unknown.data.error, bad.data.error, 'same answer for unknown account and wrong password')

  const ok = await login(app, 'ADMIN@agentpress.local ', 'admin-password-1')
  assert.equal(ok.status, 200, JSON.stringify(ok.data))
  assert.match(ok.data.token, /^ap_/)
  const me = await app.api('GET', '/me', { token: ok.data.token })
  assert.equal(me.status, 200)
  assert.equal(me.data.user.globalRole, 'platform_admin')
  assert.equal(me.data.hasPassword, true)

  // Logout revokes exactly this session.
  assert.equal((await app.api('POST', '/auth/logout', { token: ok.data.token })).status, 200)
  assert.equal((await app.api('GET', '/me', { token: ok.data.token })).status, 401)
  assert.equal((await app.api('GET', '/me')).status, 200, 'other tokens keep working')
})

test('an account without a password cannot sign in with one', async t => {
  const app = await startApp()
  t.after(app.close)
  const r = await login(app, 'admin@agentpress.local', '')
  assert.equal(r.status, 401)
})

test('sign-in is rate limited per account', async t => {
  const app = await startApp()
  t.after(app.close)
  let last
  for (let i = 0; i < 12; i++) last = await login(app, 'admin@agentpress.local', `guess-${i}-xxxxxx`)
  assert.equal(last.status, 429)
})

test('changing one\'s own password needs the current one; an admin can set another\'s', async t => {
  const app = await startApp()
  t.after(app.close)
  // First password: no current one needed.
  assert.equal((await app.api('POST', '/me/password', { body: { password: 'first-password-1' } })).status, 200)
  assert.equal((await app.api('POST', '/me/password', { body: { password: 'second-password-2' } })).status, 403)
  assert.equal((await app.api('POST', '/me/password', { body: { current: 'first-password-1', password: 'tiny' } })).status, 400)
  assert.equal((await app.api('POST', '/me/password', { body: { current: 'first-password-1', password: 'second-password-2' } })).status, 200)
  assert.equal((await login(app, 'admin@agentpress.local', 'second-password-2')).status, 200)

  const u = await app.api('POST', '/global/users', { body: { email: 'ops@acme.com', globalRole: 'auditor', issueToken: true } })
  const uid = (await app.store.getUserByEmail('ops@acme.com')).id
  assert.equal((await app.api('POST', `/global/users/${uid}/password`, { body: { password: 'ops-password-123' } })).status, 200)
  assert.equal((await app.api('GET', '/me', { token: u.data.token })).status, 401, 'their old sessions end')
  assert.equal((await login(app, 'ops@acme.com', 'ops-password-123')).status, 200)
  // A non-admin cannot set the admin's password.
  const ops = (await login(app, 'ops@acme.com', 'ops-password-123')).data.token
  assert.equal((await app.api('POST', `/global/users/${app.adminId}/password`, { token: ops, body: { password: 'hijacked-password' } })).status, 403)
})

test('an expired session token is refused', async t => {
  const app = await startApp()
  t.after(app.close)
  const token = await app.store.issueToken(app.adminId, 'login', { ttlDays: -1 })
  assert.equal((await app.api('GET', '/me', { token })).status, 401)
})

const pub = (app, path, body) => fetch(`${app.base}/press/v1${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(async r => ({ status: r.status, data: await r.json() }))

test('an invitation link lets a new person choose a password, once', async t => {
  const app = await startApp()
  t.after(app.close)
  const r = await app.api('POST', '/global/users', { body: { email: 'nova@acme.com', name: 'Nova', globalRole: 'auditor', issueInvite: true } })
  assert.equal(r.status, 200)
  assert.equal(r.data.token, undefined, 'no API token by default')
  assert.match(r.data.invitePath, /^\/press\/studio\/#\/convite\/inv_/)
  const token = r.data.invite
  const info = await pub(app, '/auth/invite', { token })
  assert.equal(info.status, 200)
  assert.deepEqual(info.data, { email: 'nova@acme.com', name: 'Nova' })
  assert.equal((await pub(app, '/auth/invite/accept', { token, password: 'short' })).status, 400)
  const ok = await pub(app, '/auth/invite/accept', { token, password: 'nova-password-1' })
  assert.equal(ok.status, 200)
  assert.equal((await app.api('GET', '/me', { token: ok.data.token })).data.user.email, 'nova@acme.com')
  assert.equal((await pub(app, '/auth/invite/accept', { token, password: 'other-password-2' })).status, 404, 'a link works once')
  assert.equal((await login(app, 'nova@acme.com', 'nova-password-1')).status, 200)
  assert.equal((await pub(app, '/auth/invite', { token: 'inv_' + 'x'.repeat(43) })).status, 404)
})

test('a new invite replaces the old one; a client owner cannot invite the platform admin', async t => {
  const app = await startApp()
  t.after(app.close)
  await app.api('POST', '/global/users', { body: { email: 'b@acme.com', globalRole: 'auditor' } })
  const uid = (await app.store.getUserByEmail('b@acme.com')).id
  const first = (await app.api('POST', `/global/users/${uid}/invite`)).data.invite
  const second = (await app.api('POST', `/global/users/${uid}/invite`)).data.invite
  assert.equal((await pub(app, '/auth/invite', { token: first })).status, 404)
  assert.equal((await pub(app, '/auth/invite', { token: second })).status, 200)
  // Expired links are refused.
  const { token: old } = await app.store.createInvite(uid, null, { ttlHours: -1 })
  assert.equal((await pub(app, '/auth/invite', { token: old })).status, 404)
  // Unauthenticated callers cannot mint invites.
  assert.equal((await fetch(`${app.base}/press/api/global/users/${uid}/invite`, { method: 'POST' })).status, 401)
})

test('failed sign-ins lock the account durably (across instances)', async t => {
  const app = await startApp()
  t.after(app.close)
  for (let i = 0; i < 20; i++) app.store.audit('anonymous', 'auth.login_failed', { detail: { email: 'admin@agentpress.local' } })
  await app.store.auditQueue
  const r = await login(app, 'admin@agentpress.local', 'whatever-password')
  assert.equal(r.status, 429)
})

test('Studio and landing send hardening headers', async t => {
  const app = await startApp()
  t.after(app.close)
  for (const path of ['/press/studio/', ...(existsSync(['apps', 'site'].join('/')) ? ['/'] : [])]) {
    const r = await fetch(`${app.base}${path}`)
    assert.equal(r.headers.get('x-frame-options'), 'DENY')
    assert.match(r.headers.get('content-security-policy'), /script-src 'self';/)
    assert.match(r.headers.get('content-security-policy'), /object-src 'none'/)
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
    assert.match(r.headers.get('strict-transport-security') ?? '', /max-age=/)
  }
  const studio = await fetch(`${app.base}/press/studio/`).then(r => r.text()) + await fetch(`${app.base}/press/studio/app.js`).then(r => r.text())
  assert.doesNotMatch(studio, /Entrar com (um )?token/, 'the sign-in screen offers no API-token login')
})
