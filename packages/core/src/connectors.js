/**
 * Helpers shared by connector plugins (exported through the SDK): service
 * account tokens for Google Cloud, AWS Signature V4, and dotted-path access
 * for mapping arbitrary JSON responses. No dependencies: node:crypto only.
 *
 * @module
 */

import { createHash, createHmac, createSign } from 'node:crypto'

const b64url = b => Buffer.from(b).toString('base64url')
const tokenCache = new Map()

/**
 * OAuth access token for a Google service account (JWT bearer grant), cached
 * until five minutes before it expires. `fetchFn` must be the plugin's
 * egress-checked `ctx.fetch` (it needs `network:oauth2.googleapis.com`).
 * @param {string | object} serviceAccount  the JSON key file, as text or object
 */
export async function googleAccessToken(serviceAccount, { fetchFn, scope = 'https://www.googleapis.com/auth/cloud-platform', now = Date.now() } = {}) {
  let sa = serviceAccount
  if (typeof sa === 'string') {
    try { sa = JSON.parse(sa) } catch { throw new Error('chave da conta de serviço: JSON inválido') }
  }
  if (!sa?.client_email || !sa?.private_key) throw new Error('chave da conta de serviço sem client_email/private_key')
  const key = `${sa.client_email}|${scope}`
  const hit = tokenCache.get(key)
  if (hit && hit.exp - 300_000 > now) return hit.token
  const iat = Math.floor(now / 1000)
  const aud = sa.token_uri || 'https://oauth2.googleapis.com/token'
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(sa.private_key_id ? { kid: sa.private_key_id } : {}) }))}.${b64url(JSON.stringify({ iss: sa.client_email, scope, aud, iat, exp: iat + 3600 }))}`
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url')
  const res = await fetchFn(aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }).toString(),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth: ${data.error_description ?? data.error ?? `HTTP ${res.status}`}`)
  tokenCache.set(key, { token: data.access_token, exp: now + (data.expires_in ?? 3600) * 1000 })
  return data.access_token
}

const sha256 = s => createHash('sha256').update(s).digest('hex')
const hmac = (k, s) => createHmac('sha256', k).update(s).digest()
const rfc3986 = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/**
 * Sign a request with AWS Signature Version 4.
 * @returns {Record<string,string>} the headers to send (input headers + host, x-amz-date, [x-amz-security-token], authorization)
 */
export function signAwsRequest({ method = 'GET', url, headers = {}, body = '', region, service, accessKeyId, secretAccessKey, sessionToken, date = new Date() }) {
  if (!accessKeyId || !secretAccessKey) throw new Error('credenciais AWS ausentes')
  const u = new URL(url)
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-date': amzDate }
  if (sessionToken) all['x-amz-security-token'] = sessionToken
  const names = Object.keys(all).sort()
  const canonicalPath = u.pathname.split('/').map(seg => rfc3986(decodeURIComponent(seg))).join('/') || '/'
  const query = [...u.searchParams.entries()].map(([k, v]) => [rfc3986(k), rfc3986(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&')
  const canonical = [method.toUpperCase(), canonicalPath, query, names.map(n => `${n}:${all[n]}\n`).join(''), names.join(';'), sha256(body ?? '')].join('\n')
  const scope = `${day}/${region}/${service}/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex')
  const out = { ...headers, 'x-amz-date': amzDate, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }
  if (sessionToken) out['x-amz-security-token'] = sessionToken
  return out
}

/** `getPath(obj, 'results[0].document.title')`. Missing → undefined. */
export function getPath(obj, path) {
  if (!path) return obj
  return String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

/** Anything → readable text: arrays joined, objects as "k: v" lines, HTML tags of snippets removed. */
export function asText(v) {
  if (v == null) return ''
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join('\n')
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k}: ${asText(x)}`).join('\n')
  return String(v).replace(/<\/?(b|em|strong|mark|i)>/gi, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

/** A Google API call with a token; throws Google's own message. */
export async function googleJson(fetchFn, token, url, { method = 'GET', body } = {}) {
  const headers = { authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetchFn(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = data.error?.message || data.error_description || data.error || `HTTP ${res.status}`
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return data
}

/** The connected account's address, for `connection.account`. */
export async function googleAccount({ fetch, accessToken }) {
  return (await googleJson(fetch, accessToken, 'https://www.googleapis.com/oauth2/v2/userinfo')).email
}
