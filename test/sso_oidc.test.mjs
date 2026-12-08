// OpenID Connect sign-in plugin: ID token verification against a fake provider. No database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import plugin from '../ee/sso_oidc/index.js'

const { signIn } = plugin.pressPlugin
const b64 = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwkOf = (pair, kid, extra) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid, ...extra })
const NONCE = 'nonce-123'
const CLIENT = 'client-1'
const REDIRECT = 'https://press.example.com/press/sso/callback'
let n = 0

/** A provider with its own issuer per call, so module caches never leak between tests. */
function provider({ discovery = {}, keys, claims = {}, header = {}, alg = 'RS256', signer, tokenStatus = 200, rawToken } = {}) {
  const issuer = `https://idp${++n}.example.com`
  const jwks = keys ?? [jwkOf(rsa, 'rsa1', { alg: 'RS256' }), jwkOf(ec, 'ec1', { alg: 'ES256' })]
  const now = Math.floor(Date.now() / 1000)
  const payload = { iss: issuer, aud: CLIENT, sub: 'u1', email: 'Ana@Example.com', email_verified: true, name: 'Ana', nonce: NONCE, iat: now, exp: now + 600, ...claims }
  const hdr = { alg, typ: 'JWT', kid: alg === 'ES256' ? 'ec1' : 'rsa1', ...header }
  const input = `${b64(hdr)}.${b64(payload)}`
  let sig
  if (signer) sig = signer(input)
  else if (alg === 'RS256') sig = sign('sha256', Buffer.from(input), rsa.privateKey)
  else if (alg === 'ES256') sig = sign('sha256', Buffer.from(input), { key: ec.privateKey, dsaEncoding: 'ieee-p1363' })
  else sig = Buffer.alloc(0)
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    const json = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, ...discovery })
    }
    if (url === `${issuer}/jwks`) return json({ keys: jwks })
    if (url === `${issuer}/token`) {
      if (tokenStatus !== 200) return { ok: false, status: tokenStatus, text: async () => '{}' }
      return json({ id_token: rawToken ?? `${input}.${Buffer.from(sig).toString('base64url')}` })
    }
    return { ok: false, status: 404, text: async () => '' }
  }
  const settings = { issuer, client_id: CLIENT, client_secret: 's3cret' }
  return { issuer, fetch, settings, calls }
}

const identify = (p, over = {}) => signIn.identify({ settings: { ...p.settings, ...over.settings }, fetch: p.fetch, redirectUri: REDIRECT, code: 'abc', codeVerifier: 'ver', nonce: NONCE, ...over.io })

test('ready needs an https issuer, a client id and a secret', () => {
  assert.equal(signIn.ready({ issuer: 'https://a.example.com', client_id: 'x', client_secret: 'y' }), true)
  assert.equal(signIn.ready({ issuer: 'http://a.example.com', client_id: 'x', client_secret: 'y' }), false)
  assert.equal(signIn.ready({ issuer: 'https://a.example.com', client_id: '', client_secret: 'y' }), false)
  assert.equal(signIn.ready({ issuer: 'https://a.example.com', client_id: 'x' }), false)
})

test('authorizeUrl carries PKCE, state and nonce; discovery is cached', async () => {
  const p = provider()
  const io = { settings: p.settings, fetch: p.fetch, redirectUri: REDIRECT, state: 'st', nonce: NONCE, codeChallenge: 'chal' }
  const url = new URL(await signIn.authorizeUrl(io))
  assert.equal(url.origin + url.pathname, `${p.issuer}/auth`)
  const q = Object.fromEntries(url.searchParams)
  assert.deepEqual(q, { response_type: 'code', scope: 'openid email profile', client_id: CLIENT, redirect_uri: REDIRECT, state: 'st', nonce: NONCE, code_challenge: 'chal', code_challenge_method: 'S256' })
  await signIn.authorizeUrl(io)
  assert.equal(p.calls.length, 1)
})

test('happy path with RS256 and ES256', async () => {
  for (const alg of ['RS256', 'ES256']) {
    const p = provider({ alg })
    const who = await identify(p)
    assert.deepEqual(who, { email: 'ana@example.com', name: 'Ana', subject: 'u1' })
    const post = p.calls.find(c => c.url.endsWith('/token'))
    const form = new URLSearchParams(post.init.body)
    assert.equal(form.get('grant_type'), 'authorization_code')
    assert.equal(form.get('code_verifier'), 'ver')
    assert.equal(form.get('client_secret'), 's3cret')
    assert.equal(form.get('redirect_uri'), REDIRECT)
  }
})

test('a trailing slash on the issuer is tolerated', async () => {
  const p = provider()
  assert.equal((await identify(p, { settings: { issuer: `${p.issuer}/` } })).email, 'ana@example.com')
})

