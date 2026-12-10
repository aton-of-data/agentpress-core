/**
 * The model catalog: `config/providers.yaml` → which models exist, which route
 * serves each, which are usable now (key present), and what they cost.
 *
 * CommonJS on purpose: the profile patch reads it synchronously from a `!!js`
 * expression to configure the `llm-pi-ai` row, and the core imports the same
 * file, so the YAML is the one place a provider is declared.
 */
'use strict'

const { existsSync, readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const yaml = require('js-yaml')

const DEFAULT_FILE = 'config/providers.yaml'
/** The harness route the native DeepSeek row registers. */
const DEEPSEEK_ROUTE = 'deepseek-official'

/** Values from `.env` in the CWD, without touching process.env. */
function dotenv(file = '.env') {
  const out = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    let v = m[2]
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1)
    else v = v.replace(/\s+#.*$/, '')
    out[m[1]] = v
  }
  return out
}

/** `${NAME}` / `${NAME:-default}` from the environment, then `.env`. */
function expand(value, env) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, k, d) => env[k] || d || '')
}

/**
 * @typedef {{ id: string, provider: string, providerLabel: string, route: string, model: string, label: string,
 *   available: boolean, reasoning: boolean, effort?: string, contextWindow?: number,
 *   price: { input: number, cachedInput: number, output: number } }} CatalogModel
 */

/**
 * Read and resolve the catalog.
 * @param {{ file?: string, env?: Record<string, string|undefined> }} [opts]
 */
function loadCatalog(opts = {}) {
  const file = resolve(opts.file ?? process.env.PRESS_PROVIDERS_FILE ?? DEFAULT_FILE)
  const env = opts.env ?? { ...dotenv(), ...process.env }
  const doc = existsSync(file) ? yaml.load(readFileSync(file, 'utf8')) ?? {} : {}
  const providers = []
  /** @type {Map<string, CatalogModel>} */
  const byId = new Map()
  for (const [pid, raw] of Object.entries(doc.providers ?? {})) {
    if (!raw || typeof raw !== 'object') continue
    if (!/^[a-z0-9][a-z0-9-]*$/.test(pid)) throw new Error(`providers.yaml: provider id "${pid}" must be lowercase letters, digits and hyphens`)
    const key = raw.apiKeyEnv ? env[raw.apiKeyEnv] : undefined
    const available = raw.enabled === false ? false : raw.enabled === true || !!(key && String(key).trim())
    const native = !!raw.native || pid === 'deepseek'
    const p = {
      id: pid, label: raw.label ?? pid, apiKeyEnv: raw.apiKeyEnv, available, native, enabled: raw.enabled !== false,
      route: native ? DEEPSEEK_ROUTE : pid, api: raw.api, baseURL: expand(raw.baseURL, env),
      headers: raw.headers, reasoning: raw.reasoning !== false, models: [],
    }
    for (const m of raw.models ?? []) {
      if (!m?.id) continue
      if (byId.has(m.id)) throw new Error(`providers.yaml: model id "${m.id}" is declared twice; give one a different id and set \`model:\``)
      const entry = {
        id: String(m.id), provider: pid, providerLabel: p.label, route: p.route, model: String(expand(m.model, env) || m.id),
        label: m.label ?? m.id, available, free: m.free === true, reasoning: m.reasoning ?? p.reasoning, effort: m.effort ? String(m.effort) : undefined, contextWindow: m.contextWindow,
        price: { input: Number(m.price?.input ?? 0), cachedInput: Number(m.price?.cachedInput ?? m.price?.input ?? 0), output: Number(m.price?.output ?? 0) },
      }
      byId.set(entry.id, entry)
      p.models.push(entry)
    }
    providers.push(p)
  }
  // Each tier is an ordered preference list. `chains` keeps every available entry
  // in that order: the first is the tier's model, the rest are the failover
  // path when it errors or hits a rate limit (free tiers do).
  const chain = list => [...new Set((Array.isArray(list) ? list : [list]).filter(id => byId.get(id)?.available))]
  const available = [...byId.values()].filter(m => m.available)
  const smallChain = chain(doc.tiers?.small ?? [])
  const largeChain = chain(doc.tiers?.large ?? [])
  const chains = {
    small: smallChain.length ? smallChain : available.map(m => m.id),
    large: largeChain.length ? largeChain : smallChain.length ? smallChain : available.map(m => m.id),
  }
  const tiers = { small: chains.small[0], large: chains.large[0] }
  return { file, providers, byId, models: [...byId.values()], available, tiers, chains }
}

/**
 * The `providers` config of the `llm-pi-ai` row: every non-native provider that
 * is on or can be turned on with a key (`apiKeyEnv`). A route without a key yet
 * fails only if called, and `runtime.modelFor` never picks it until the catalog
 * marks it available, so a key pasted in Studio later needs no restart.
 * Keys stay references (`apiKeyEnv`); the adapter resolves them per request.
 */
function piAiProviders(opts) {
  const out = {}
  for (const p of loadCatalog(opts).providers) {
    // A provider the operator turned off (`enabled: false`) never gets a route, key or not.
    if (p.native || p.enabled === false || !(p.available || p.apiKeyEnv)) continue
    const route = { displayName: p.label }
    if (p.apiKeyEnv) route.apiKeyEnv = p.apiKeyEnv
    if (p.api) route.api = p.api
    if (p.baseURL) route.baseURL = p.baseURL
    if (p.headers) route.headers = p.headers
    route.models = p.models.map(m => {
      const e = { id: m.model, name: m.label }
      if (m.contextWindow) e.contextWindow = m.contextWindow
      if (m.reasoning === false) e.reasoningEfforts = false
      return e
    })
    out[p.id] = route
  }
  return out
}

/** A summary safe to show anyone with Studio access: no key values, ever. */
function publicCatalog(catalog) {
  return {
    tiers: catalog.tiers,
    chains: catalog.chains,
    providers: catalog.providers.map(p => ({
      id: p.id, label: p.label, available: p.available, apiKeyEnv: p.apiKeyEnv ?? null, baseURL: p.baseURL ?? null,
      models: p.models.map(m => ({ id: m.id, label: m.label, available: m.available, free: m.free, price: m.price })),
    })),
  }
}

module.exports = { loadCatalog, piAiProviders, publicCatalog, dotenv, DEEPSEEK_ROUTE }
