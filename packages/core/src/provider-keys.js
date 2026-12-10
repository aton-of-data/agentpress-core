/**
 * Provider API keys pasted in Studio ("Modelos e provedores") instead of set in
 * the environment.
 *
 * Storage: `press_settings.provider_keys` = `{ ENV_NAME: sealed }`, each value
 * sealed with AES-256-GCM under a key derived from `PRESS_SECRET` (the variable
 * name is the authenticated data, so a ciphertext cannot be moved to another
 * provider). The browser never receives a key: only `source` and the last 4
 * characters.
 *
 * Precedence: a variable in the real environment (process env or `.env`) always
 * wins over the Studio value, so advanced users keep full control.
 *
 * How a saved key reaches the model call: the harness resolves each provider's
 * `apiKeyEnv` per request through its `credentials` service, whose environment
 * layer is a snapshot taken at launch (writing `process.env` later is invisible
 * to it). So `attach()` wraps that service's `resolve`/`describe` in this
 * process, falling back to the decrypted Studio key only when the service finds
 * nothing. Nothing is written to disk and no key enters `process.env`. Without
 * the service (tests, bare hosts) the key is injected into `process.env` for
 * names the environment does not set, and tracked so it is never mistaken for a
 * real environment value.
 * @module
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import providers from './providers.cjs'

export const SETTING = 'provider_keys'
const PREFIX = 'v1'
const MAX_KEY = 4096

const keyFrom = secret => Buffer.from(hkdfSync('sha256', String(secret), 'agentpress', 'provider-keys:v1', 32))

/**
 * Seal `plain` for storage. `aad` (the variable name) is bound to the ciphertext.
 * @returns {string} `v1.<iv>.<tag>.<ciphertext>`, base64url
 */
