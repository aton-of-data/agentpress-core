// Studio sign-in through a plugin that declares `signIn`: the core's flow over HTTP, with a fake provider.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { definePressPlugin } from '../packages/core/src/sdk.js'
import { readLicense } from '../packages/core/src/edition.js'
import { startSignIn } from '../packages/core/src/signin.js'
import { startApp } from './helpers.mjs'

const BROWSER = 'b'.repeat(32)
const OTHER_BROWSER = 'c'.repeat(32)
const FEATURE = 'fake_sso'
/** The sign-in routes are public (no token), under /press/v1. */
const pub = async (app, method, path, body) => {
  const res = await fetch(`${app.base}/press/v1${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
const enterprise = { ...readLicense(''), edition: 'enterprise', features: [FEATURE] }

/** A provider stand-in: authorizeUrl hands back the state it was given, identify answers with `answer.email`. */
function fakePlugin(answer) {
  const seen = []
  const def = definePressPlugin({
    id: 'fake_sso', name: 'Fake SSO', description: 'x', version: '1.0.0', feature: FEATURE,
    settings: [{ key: 'issuer', label: 'Issuer', type: 'string', scope: 'global' }],
    signIn: {
      label: 'Fake',
      ready: s => !!s.issuer,
      async authorizeUrl({ state, nonce, codeChallenge, redirectUri }) {
        seen.push({ state, nonce, codeChallenge, redirectUri })
        return `https://idp.example.com/auth?state=${encodeURIComponent(state)}`
      },
      async identify({ code, nonce, codeVerifier, redirectUri }) {
        seen.push({ code, nonce, codeVerifier, redirectUri })
        if (code === 'bad') throw new Error('código recusado')
        return { email: answer.email, subject: 'sub-1' }
      },
    },
  }).pressPlugin
  return { def, seen }
}

async function setup(email = 'known@agentpress.test') {
  const app = await startApp()
  const answer = { email }
  const fake = fakePlugin(answer)
  app.registry.registerPlugin(fake.def, { source: 'test' })
  await app.store.setPluginGlobal('fake_sso', { settings: { issuer: 'https://idp.example.com' } })
  app.registry.edition = enterprise
  const start = async (browser = BROWSER) => {
    const r = await pub(app, 'POST', '/auth/sso/fake_sso/start', { browser })
    const state = r.status === 200 ? new URL(r.data.url).searchParams.get('state') : undefined
    return { ...r, state }
  }
  const finish = (state, browser = BROWSER, code = 'good') => pub(app, 'POST', '/auth/sso/finish', { code, state, browser })
  return { app, answer, fake, start, finish }
}

test('GET /auth/sso lists a method only when licensed, configured, not blocked', async () => {
  const { app } = await setup()
  try {
    const list = async () => (await pub(app, 'GET', '/auth/sso')).data.methods
    assert.deepEqual(await list(), [{ id: 'fake_sso', label: 'Fake' }])
    app.registry.edition = readLicense('')
    assert.deepEqual(await list(), [])
    app.registry.edition = enterprise
    await app.store.setPluginGlobal('fake_sso', { settings: {} })
    assert.deepEqual(await list(), [], 'not ready without settings')
    await app.store.setPluginGlobal('fake_sso', { settings: { issuer: 'https://idp.example.com' } })
    assert.equal((await list()).length, 1)
    await app.store.setPluginGlobal('fake_sso', { allowed: false })
    assert.deepEqual(await list(), [], 'blocked in network mode')
    const blocked = await pub(app, 'POST', '/auth/sso/fake_sso/start', { browser: BROWSER })
    assert.equal(blocked.status, 404)
  } finally { await app.close() }
})

