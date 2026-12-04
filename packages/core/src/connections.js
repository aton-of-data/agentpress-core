/**
 * Plugin connections: a person clicks "Conectar" in Studio, approves on the
 * tool's own page, and comes back connected. One OAuth 2.0 implementation for
 * every plugin that declares `connection` (see docs/plugins.md).
 *
 *   start   Studio asks for the provider's URL (state signed, PKCE)
 *   return  the provider redirects to CALLBACK_PATH, which hands code + state to Studio
 *   finish  Studio posts them back with the SAME signed-in person; tokens are stored
 *
 * The last step is what binds the approval to whoever started it: a link
 * forwarded to somebody else cannot attach their account to this client.
 * @module
 */
import { PRODUCT } from './product.js'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { guardedFetch } from './plugins.js'

export const CALLBACK_PATH = '/press/oauth/callback'
const TTL_MS = 10 * 60_000
const secret = process.env.PRESS_SECRET || randomBytes(32).toString('hex')
const hmac = text => createHmac('sha256', secret).update(text).digest('base64url')
/** Access tokens by client + plugin. The refresh token they came from is part of the key: reconnecting drops the old one. */
const cache = new Map()

const fail = (status, message) => Object.assign(new Error(message), { status })

/**
 * Fields the core owns on every plugin with a `connection`. `managed` ones are
 * written only by this module, never from a form, a blueprint or the assistant.
 */
export const CONNECTION_FIELDS = Object.freeze([
  { key: 'oauth_client_id', label: 'OAuth: client ID', type: 'string', scope: 'global' },
  { key: 'oauth_client_secret', label: 'OAuth: client secret', type: 'secret', scope: 'global' },
  { key: 'oauth_refresh_token', label: 'Conta conectada', type: 'secret', managed: true },
  { key: 'oauth_account', label: 'E-mail da conta', type: 'string', managed: true },
])

/** Problems in a plugin's `connection`, found at load. */
export function connectionProblem(c) {
  for (const k of ['label', 'provider', 'authorizeUrl', 'tokenUrl']) if (typeof c?.[k] !== 'string' || !c[k]) return `connection.${k} is required`
  if (!/^[a-z0-9_]+$/.test(c.provider)) return 'connection.provider must match [a-z0-9_]+'
  for (const k of ['authorizeUrl', 'tokenUrl', 'revokeUrl']) if (c[k] && !c[k].startsWith('https://')) return `connection.${k} must be https`
  if (!Array.isArray(c.scopes) || !c.scopes.length) return 'connection.scopes must list at least one scope'
  return undefined
}

/**
 * The platform's OAuth app for a provider, set up ONCE: this plugin's network
 * settings, another plugin of the same provider, or `<PROVIDER>_CLIENT_ID` / `_SECRET`.
 */
export function oauthClient(registry, def, env = process.env) {
  const same = [def, ...[...registry.plugins.values()].map(p => p.def).filter(d => d.id !== def.id && d.connection?.provider === def.connection.provider)]
  for (const d of same) {
    const s = registry.store.getPluginGlobal(d.id).settings
    if (s.oauth_client_id && s.oauth_client_secret) return { id: s.oauth_client_id, secret: s.oauth_client_secret }
  }
  const p = def.connection.provider.toUpperCase()
  return env[`${p}_CLIENT_ID`] && env[`${p}_CLIENT_SECRET`] ? { id: env[`${p}_CLIENT_ID`], secret: env[`${p}_CLIENT_SECRET`] } : undefined
}

/** What Studio shows on the plugin's card. No token leaves here. */
export function connectionView(registry, tenant, def) {
  if (!def?.connection) return undefined
  const s = registry.settingsFor(tenant, def.id)
  return { label: def.connection.label, connected: !!s.oauth_refresh_token, account: s.oauth_account || null, ready: !!oauthClient(registry, def) }
}

const egress = (registry, tenant, def) => (url, init) => guardedFetch(url, init, { permissions: def.permissions ?? [], policy: registry.policyFor(tenant) })

async function tokenRequest(fetchFn, def, client, params) {
  const res = await fetchFn(def.connection.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...params }).toString(),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) throw Object.assign(new Error(String(data.error_description || data.error || `HTTP ${res.status}`).slice(0, 300)), { code: data.error })
  return data
}

/** @returns {{ url: string }} where Studio sends the person */
export function startConnection(registry, { tenant, def, user, publicUrl, now = Date.now() }) {
  const c = def.connection
  const client = oauthClient(registry, def)
  if (!client) throw fail(409, `Falta cadastrar o aplicativo OAuth de ${c.label} uma vez, em Configuração da rede → Plugins → ${def.name}.`)
  if (!publicUrl) throw fail(409, 'PRESS_PUBLIC_URL não está definido')
  const body = Buffer.from(JSON.stringify({ t: tenant.id, p: def.id, u: user.id, n: randomBytes(12).toString('base64url'), exp: now + TTL_MS })).toString('base64url')
  const state = `${body}.${hmac(`state:${body}`)}`
  const url = new URL(c.authorizeUrl)
  for (const [k, v] of Object.entries({
    ...c.authorizeParams, client_id: client.id, redirect_uri: publicUrl + CALLBACK_PATH, response_type: 'code', scope: c.scopes.join(' '), state,
    code_challenge: createHash('sha256').update(hmac(`pkce:${state}`)).digest('base64url'), code_challenge_method: 'S256',
  })) url.searchParams.set(k, v)
  return { url: url.toString() }
}