export function seal(plain, secret, aad = '') {
  if (!secret) throw new Error('PRESS_SECRET is required to store a key')
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', keyFrom(secret), iv)
  c.setAAD(Buffer.from(aad))
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()])
  return [PREFIX, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

/** The plain text of `seal()`; throws when the secret, the data or the `aad` differ. */
export function open(sealed, secret, aad = '') {
  const [v, iv, tag, ct] = String(sealed ?? '').split('.')
  if (v !== PREFIX || !iv || !tag || !ct || !secret) throw new Error('sealed value is not readable')
  const d = createDecipheriv('aes-256-gcm', keyFrom(secret), Buffer.from(iv, 'base64url'))
  d.setAAD(Buffer.from(aad))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')
}

const last4 = v => (v.length > 8 ? v.slice(-4) : '')

export class ProviderKeys {
  /**
   * @param {{ store: { getSetting: Function, setSetting: Function }, secret?: string, logger?: any, env?: Record<string, string|undefined>, dotenv?: () => Record<string, string> }} deps
   */
  constructor({ store, secret = process.env.PRESS_SECRET, logger, env = process.env, dotenv = providers.dotenv }) {
    this.store = store
    this.secret = secret
    this.logger = logger
    this.env = env
    this.dotenv = dotenv
    /** ENV_NAME → decrypted key, for names the real environment does not set */
    this.plain = new Map()
    /** ENV_NAME → value we wrote into `env` (only when there is no credentials service) */
    this.injected = new Map()
    this.holder = undefined
  }

  /** Value from the real environment (never one of ours), process env first, then `.env`. */
  realEnv(name) {
    const v = this.env[name]
    if (v && String(v).trim() && this.injected.get(name) !== v) return String(v)
    const f = this.dotenv()[name]
    return f && String(f).trim() ? String(f) : undefined
  }

  /** Read and decrypt what is saved. A value that cannot be opened (another PRESS_SECRET) is skipped and logged. */
  reload() {
    const saved = this.store.getSetting(SETTING, {}) ?? {}
    this.plain.clear()
    for (const [name, sealed] of Object.entries(saved)) {
      try { this.plain.set(name, open(sealed, this.secret, name)) } catch { this.logger?.warn?.('press: the saved key for %s cannot be read (is PRESS_SECRET the same as when it was saved?)', name) }
    }
    this.#syncEnv()
  }

  #syncEnv() {
    if (!this.useEnv) return
    for (const [name, v] of this.injected) if (this.env[name] === v && !this.plain.has(name)) { delete this.env[name]; this.injected.delete(name) }
    for (const [name, v] of this.plain) {
      if (this.realEnv(name)) continue
      this.env[name] = v
      this.injected.set(name, v)
    }
  }

  /** The value to use for `name`: the environment, else the Studio key. */
  value(name) { return this.realEnv(name) ?? this.plain.get(name) }
  /** Studio value only when the environment sets none (what the credentials fallback serves). */
  studioValue(name) { return this.realEnv(name) ? undefined : this.plain.get(name) }

  /** What Studio may show: where the key comes from and its last 4 characters. Never the key. */
  status(name) {
    const e = this.realEnv(name)
    if (e) return { source: 'env', last4: last4(e.trim()) }
    const s = this.plain.get(name)
    return s ? { source: 'studio', last4: last4(s) } : { source: null, last4: '' }
  }

  /** The environment the catalog is computed from: real environment plus Studio keys it does not set. */
  effectiveEnv() {
    const out = { ...this.dotenv(), ...this.env }
    for (const [name, v] of this.injected) if (out[name] === v) delete out[name]
    for (const [name, v] of this.plain) if (!(out[name] && String(out[name]).trim())) out[name] = v
    return out
  }

  async save(name, value) {
    const v = String(value ?? '').trim()
    if (v.length < 8 || v.length > MAX_KEY || /\s/.test(v)) throw Object.assign(new Error('a chave parece incompleta; cole a chave inteira, sem espaços'), { status: 422 })
    if (this.realEnv(name)) throw Object.assign(new Error('esta chave está definida no ambiente e tem prioridade; edite a variável lá'), { status: 409 })
    if (!this.secret) throw Object.assign(new Error('defina PRESS_SECRET no ambiente para guardar chaves aqui (agentpress setup faz isso)'), { status: 409 })
    const saved = { ...(this.store.getSetting(SETTING, {}) ?? {}), [name]: seal(v, this.secret, name) }
    await this.store.setSetting(SETTING, saved)
    this.reload()
  }

  async remove(name) {
    const saved = { ...(this.store.getSetting(SETTING, {}) ?? {}) }
    delete saved[name]
    await this.store.setSetting(SETTING, saved)
    this.reload()
  }

  /**
   * Make the harness see the Studio keys. Safe to call again; returns how they are served.
   * @param {any} ctx a Cordis context
   * @returns {'credentials'|'env'}
   */
  attach(ctx) {
    let svc
    try { svc = ctx?.get?.('credentials') } catch { /* no such service */ }
    if (!svc || typeof svc.resolve !== 'function') {
      this.useEnv = true
      this.#syncEnv()
      return 'env'
    }
    this.useEnv = false
    if (svc.__pressKeys) { svc.__pressKeys.keys = this; return 'credentials' }
    const holder = { keys: this }
    const proto = Object.getPrototypeOf(svc)
    const resolve = proto.resolve
    const describe = proto.describe
    svc.resolve = async function (ref) {
      const hit = await resolve.call(this, ref)
      if (hit?.value) return hit
      const v = holder.keys.studioValue(ref)
      return v ? { value: v, source: 'file' } : hit
    }
    svc.describe = async function (ref) {
      const info = await describe.call(this, ref)
      if (info?.configured) return info
      const v = holder.keys.studioValue(ref)
      return v ? { configured: true, source: 'file', writable: false } : info
    }
    svc.__pressKeys = holder
    return 'credentials'
  }
}

/** Env var names Studio may store a key for: the `apiKeyEnv` of the declared providers. */
export const keyNames = catalog => new Set(catalog.providers.map(p => p.apiKeyEnv).filter(Boolean))
