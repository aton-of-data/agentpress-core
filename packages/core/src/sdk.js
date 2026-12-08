/**
 * The plugin SDK: the ONLY module a press plugin should import.
 *
 * A press plugin is an ordinary Cordis plugin (so it is also a dsh plugin: it
 * can be a row in any profile, hot-reloaded by HMR, published to npm), with one
 * difference that matters for a multi-client host: its tools are written
 * against a `PressToolContext` that already knows WHICH CLIENT is calling. The
 * author never sees a session id and never resolves identity; the core does it
 * from its own roster, which the model cannot influence.
 *
 * ```js
 * import { definePressPlugin } from '../../packages/core/src/sdk.js'
 *
 * export default definePressPlugin({
 *   id: 'loyalty',
 *   name: 'Programa de fidelidade',
 *   description: 'Consulta pontos do cliente.',
 *   version: '1.0.0',
 *   permissions: ['network:api.loyalty.example', 'storage'],
 *   settings: [
 *     { key: 'apiKey', label: 'Chave da API', type: 'secret', scope: 'tenant' },
 *   ],
 *   tools: [{
 *     name: 'loyalty_points',
 *     description: 'Saldo de pontos de um cliente pelo telefone.',
 *     parameters: { phone: { type: 'string', description: 'Telefone com DDD' } },
 *     required: ['phone'],
 *     async execute({ phone }, ctx) {
 *       const r = await ctx.fetch(`https://api.loyalty.example/points?phone=${phone}`,
 *         { headers: { authorization: ctx.settings.apiKey } })
 *       return r.json()
 *     },
 *   }],
 * })
 * ```
 *
 * @module
 */

/**
 * @typedef {object} PressSettingField
 * @property {string} key
 * @property {string} label
 * @property {'string'|'text'|'number'|'boolean'|'select'|'secret'|'json'} type
 * @property {unknown} [default]
 * @property {string[]} [options]   for `select`
 * @property {string} [help]
 * @property {'tenant'|'global'} [scope]  who may set it: a client (default) or only the platform admin
 */

/**
 * @typedef {object} PressToolContext
 * @property {{ id: string, slug: string, name: string }} tenant
 * @property {object} spec              the client's spec the agent runs on (published, or draft in the playground)
 * @property {Record<string, unknown>} settings  merged: defaults ← global ← this client
 * @property {{ id: string, channel: string, externalId: string, contactName?: string }} conversation
 * @property {string} agentSlug
 * @property {(source: string, vars?: object) => string} t  a fixed text for the visitor, in the CLIENT's language (`spec.language`); the Portuguese text is the key, translations live in `plugins/<id>/locales/<locale>.json`
 * @property {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} kv   per client + plugin
 * @property {(url: string, init?: RequestInit) => Promise<Response>} fetch  egress-checked against declared permissions and policy
 * @property {{ addLead(lead: object): void, searchKnowledge(q: string, k?: number, opts?: { sources?: string[] }): Promise<{ hits: object[], errors: object[], searched: string[] }>, handoff(reason: string): void }} press
 *   `searchKnowledge` searches this client's collections and connectors, narrowed to the calling agent's `sources`
 * @property {() => Promise<string>} accessToken  token of the account connected to THIS plugin (needs `connection`); throws when there is none
 * @property {AbortSignal} signal
 * @property {(msg: string, ...args: unknown[]) => void} log
 */

/**
 * @typedef {object} PressToolDef
 * @property {string} name          global tool name; prefix it with your plugin id to avoid collisions
 * @property {string} description   what the MODEL reads; write it for the model
 * @property {string[]} [formerly]   old names: published versions, policies and saved evals that use them keep working
 * @property {Record<string, object>} [parameters]  JSON-schema properties
 * @property {string[]} [required]
 * @property {(args: any, ctx: PressToolContext) => unknown | Promise<unknown>} execute
 */

/**
 * @typedef {object} PressHooks
 * @property {(text: string, ctx: Omit<PressToolContext,'signal'>) => (void | { text?: string, reply?: string } | Promise<void | { text?: string, reply?: string }>)} [inbound]
 *   runs before routing and before the message is stored; return `reply` to answer WITHOUT any
 *   model call, `text` to rewrite the message (needs `prompt:modify`)
 * @property {(text: string, ctx: Omit<PressToolContext,'signal'>) => (string | void | Promise<string | void>)} [outbound]
 *   runs on the final answer before it reaches the channel (needs `answer:modify`)
 * @property {(ctx: { tenant: object, spec: object, settings: object, agentSlug: string }) => string | void} [persona]
 *   STATIC text appended to the agent's system prompt (needs `prompt:modify`). Keep it stable:
 *   it is part of the cached prefix.
 *
 * A hook that throws, or uses a permission it did not declare, is ignored and logged.
 */

