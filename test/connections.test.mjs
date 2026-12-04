// One-click plugin connections: state, OAuth exchange, storage, refresh, disconnect.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionToken, definePressPlugin } from '../packages/core/src/sdk.js'
import { disconnect, finishConnection, readConnectionState, startConnection } from '../packages/core/src/connections.js'
import { exportBlueprint } from '../packages/core/src/blueprints.js'
import { startApp } from './helpers.mjs'

const connection = {
  label: 'Acme', provider: 'acme', authorizeUrl: 'https://acme.test/auth', tokenUrl: 'https://acme.test/token', revokeUrl: 'https://acme.test/revoke',
  scopes: ['read'], account: async () => 'ana@acme.test',
}
const plugin = () => definePressPlugin({ id: 'acme', name: 'Acme', description: 'x', version: '1.0.0', defaultEnabled: true, connection }).pressPlugin
const res = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })

test('connect, use, refresh and disconnect an account', async () => {
  const app = await startApp()
  try {
    const { store, registry } = app
    const def = plugin()
    registry.registerPlugin(def, { source: 'test' })
    const tenant = await store.createTenant({ slug: 'conn', name: 'Conn', spec: { name: 'Conn', agents: [{ slug: 'a', name: 'A' }] } })
    const path = `/tenants/${tenant.id}/plugins/acme`
    const card = async () => (await app.api('GET', `/tenants/${tenant.id}`)).data.plugins.find(p => p.id === 'acme')

    // Without the platform's OAuth app the button is off and says why.
    assert.equal((await card()).connection.ready, false)
    assert.equal((await app.api('POST', `${path}/connect`)).status, 409)
    await app.api('PUT', '/global/plugins/acme', { body: { settings: { oauth_client_id: 'cid', oauth_client_secret: 'shh', oauth_refresh_token: 'planted' } } })
    assert.equal(store.getPluginGlobal('acme').settings.oauth_refresh_token, undefined)
    assert.equal((await card()).connection.ready, true)

    const started = await app.api('POST', `${path}/connect`)
    const url = new URL(started.data.url)
    assert.equal(url.origin + url.pathname, connection.authorizeUrl)
    assert.equal(url.searchParams.get('redirect_uri'), 'http://test/press/oauth/callback')
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    const state = url.searchParams.get('state')

    // The provider's redirect only hands the code to Studio.
    const back = await fetch(`${app.base}/press/oauth/callback?code=c/1&state=${state}`, { redirect: 'manual' })
    assert.equal(back.status, 302)
    assert.match(back.headers.get('location'), /^\/press\/studio\/#\/conectar\?code=c%2F1&state=/)

    const me = { id: app.adminId }
    assert.deepEqual(readConnectionState(state, me), { tenantId: tenant.id, pluginId: 'acme' })
    assert.throws(() => readConnectionState(state, { id: 'someone-else' }), e => e.status === 403)
    assert.throws(() => readConnectionState(`${state}x`, me), e => e.status === 400)
    assert.throws(() => readConnectionState(state, me, Date.now() + 11 * 60_000), e => e.status === 400)
    assert.equal((await app.api('POST', '/connections/finish', { body: { code: 'c', state: 'forged.sig' } })).status, 400)
    assert.equal((await app.api('POST', '/connections/finish', { token: 'none', body: { code: 'c', state } })).status, 401)

    const calls = []
    const provider = reply => async (u, init) => { calls.push([String(u), Object.fromEntries(new URLSearchParams(init.body))]); return reply }
    const args = { tenant, def, code: 'c/1', state, publicUrl: 'http://test' }
    await assert.rejects(finishConnection(registry, { ...args, fetchFn: provider(res({ access_token: 'a', refresh_token: 'r', scope: 'other' })) }), /permissão/)
    await finishConnection(registry, { ...args, fetchFn: provider(res({ access_token: 'a', refresh_token: 'r1', scope: 'read' })) })
    assert.equal(calls.at(-1)[1].code, 'c/1')
    assert.ok(calls.at(-1)[1].code_verifier)
    const view = await card()
    assert.deepEqual(view.connection, { label: 'Acme', connected: true, account: 'ana@acme.test', ready: true })
    assert.ok(!JSON.stringify(view).includes('r1'))
    assert.ok(!view.settingsSchema.some(f => f.key.startsWith('oauth_')))

    // A form cannot replace the account, and an export does not carry it.
    await app.api('PUT', path, { body: { settings: { oauth_refresh_token: 'planted' } } })
    assert.equal(store.getTenantPlugin(tenant.id, 'acme').settings.oauth_refresh_token, 'r1')
    const yaml = await exportBlueprint(store, registry, tenant.id, { knowledge: registry.knowledge })
    assert.ok(!/r1|ana@acme/.test(yaml))

    // Cached until it expires; a rotated refresh token is stored.
    const before = calls.length
    const fetchFn = provider(res({ access_token: 'fresh', refresh_token: 'r2', expires_in: 3600 }))
    assert.equal(await connectionToken(registry, tenant, 'acme', { fetchFn }), 'fresh')
    assert.equal(await connectionToken(registry, tenant, 'acme', { fetchFn }), 'fresh')
    assert.equal(calls.length, before + 1)
    assert.equal(store.getTenantPlugin(tenant.id, 'acme').settings.oauth_refresh_token, 'r2')

    await disconnect(registry, { tenant, def, fetchFn: provider(res({})) })
    assert.deepEqual(calls.at(-1), [connection.revokeUrl, { token: 'r2' }])
    assert.equal((await card()).connection.connected, false)
    await assert.rejects(connectionToken(registry, tenant, 'acme', { fetchFn }), /não conectado/)
    assert.throws(() => startConnection(registry, { tenant, def, user: me, publicUrl: '' }), /PRESS_PUBLIC_URL/)
  } finally { await app.close() }
})