/** The signed payload, or an error when it was changed, is old, or belongs to somebody else. */
export function readConnectionState(state, user, now = Date.now()) {
  const [body, sig] = String(state ?? '').split('.')
  const a = Buffer.from(sig ?? '')
  const b = Buffer.from(hmac(`state:${body}`))
  if (!body || a.length !== b.length || !timingSafeEqual(a, b)) throw fail(400, 'Link de conexão inválido. Clique em Conectar de novo.')
  const data = JSON.parse(Buffer.from(body, 'base64url').toString())
  if (data.exp < now) throw fail(400, 'A conexão demorou demais. Clique em Conectar de novo.')
  if (data.u !== user.id) throw fail(403, 'Quem aprova precisa ser a mesma pessoa que clicou em Conectar.')
  return { tenantId: data.t, pluginId: data.p }
}

export async function finishConnection(registry, { tenant, def, code, state, publicUrl, fetchFn = egress(registry, tenant, def) }) {
  const client = oauthClient(registry, def)
  if (!client) throw fail(409, 'O aplicativo OAuth foi removido da rede.')
  let tokens
  let account
  try {
    tokens = await tokenRequest(fetchFn, def, client, { grant_type: 'authorization_code', code: String(code ?? ''), redirect_uri: publicUrl + CALLBACK_PATH, code_verifier: hmac(`pkce:${state}`) })
    account = await def.connection.account?.({ fetch: fetchFn, accessToken: tokens.access_token })
  } catch (e) { throw fail(502, `${def.connection.label} recusou a conexão: ${e.message}`) }
  if (!tokens.refresh_token) throw fail(502, `${def.connection.label} não devolveu acesso permanente. Remova o acesso do ${PRODUCT.name} na sua conta e conecte de novo.`)
  // People can untick a permission on the provider's page.
  const granted = tokens.scope ? new Set(tokens.scope.split(/[ ,]+/)) : undefined
  if (granted && def.connection.scopes.some(s => !granted.has(s))) throw fail(400, 'Faltou marcar uma permissão na página de autorização. Conecte de novo e marque todas.')
  const row = registry.store.getTenantPlugin(tenant.id, def.id)
  await registry.store.setTenantPlugin(tenant.id, def.id, {
    enabled: registry.isEnabled(tenant, def.id),
    settings: { ...row?.settings, oauth_refresh_token: tokens.refresh_token, oauth_account: String(account ?? '').slice(0, 200) },
  })
  return { account: account ?? null }
}

/** Forget the account here, and ask the provider to forget us. */
export async function disconnect(registry, { tenant, def, fetchFn = egress(registry, tenant, def) }) {
  const row = registry.store.getTenantPlugin(tenant.id, def.id)
  const token = row?.settings?.oauth_refresh_token
  if (!token) return
  const { oauth_refresh_token: _t, oauth_account: _a, ...settings } = row.settings
  await registry.store.setTenantPlugin(tenant.id, def.id, { enabled: row.enabled, settings })
  cache.delete(`${tenant.id}:${def.id}`)
  if (def.connection.revokeUrl) {
    await fetchFn(def.connection.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() }).catch(() => {})
  }
}

/** A valid access token for this client's connected account. Throws a message a person can act on. */
export async function connectionToken(registry, tenant, pluginId, { fetchFn } = {}) {
  const def = registry.get(pluginId)
  const refresh = registry.settingsFor(tenant, pluginId).oauth_refresh_token
  if (!def?.connection || !refresh) throw new Error(`${def?.connection?.label ?? pluginId} não conectado neste cliente`)
  const key = `${tenant.id}:${pluginId}`
  const hit = cache.get(key)
  if (hit?.refresh === refresh && hit.exp > Date.now() + 60_000) return hit.token
  const client = oauthClient(registry, def)
  if (!client) throw new Error(`falta o aplicativo OAuth de ${def.connection.label} na rede`)
  let data
  try { data = await tokenRequest(fetchFn ?? egress(registry, tenant, def), def, client, { grant_type: 'refresh_token', refresh_token: refresh }) } catch (e) {
    throw new Error(e.code === 'invalid_grant' ? `o acesso a ${def.connection.label} expirou ou foi removido: conecte de novo em Plugins` : `${def.connection.label} recusou o acesso: ${e.message}`)
  }
  // Providers that rotate refresh tokens send the next one here.
  const next = data.refresh_token || refresh
  if (next !== refresh) {
    const row = registry.store.getTenantPlugin(tenant.id, pluginId)
    await registry.store.setTenantPlugin(tenant.id, pluginId, { enabled: row.enabled, settings: { ...row.settings, oauth_refresh_token: next } })
  }
  cache.set(key, { refresh: next, token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 })
  return data.access_token
}