/**
 * @typedef {object} PressRetriever
 * @property {string} [label]        shown in Studio and in each hit's `source`
 * @property {string} [description]
 * @property {(query: string, opts: { k: number }, ctx: PressToolContext) => Promise<{ title?: string, text: string, url?: string, id?: string, score?: number }[]>} search
 *   return up to `k` passages; throw (or reject) on failure — the error is shown next to the other sources' hits.
 *   `ctx.signal` aborts after 8 s.
 */

/**
 * @typedef {object} PressConnection
 * @property {string} label          the tool's name on the button ("Conectar <label>")
 * @property {string} provider       plugins of one provider share one OAuth app; also names the env fallback (`GOOGLE_CLIENT_ID`)
 * @property {string} authorizeUrl
 * @property {string} tokenUrl       its host needs a `network:` permission, like every other
 * @property {string} [revokeUrl]
 * @property {string[]} scopes       the least that works
 * @property {Record<string,string>} [authorizeParams]
 * @property {string} [setupUrl]     where the platform admin creates the OAuth app
 * @property {(io: { fetch: typeof fetch, accessToken: string }) => Promise<string>} [account]  name of the connected account, shown in Studio
 */

/**
 * @typedef {object} PressSignIn
 * A way to sign in to Studio other than e-mail and password (SSO). The core owns
 * the signed state, PKCE, the nonce, the user lookup and the session; the plugin
 * only talks to the identity provider. Settings are the plugin's global ones.
 * @property {string | ((settings: Record<string, unknown>) => string)} label  the button on the sign-in page ("Entrar com <label>")
 * @property {(settings: Record<string, unknown>) => boolean} ready  true when the settings are complete
 * @property {(io: { settings: Record<string, unknown>, fetch: typeof fetch, redirectUri: string, state: string, nonce: string, codeChallenge: string }) => Promise<string>} authorizeUrl
 *   the provider's URL; it must carry `state`, `nonce` and the S256 `codeChallenge`
 * @property {(io: { settings: Record<string, unknown>, fetch: typeof fetch, redirectUri: string, code: string, codeVerifier: string, nonce: string }) => Promise<{ email: string, name?: string, subject?: string }>} identify
 *   exchange the code and return the person's VERIFIED e-mail; throw when it cannot be verified
 */

/**
 * @typedef {object} PressPluginDef
 * @property {string} id            [a-z0-9_]+
 * @property {string} name
 * @property {string} description
 * @property {string} version
 * @property {string} [category]
 * @property {string[]} [permissions]   'network:<host>' | 'network:*' | 'storage' | 'leads' | 'handoff' | 'answer:modify' | 'prompt:modify'
 * @property {PressSettingField[]} [settings]
 * @property {PressToolDef[]} [tools]
 * @property {(spec: object) => PressToolDef[]} [specTools]  tools derived from a client's spec (declarative HTTP tools)
 * @property {PressHooks} [hooks]
 * @property {PressRetriever} [retriever]  makes this plugin a knowledge CONNECTOR: `knowledge_search` fans out to it
 * @property {PressConnection} [connection]  an external account a person connects with one click (see docs/plugins.md)
 * @property {string} [feature]   a licence feature (docs/editions.md) this plugin needs; without it the plugin is off everywhere
 * @property {PressSignIn} [signIn]  a Studio sign-in method (SSO)
 * @property {(spec: object, opts: { docs: { title: string }[] }) => object[]} [evals]  scenarios this plugin adds to a generated eval suite (format of docs/evals.md)
 * @property {(spec: object) => boolean} [impliedBy]  a blueprint with this spec turns the plugin on without naming it
 * @property {boolean} [defaultEnabled]  enabled for a client that never toggled it
 * @property {string[]} [inject]   extra Cordis services `setup` needs (e.g. 'webServer')
 * @property {(ctx: import('@deepseek-ai/cordis').Context, config: object) => void} [setup]  raw Cordis access (routes, timers) for channel plugins
 */

import { CONNECTION_FIELDS, connectionProblem } from './connections.js'
import { validRange } from './semver.js'

const ID = /^[a-z0-9_]{2,40}$/

/**
 * Wrap a plugin definition as a Cordis plugin module. Fails at LOAD on a
 * malformed definition, never at first use.
 * @param {PressPluginDef} def
 */
