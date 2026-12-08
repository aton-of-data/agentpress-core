/**
 * Studio sign-in through a plugin that declares `signIn` (SSO). The core owns
 * everything that keeps the flow safe; the plugin only talks to the provider.
 *
 *   start   the sign-in page sends a random browser secret; the core signs a
 *           state with its hash, a nonce and an expiry, and asks the plugin
 *           for the provider's URL (PKCE S256)
 *   return  the provider redirects to SIGNIN_CALLBACK_PATH, which hands code +
 *           state to Studio in the URL fragment (never in a server log)
 *   finish  Studio posts code, state and the SAME browser secret; the plugin
 *           returns a verified e-mail; the core signs in an EXISTING user
 *
 * The browser secret binds the return to the browser that started it, so a
 * link someone else started cannot sign you in to their account. Nobody is
 * created here: an administrator adds people first, as with passwords.
 * @module
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const SIGNIN_CALLBACK_PATH = '/press/sso/callback'
const TTL_MS = 10 * 60_000
const secret = process.env.PRESS_SECRET || randomBytes(32).toString('hex')
const hmac = text => createHmac('sha256', secret).update(text).digest('base64url')
const sha = text => createHash('sha256').update(String(text)).digest('base64url')
const fail = (status, message) => Object.assign(new Error(message), { status })
const BROWSER = /^[A-Za-z0-9_-]{22,128}$/
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

/** The plugin's global settings over its defaults. */
function globalSettings(registry, def) {
  const out = {}
  for (const f of def.settings ?? []) if (f.default !== undefined) out[f.key] = f.default
  return { ...out, ...registry.store.getPluginGlobal(def.id).settings }
}

/** Is this sign-in method offered right now: licensed, not blocked or denied, configured? */
function available(registry, def) {
  if (!def?.signIn || !registry.licensed(def.id)) return false
  if (registry.networkMode(def.id) === 'blocked') return false
  const denied = registry.policyFor({ policy: {} }).deniedPlugins ?? []
  if (denied.includes(def.id)) return false
  try { return !!def.signIn.ready(globalSettings(registry, def)) } catch { return false }
}

const labelOf = (registry, def) => {
  const l = def.signIn.label
  if (typeof l === 'string') return l
  try { return String(l(globalSettings(registry, def)) || def.name).slice(0, 60) } catch { return def.name }
}

/** @returns {{ id: string, label: string }[]} the buttons the sign-in page shows */
export function signInMethods(registry) {
  return [...registry.plugins.values()].map(p => p.def).filter(d => available(registry, d)).map(d => ({ id: d.id, label: labelOf(registry, d) }))
}

const methodOr404 = (registry, pluginId) => {
  const def = registry.get(String(pluginId ?? ''))
  if (!available(registry, def)) throw fail(404, 'este método de entrada não está disponível')
  return def
}

const io = (registry, def, publicUrl) => {
  if (!publicUrl) throw fail(409, 'PRESS_PUBLIC_URL não está definido')
  return {
    settings: globalSettings(registry, def),
    fetch: (url, init) => registry.platformFetch(def.id, url, init),
    redirectUri: publicUrl + SIGNIN_CALLBACK_PATH,
  }
}

/** @returns {Promise<{ url: string }>} */
export async function startSignIn(registry, { pluginId, browser, publicUrl, now = Date.now() }) {
  if (!BROWSER.test(String(browser ?? ''))) throw fail(400, 'pedido de entrada inválido')
  const def = methodOr404(registry, pluginId)
  const body = Buffer.from(JSON.stringify({ p: def.id, b: sha(browser), n: randomBytes(16).toString('base64url'), exp: now + TTL_MS })).toString('base64url')
  const state = `${body}.${hmac(`signin:${body}`)}`
  const nonce = hmac(`nonce:${state}`)
  const codeChallenge = sha(hmac(`pkce:${state}`))
  const url = await def.signIn.authorizeUrl({ ...io(registry, def, publicUrl), state, nonce, codeChallenge })
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw fail(502, 'o provedor de login não devolveu um endereço https')
  return { url }
}

/** The plugin id in a state that is genuine, fresh and was started by this browser. */
export function readSignInState(state, browser, now = Date.now()) {
  const [body, sig] = String(state ?? '').split('.')
  const a = Buffer.from(sig ?? '')
  const b = Buffer.from(hmac(`signin:${body}`))
  if (!body || a.length !== b.length || !timingSafeEqual(a, b)) throw fail(400, 'Link de entrada inválido. Tente entrar de novo.')
  let data
  try { data = JSON.parse(Buffer.from(body, 'base64url').toString()) } catch { throw fail(400, 'Link de entrada inválido. Tente entrar de novo.') }
  if (!(data.exp >= now)) throw fail(400, 'A entrada demorou demais. Tente de novo.')
  const want = Buffer.from(String(data.b ?? ''))
  const got = Buffer.from(sha(browser))
  if (!BROWSER.test(String(browser ?? '')) || want.length !== got.length || !timingSafeEqual(want, got)) {
    throw fail(403, 'Termine a entrada no mesmo navegador em que começou.')
  }
  return { pluginId: data.p }
}

/**
 * Ask the plugin who signed in. Returns the e-mail; the caller finds the user.
 * @returns {Promise<{ pluginId: string, email: string, subject: string | null }>}
 */
export async function finishSignIn(registry, { code, state, browser, publicUrl, now = Date.now() }) {
  const { pluginId } = readSignInState(state, browser, now)
  const def = methodOr404(registry, pluginId)
  if (typeof code !== 'string' || !code || code.length > 4096) throw fail(400, 'o provedor de login não devolveu um código')
  let who
  try {
    who = await def.signIn.identify({ ...io(registry, def, publicUrl), code, codeVerifier: hmac(`pkce:${state}`), nonce: hmac(`nonce:${state}`) })
  } catch (e) {
    throw fail(401, `o provedor de login recusou a entrada: ${String(e?.message ?? e).slice(0, 200)}`)
  }
  const email = String(who?.email ?? '').trim().toLowerCase()
  if (!EMAIL.test(email)) throw fail(401, 'o provedor de login não confirmou um e-mail')
  return { pluginId: def.id, email, subject: who?.subject ? String(who.subject).slice(0, 200) : null }
}