test('claims are checked', async () => {
  const now = Math.floor(Date.now() / 1000)
  const cases = {
    'wrong nonce': { claims: { nonce: 'other' }, re: /nonce/ },
    'wrong aud': { claims: { aud: 'someone-else' }, re: /aplicativo/ },
    'several aud without azp': { claims: { aud: [CLIENT, 'other'] }, re: /aplicativo/ },
    'expired': { claims: { exp: now - 3600 }, re: /expirou/ },
    'iat in the future': { claims: { iat: now + 3600, exp: now + 7200 }, re: /futuro/ },
    'wrong iss': { claims: { iss: 'https://evil.example.com' }, re: /emissor/ },
    'email not verified': { claims: { email_verified: false }, re: /verificado/ },
    'email_verified as string': { claims: { email_verified: 'true' }, re: /verificado/ },
    'email_verified missing': { claims: { email_verified: undefined }, re: /verificado/ },
    'no email': { claims: { email: undefined }, re: /e-mail/ },
  }
  for (const [name, c] of Object.entries(cases)) {
    await assert.rejects(identify(provider({ claims: c.claims })), c.re, name)
  }
  const ok = await identify(provider({ claims: { aud: [CLIENT, 'other'], azp: CLIENT } }))
  assert.equal(ok.email, 'ana@example.com')
  const entra = await identify(provider({ claims: { email_verified: undefined, xms_edov: true } }))
  assert.equal(entra.email, 'ana@example.com')
  await assert.rejects(identify(provider({ claims: { email_verified: undefined, xms_edov: 'true' } })), /verificado/)
  const leeway = await identify(provider({ claims: { exp: now - 30 } }))
  assert.equal(leeway.subject, 'u1')
})

test('only RS256 and ES256 are accepted', async () => {
  await assert.rejects(identify(provider({ alg: 'none' })), /algoritmo/)
  const hs = provider({ alg: 'HS256', signer: input => createHmac('sha256', 'whatever').update(input).digest() })
  await assert.rejects(identify(hs), /algoritmo/)
  await assert.rejects(identify(provider({ alg: 'RS512' })), /algoritmo/)
})

test('signature and key are checked', async () => {
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const forged = provider({ signer: input => sign('sha256', Buffer.from(input), other.privateKey) })
  await assert.rejects(identify(forged), /assinatura/)
  await assert.rejects(identify(provider({ header: { kid: 'nope' } })), /desconhecida/)
  const tampered = provider()
  const good = (await tampered.fetch(`${tampered.issuer}/token`)).text
  const [h, , s] = JSON.parse(await good()).id_token.split('.')
  const body = b64({ iss: tampered.issuer, aud: CLIENT, sub: 'admin', email: 'boss@example.com', email_verified: true, nonce: NONCE, iat: 1, exp: 9e9 })
  await assert.rejects(identify(provider({ rawToken: `${h}.${body}.${s}` })), /token|assinatura|emissor/)
  await assert.rejects(identify(provider({ keys: [jwkOf(ec, 'rsa1')] })), /chave/)
})

test('an unknown kid refetches the keys once', async () => {
  const p = provider({ keys: [jwkOf(ec, 'ec1')] })
  const first = await identify(provider({ alg: 'ES256' }))
  assert.equal(first.email, 'ana@example.com')
  await assert.rejects(identify(p), /desconhecida/)
  assert.equal(p.calls.filter(c => c.url.endsWith('/jwks')).length, 2)
})

test('the e-mail domain must be allowed when a list is set', async () => {
  const p = provider()
  await assert.rejects(identify(p, { settings: { allowed_domains: 'acme.test, other.test' } }), /domínio/)
  assert.equal((await identify(provider(), { settings: { allowed_domains: ' Example.com ' } })).email, 'ana@example.com')
  assert.equal((await identify(provider(), { settings: { allowed_domains: '' } })).email, 'ana@example.com')
})

test('discovery with another issuer or http endpoints is refused', async () => {
  const io = p => ({ settings: p.settings, fetch: p.fetch, redirectUri: REDIRECT, state: 's', nonce: NONCE, codeChallenge: 'c' })
  await assert.rejects(signIn.authorizeUrl(io(provider({ discovery: { issuer: 'https://evil.example.com' } }))), /emissor/)
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    await assert.rejects(signIn.authorizeUrl(io(provider({ discovery: { [k]: 'http://idp.example.com/x' } }))), /https/, k)
  }
  await assert.rejects(identify(provider({ discovery: { jwks_uri: 'http://idp.example.com/jwks' } })), /https/)
})

test('a refused code or a missing id_token throws', async () => {
  await assert.rejects(identify(provider({ tokenStatus: 400 })), /recusou/)
  const p = provider()
  const noToken = { ...p, fetch: async (url, init) => url.endsWith('/token') ? { ok: true, status: 200, text: async () => '{"access_token":"x"}' } : p.fetch(url, init) }
  await assert.rejects(identify(noToken), /id_token/)
})