test('start needs a valid browser secret and a licensed method', async () => {
  const { app, start, fake } = await setup()
  try {
    for (const bad of ['', 'short', 'x'.repeat(200), 'has space has space has space', null]) {
      assert.equal((await start(bad)).status, 400, String(bad))
    }
    const ok = await start()
    assert.equal(ok.status, 200)
    assert.match(ok.data.url, /^https:\/\//)
    assert.equal(fake.seen[0].redirectUri, 'http://test/press/sso/callback')
    assert.ok(fake.seen[0].nonce && fake.seen[0].codeChallenge)
    const unknown = await pub(app, 'POST', '/auth/sso/nope/start', { browser: BROWSER })
    assert.equal(unknown.status, 404)
    app.registry.edition = readLicense('')
    assert.equal((await start()).status, 404)
  } finally { await app.close() }
})

test('a known e-mail signs in and the token works', async () => {
  const { app, start, finish, fake } = await setup()
  try {
    const user = await app.store.upsertUser({ email: 'known@agentpress.test', name: 'Known', globalRole: 'platform_admin' })
    const { state } = await start()
    const done = await finish(state)
    assert.equal(done.status, 200)
    assert.equal(done.data.user.id, user)
    const me = await app.api('GET', '/me', { token: done.data.token })
    assert.equal(me.status, 200)
    assert.equal(me.data.user.email, 'known@agentpress.test')
    const id = fake.seen.at(-1)
    assert.equal(id.code, 'good')
    assert.equal(id.nonce, fake.seen[0].nonce, 'same nonce at start and finish')
    await app.store.auditQueue
    const audit = await app.store.listAudit(null, 20)
    const login = audit.find(a => a.action === 'auth.login')
    assert.equal(login.detail.method, 'sso')
  } finally { await app.close() }
})

test('an unknown e-mail is refused and audited; nobody is created', async () => {
  const { app, start, finish } = await setup('stranger@agentpress.test')
  try {
    const { state } = await start()
    const done = await finish(state)
    assert.equal(done.status, 403)
    await app.store.auditQueue
    const audit = await app.store.listAudit(null, 20)
    const row = audit.find(a => a.action === 'auth.sso_refused')
    assert.ok(row)
    assert.equal(row.detail.email, 'stranger@agentpress.test')
    assert.equal(row.detail.plugin, 'fake_sso')
    assert.equal(await app.store.getUserByEmail('stranger@agentpress.test'), undefined)
  } finally { await app.close() }
})

test('the browser secret binds the return to the browser that started it', async () => {
  const { app, start, finish } = await setup()
  try {
    await app.store.upsertUser({ email: 'known@agentpress.test', name: 'Known' })
    const { state } = await start()
    assert.equal((await finish(state, OTHER_BROWSER)).status, 403)
    assert.equal((await finish(state, 'short')).status, 403)
    assert.equal((await finish(state, null)).status, 403)
    assert.equal((await finish(state)).status, 200)
  } finally { await app.close() }
})

test('a tampered, truncated or foreign state is refused with 400', async () => {
  const { app, start, finish } = await setup()
  try {
    const { state } = await start()
    const [body, sig] = state.split('.')
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), p: 'other' })).toString('base64url')
    for (const bad of [`${forged}.${sig}`, `${body}.${sig.slice(0, -2)}AA`, body, '', 'a.b', undefined]) {
      assert.equal((await finish(bad)).status, 400, String(bad))
    }
  } finally { await app.close() }
})

test('an expired state is refused', async () => {
  const { app, finish } = await setup()
  try {
    const old = Date.now() - 11 * 60_000
    const { url } = await startSignIn(app.registry, { pluginId: 'fake_sso', browser: BROWSER, publicUrl: 'http://test', now: old })
    const state = new URL(url).searchParams.get('state')
    const done = await finish(state)
    assert.equal(done.status, 400)
    assert.match(done.data.error ?? JSON.stringify(done.data), /demorou/)
  } finally { await app.close() }
})

test('the provider refusing the code, or finish after a licence ends, does not sign in', async () => {
  const { app, start, finish } = await setup()
  try {
    await app.store.upsertUser({ email: 'known@agentpress.test', name: 'Known' })
    const a = await start()
    assert.equal((await finish(a.state, BROWSER, 'bad')).status, 401)
    assert.equal((await finish(a.state, BROWSER, '')).status, 400)
    app.registry.edition = readLicense('')
    assert.equal((await finish(a.state)).status, 404)
  } finally { await app.close() }
})