export function definePressPlugin(def) {
  if (!ID.test(def.id ?? '')) throw new Error(`press plugin id must match ${ID}: ${def.id}`)
  for (const k of ['name', 'description', 'version']) if (!def[k]) throw new Error(`press plugin ${def.id}: "${k}" is required`)
  for (const t of def.tools ?? []) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) throw new Error(`press plugin ${def.id}: bad tool name ${t.name}`)
    if (typeof t.execute !== 'function') throw new Error(`press plugin ${def.id}: tool ${t.name} has no execute()`)
  }
  if (def.requires !== undefined && !validRange(def.requires)) {
    const why = `requires must be a version range like ^1.2.0, not ${String(def.requires).slice(0, 40)}`
    throw new Error(`press plugin ${def.id}: ${why}`)
  }
  if (def.retriever !== undefined && typeof def.retriever?.search !== 'function') throw new Error(`press plugin ${def.id}: retriever.search must be a function`)
  for (const p of def.permissions ?? []) {
    if (!/^(network:(\*|[a-z0-9.-]+)|storage|leads|handoff|answer:modify|prompt:modify)$/.test(p)) {
      throw new Error(`press plugin ${def.id}: unknown permission ${p}`)
    }
  }
  if (def.feature !== undefined && !/^[a-z0-9_]{1,40}$/.test(def.feature)) throw new Error(`press plugin ${def.id}: feature must match [a-z0-9_]{1,40}`)
  if (def.signIn !== undefined) {
    const s = def.signIn
    if (!((typeof s?.label === 'string' && s.label) || typeof s?.label === 'function')) throw new Error(`press plugin ${def.id}: signIn.label is required`)
    for (const k of ['ready', 'authorizeUrl', 'identify']) if (typeof s[k] !== 'function') throw new Error(`press plugin ${def.id}: signIn.${k} must be a function`)
  }
  const problem = def.connection && connectionProblem(def.connection)
  if (problem) throw new Error(`press plugin ${def.id}: ${problem}`)
  const frozen = Object.freeze({ ...def, ...(def.connection ? { settings: [...(def.settings ?? []), ...CONNECTION_FIELDS] } : {}) })
  return {
    name: `press-plugin-${def.id}`,
    inject: ['press', ...(def.inject ?? [])],
    pressPlugin: frozen,
    apply(ctx, config) {
      ctx.effect(() => ctx.press.registerPlugin(frozen, { source: config?.source ?? 'package' }))
      if (frozen.setup) frozen.setup(ctx, config ?? {})
    },
  }
}

/** Never trust a model-supplied bound. */
export function clamp(value, dflt, lo, hi) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : dflt
  return Math.min(hi, Math.max(lo, n))
}

/** True when a `{param}` placeholder would let the model choose an HTTP tool's host. */
export { hasPlaceholderInOrigin } from './blueprints.js'

/** Mask API keys and tokens pasted into free text. */
export { scrubSecrets } from './telemetry.js'

/** Helpers for connector plugins: Google service-account tokens, AWS SigV4, dotted paths. */
export { googleAccessToken, googleAccount, googleJson, signAwsRequest, getPath, asText } from './connectors.js'

/** A valid access token of the account a client connected to a plugin. Tools use `ctx.accessToken()`. */
export { connectionToken } from './connections.js'

/** In-process fixed-window rate limiter, for channel plugins that receive traffic of their own. */
export { RateLimiter } from './limits.js'

/** A client's e-mail in its own theme: `renderEmail({ spec, slug, publicUrl }, template, data)` → `{ text, html? }`. */
export { renderEmail, EMAIL_TEMPLATES, emailPalette } from './email.js'

/** Outside a tool call (a job, a webhook) there is no `ctx.fetch`: `pluginFetch(press, tenant, '<your id>')` applies the same permissions and policy. */
export { pluginFetch } from './plugins.js'

/** Cards: the one of a task turn, and the standing card of an agent that looks for work on its own. */
export { batchOf, offerBatch, standingCard, taskCard } from './board.js'

/** Other people's HTML, read in linear time. Never strip tags from a fetched page with a regular expression. */
export { htmlTokens } from './html.js'

/** The name of the knowledge search tool, and the attacks every generated eval suite probes. */
export { KNOWLEDGE_TOOL } from './policy.js'
export { ATTACKS } from './evals.js'

/** Contact fields, cleaned the same way everywhere. */
export { normalizeEmail, normalizePhone, plainText } from './leads.js'

/** Text without accents, and the words of a search. */
export { fold, searchTerms } from './ingest.js'

/** UTC timestamp in the store's format. */
export { utcStamp } from './time.js'

/** The product this host runs (config/product.yaml), and whether a client slug is its own. */
export { PRODUCT, isHome } from './product.js'

/** `translator(locale)` → `t(source, vars)`: for text a plugin builds outside a tool call. Inside one, use `ctx.t`. */
export { translator, matchLocale } from './i18n.js'
