// OpenID Connect helpers: discovery, JWKS and ID token verification with node:crypto.
// Everything read from the network is untrusted data: sizes are capped, types checked.
import { createPublicKey, verify } from 'node:crypto'

const TTL_MS = 10 * 60_000
const MAX_BYTES = 256 * 1024
const LEEWAY_S = 60
const cache = new Map()

const fail = message => { throw new Error(message) }
const isHttps = u => { try { return new URL(u).protocol === 'https:' } catch { return false } }
const trimSlash = s => String(s ?? '').replace(/\/+$/, '')

/** @returns {Promise<object>} parsed JSON, capped in size */
async function getJson(http, url, init, what) {
  let res
  try { res = await http(url, init) } catch { fail(`não foi possível falar com o provedor (${what})`) }
  if (!res.ok) fail(`o provedor respondeu ${res.status} (${what})`)
  const text = await res.text()
  if (text.length > MAX_BYTES) fail(`resposta grande demais do provedor (${what})`)
  try { return JSON.parse(text) } catch { return fail(`resposta inválida do provedor (${what})`) }
}

const remember = async (key, now, load) => {
  const hit = cache.get(key)
  if (hit && hit.until > now) return hit.value
  const value = await load()
  cache.set(key, { value, until: now + TTL_MS })
  if (cache.size > 50) cache.delete(cache.keys().next().value)
  return value
}

/** Provider metadata, checked: same issuer, https endpoints. */
export async function discover(http, issuer, now = Date.now()) {
  const base = trimSlash(issuer)
  return remember(`d|${base}`, now, async () => {
    const doc = await getJson(http, `${base}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } }, 'descoberta')
    if (trimSlash(doc?.issuer) !== base) fail('o emissor do provedor não confere com o configurado')
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      if (typeof doc[k] !== 'string' || doc[k].length > 2048 || !isHttps(doc[k])) fail(`o provedor não publicou ${k} em https`)
    }
    return { issuer: base, authorization_endpoint: doc.authorization_endpoint, token_endpoint: doc.token_endpoint, jwks_uri: doc.jwks_uri }
  })
}

async function keyFor(http, jwksUri, kid, now) {
  const load = async () => {
    const doc = await getJson(http, jwksUri, { headers: { accept: 'application/json' } }, 'chaves')
    return Array.isArray(doc?.keys) ? doc.keys.slice(0, 50) : []
  }
  const find = keys => keys.find(k => k && typeof k === 'object' && (k.kid === kid || (kid === undefined && keys.length === 1)))
  let jwk = find(await remember(`k|${jwksUri}`, now, load))
  if (!jwk) {
    const fresh = await load()
    cache.set(`k|${jwksUri}`, { value: fresh, until: now + TTL_MS })
    jwk = find(fresh)
  }
  return jwk ?? fail('chave de assinatura desconhecida')
}

const part = (s, what) => {
  try { const v = JSON.parse(Buffer.from(s, 'base64url').toString()); if (v && typeof v === 'object') return v } catch { /* below */ }
  return fail(`token inválido (${what})`)
}

/**
 * Verify an ID token and return its claims.
 * @param {{ http: typeof fetch, token: string, jwksUri: string, issuer: string, clientId: string, nonce: string, now?: number }} p
 */
export async function verifyIdToken({ http, token, jwksUri, issuer, clientId, nonce, now = Date.now() }) {
  const parts = String(token ?? '').split('.')
  if (parts.length !== 3 || token.length > 16 * 1024) fail('token inválido')
  const header = part(parts[0], 'cabeçalho')
  if (header.alg !== 'RS256' && header.alg !== 'ES256') fail('algoritmo de assinatura não aceito')
  const jwk = await keyFor(http, jwksUri, typeof header.kid === 'string' ? header.kid : undefined, now)
  if ((header.alg === 'RS256' && jwk.kty !== 'RSA') || (header.alg === 'ES256' && (jwk.kty !== 'EC' || jwk.crv !== 'P-256'))) fail('a chave não serve para o algoritmo do token')
  let ok = false
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    const sig = Buffer.from(parts[2], 'base64url')
    const data = Buffer.from(`${parts[0]}.${parts[1]}`)
    ok = header.alg === 'RS256' ? verify('sha256', data, key, sig) : verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig)
  } catch { ok = false }
  if (!ok) fail('assinatura do token inválida')

  const c = part(parts[1], 'conteúdo')
  const sec = Math.floor(now / 1000)
  if (trimSlash(c.iss) !== trimSlash(issuer)) fail('emissor do token não confere')
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud]
  if (!aud.includes(clientId)) fail('o token não é para este aplicativo')
  if (aud.length > 1 && c.azp !== clientId) fail('o token não é para este aplicativo')
  if (typeof c.exp !== 'number' || c.exp + LEEWAY_S < sec) fail('o token expirou')
  if (typeof c.iat !== 'number' || c.iat > sec + 300) fail('o token vem do futuro')
  if (typeof nonce !== 'string' || !nonce || c.nonce !== nonce) fail('nonce do token não confere')
  if (typeof c.email !== 'string' || !c.email) fail('o provedor não informou o e-mail')
  // Microsoft Entra ID sends no email_verified; its optional claim xms_edov says the e-mail's domain owner verified it.
  if (c.email_verified !== true && c.xms_edov !== true) fail('o e-mail não foi verificado pelo provedor')
  return c
}

/** @returns {string[]} lowercase domains from "a.com, b.com" */
export const parseDomains = text => String(text ?? '').split(/[\s,;]+/).map(s => s.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
