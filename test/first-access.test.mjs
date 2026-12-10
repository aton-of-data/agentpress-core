// First access: the admin is created in Studio with a one-time setup code, not with env vars.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp } from './helpers.mjs'

const CODE = 'setup-code-0123456789abcdef'
const pub = (app, path, body) => fetch(`${app.base}/press/v1${path}`, {
  method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
}).then(async r => ({ status: r.status, data: await r.json() }))
const form = (over = {}) => ({ code: CODE, name: 'Ana Souza', email: 'Ana@Empresa.com', password: 'uma-senha-forte-1', ...over })
const withCode = async (value, fn) => {
  const before = process.env.PRESS_SETUP_CODE
  if (value === undefined) delete process.env.PRESS_SETUP_CODE; else process.env.PRESS_SETUP_CODE = value
  try { return await fn() } finally { if (before === undefined) delete process.env.PRESS_SETUP_CODE; else process.env.PRESS_SETUP_CODE = before }
}

test('first access: the code creates the admin, signs them in, and works exactly once', () => withCode(CODE, async () => {
  const app = await startApp()
  try {
    assert.deepEqual((await pub(app, '/auth/first-access')).data, { needsAdmin: true, codeConfigured: true })
    assert.equal((await pub(app, '/auth/first-access', form({ code: 'wrong-code-0123456789' }))).status, 403)
    assert.equal((await pub(app, '/auth/first-access', form({ code: '' }))).status, 403)
    assert.equal((await pub(app, '/auth/first-access', form({ password: 'short' }))).status, 400)
    assert.equal((await pub(app, '/auth/first-access', form({ email: 'not-an-email' }))).status, 400)
    assert.equal(app.store.getSetting('setup_done', null), null, 'refused attempts do not spend the code')

    const ok = await pub(app, '/auth/first-access', form())
    assert.equal(ok.status, 200)
    assert.equal(ok.data.user.email, 'ana@empresa.com')
    assert.equal(ok.data.user.globalRole, 'platform_admin')
    const me = await app.api('GET', '/me', { token: ok.data.token })
    assert.equal(me.status, 200)
    assert.equal(me.data.hasPassword, true)
    // and she can sign in again with the password she chose
    const login = await pub(app, '/auth/login', { email: 'ana@empresa.com', password: 'uma-senha-forte-1' })
    assert.equal(login.status, 200)

    assert.ok(app.store.getSetting('setup_done', null), 'recorded')
    assert.deepEqual((await pub(app, '/auth/first-access')).data, { needsAdmin: false, codeConfigured: true })
    assert.equal((await pub(app, '/auth/first-access', form({ email: 'eve@evil.com' }))).status, 409, 'the same code never works again')
    assert.equal(await app.store.getUserByEmail('eve@evil.com'), undefined)
    await app.store.auditQueue
    assert.match(JSON.stringify(await app.store.listAudit(null)), /auth\.first_access/)
  } finally { await app.close() }
}))

test('first access: two requests with the right code create one admin', () => withCode(CODE, async () => {
  const app = await startApp()
  try {
    const rs = await Promise.all([
      pub(app, '/auth/first-access', form({ email: 'a@empresa.com' })),
      pub(app, '/auth/first-access', form({ email: 'b@empresa.com' })),
    ])
    assert.deepEqual(rs.map(r => r.status).sort(), [200, 409])
  } finally { await app.close() }
}))

test('first access: refused once an admin already has a password', () => withCode(CODE, async () => {
  const app = await startApp()
  try {
    await app.store.setPasswordHash(app.adminId, 'scrypt$x')   // any stored hash: somebody can already sign in
    assert.deepEqual((await pub(app, '/auth/first-access')).data, { needsAdmin: false, codeConfigured: true })
    const r = await pub(app, '/auth/first-access', form())
    assert.equal(r.status, 409)
    assert.equal(await app.store.getUserByEmail('ana@empresa.com'), undefined)
    assert.equal(app.store.getSetting('setup_done', null), null)
  } finally { await app.close() }
}))

test('first access: closed without a code, or with one too short to be one', async () => {
  for (const value of [undefined, 'short']) {
    await withCode(value, async () => {
      const app = await startApp()
      try {
        assert.deepEqual((await pub(app, '/auth/first-access')).data, { needsAdmin: true, codeConfigured: false })
        assert.equal((await pub(app, '/auth/first-access', form({ code: value ?? '' }))).status, 409)
      } finally { await app.close() }
    })
  }
})
