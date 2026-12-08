/**
 * The plugin registry: one instance per process, shared by every client.
 *
 * A plugin's tools are registered ONCE into the harness's global tool layer.
 * What makes that safe with many clients in one process is the wrapper below:
 * every call resolves the calling client from the roster (keyed by the dsh
 * session id the harness stamps on the call), and refuses unless the plugin is
 * allowed globally, enabled for that client, and not denied by either policy
 * layer. Agent setup additionally hides the tool from agents that should not
 * see it (`ctx.tools.restrict`) and the guard re-checks at execution time — the
 * wrapper is the third, plugin-local line.
 *
 * @module
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { anyMatch, effectivePolicy } from './policy.js'
import { connectionToken } from './connections.js'
import { NOOP_TELEMETRY } from './telemetry.js'
import { translator } from './i18n.js'
import { hasFeature } from './edition.js'

export function sessionIdOf(agent) {
  const s = agent?.session?.id
  if (typeof s === 'string' && s) return s
  const i = agent?.id
  if (typeof i === 'string' && i) return i
  return undefined
}

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i
export function isPrivateAddress(host) {
  if (PRIVATE_HOST.test(host)) return true
  const h = host.replace(/^\[|\]$/g, '')
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
  }
  if (isIP(h) === 6) return h === '::' || h === '::1' || /^f[cd]/i.test(h) || /^fe[89ab]/i.test(h) || /^ff/i.test(h) || h.toLowerCase().startsWith('::ffff:') || h.startsWith('64:ff9b:')
  return false
}

/**
 * Egress check for a plugin call, on the URL alone. `guardedFetch` adds the
 * DNS check; neither stops DNS rebinding between check and connect, so run
 * the host behind an egress proxy in production (see docs/security.md).
 */
export function checkEgress(url, { permissions, policy }) {
  let u
  try { u = new URL(url) } catch { return `URL inválida: ${url}` }
  if (!['http:', 'https:'].includes(u.protocol)) return `protocolo não permitido: ${u.protocol}`
  const host = u.hostname.toLowerCase()
  const net = (permissions ?? []).filter(p => p.startsWith('network:')).map(p => p.slice(8))
  if (!net.includes('*') && !net.includes(host)) return `o plugin não declarou permissão network:${host}`
  if (policy.egressAllowlist.length && !policy.egressAllowlist.includes(host)) return `host ${host} fora da allowlist de egress`
  if (isPrivateAddress(host) && !policy.allowPrivateUrls) return `endereço privado bloqueado: ${host}`
  return undefined
}

/**
 * `fetch` for plugin code: URL check, then every address the name resolves
 * to must be public, redirects are never followed, and a call without a
 * signal of its own gets a 20 s ceiling.
 * @param {{ resolve?: (host: string) => Promise<string[]>, timeoutMs?: number }} [deps]  `resolve` and `fetch` are injectable for tests;
 *   `timeoutMs` is for a background job on a slow public API, never for a tool call
 */
export async function guardedFetch(url, init, { permissions, policy, signal }, deps = {}) {
  const why = checkEgress(String(url), { permissions, policy })
  if (why) throw new Error(`egress bloqueado: ${why}`)
  const host = new URL(String(url)).hostname.replace(/^\[|\]$/g, '')
  if (!policy.allowPrivateUrls && !isIP(host)) {
    const resolve = deps.resolve ?? (async h => (await lookup(h, { all: true })).map(a => a.address))
    const addrs = await resolve(host)
    const bad = addrs.find(a => isPrivateAddress(a))
    if (bad) throw new Error(`egress bloqueado: ${host} resolve para endereço privado ${bad}`)
  }
  const signals = [init?.signal ?? signal, AbortSignal.timeout(deps.timeoutMs ?? 20_000)].filter(Boolean)
  return (deps.fetch ?? fetch)(url, { ...init, redirect: 'manual', signal: AbortSignal.any(signals) })
}

/**
 * Egress-checked fetch for plugin code that runs outside a tool call. The
 * permissions are the ones the plugin declared, never the caller's word.
 * @param {{ registry: PluginRegistry }} press
 * @returns {(url: string, init?: RequestInit, timeoutMs?: number) => Promise<Response>}
 */
export function pluginFetch(press, tenant, pluginId) {
  return (url, init, timeoutMs) => guardedFetch(url, init, { permissions: press.registry.get(pluginId)?.permissions ?? [], policy: press.registry.policyFor(tenant) }, { timeoutMs })
}

/** Network states of a plugin, from closed to forced. */
export const NETWORK_MODES = Object.freeze(['blocked', 'available', 'default_on', 'required'])

/** What each hook may do, and the permission it needs. A `reply` short-circuit needs none. */
const HOOK_PERMISSION = { inboundText: 'prompt:modify', outbound: 'answer:modify', persona: 'prompt:modify' }

/** @returns {string | undefined} the missing permission, if any */
export function missingHookPermission(def, kind) {
  const need = HOOK_PERMISSION[kind]
  return need && !(def.permissions ?? []).includes(need) ? need : undefined
}

export class PluginRegistry {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {import('./pgstore.js').PgStore} store
   * @param {{ binding(sessionId: string): any, pendingHandoff: Map<string,string> }} roster
   */
  constructor(ctx, store, roster) {
    this.ctx = ctx
    this.store = store
    this.roster = roster
    /** @type {Map<string, { def: any, source: string, toolNames: string[] }>} */
    this.plugins = new Map()
    /** tool name → plugin id */
    this.toolOwner = new Map()
    /** old tool name → current one */
    this.renamed = new Map()
    /** plugin id → what it does with cards (see onCard) */
    this.cardHooks = new Map()
    /** @type {import('./knowledge.js').KnowledgeService | undefined} set by index.js */
    this.knowledge = undefined
    /** @type {import('./telemetry.js').Telemetry} set by index.js */
    this.telemetry = NOOP_TELEMETRY
    /** Plugins told when a lead is stored. The model never calls these. */
    this.leadListeners = new Map()
  }

  /** Today's name of a tool. A plugin that owns the old name now keeps it. */
  toolName(name) { return this.toolOwner.has(name) ? name : this.renamed.get(name) ?? name }

  /** Denied under its name or any name it had: renaming a tool must never unblock it. */
  toolDenied(policy, name) {
    return anyMatch(policy.deniedTools, name) || [...this.renamed].some(([old, now]) => now === name && anyMatch(policy.deniedTools, old))
  }

  /** Text written for the old names. A one-word name is left alone: it is also an ordinary word. */
  currentNames(text) {
    return [...this.renamed.keys()].filter(old => old.includes('_')).reduce((s, old) => s.replace(new RegExp(`(?<![\\w-])${old}(?![\\w-])`, 'g'), this.toolName(old)), String(text ?? ''))
  }

  /** A spec with today's tool names in its agents. The stored one is not touched. */
  currentSpec(spec) {
    if (!Array.isArray(spec?.agents) || !spec.agents.some(a => Array.isArray(a?.tools) && a.tools.some(t => this.toolName(t) !== t))) return spec
    return { ...spec, agents: spec.agents.map(a => (Array.isArray(a?.tools) ? { ...a, tools: [...new Set(a.tools.map(t => this.toolName(t)))] } : a)) }
  }

  /**
   * What a plugin does with the cards it works. Only clients that have it on are affected.
   * @param {{ runNow?: (card: object) => object | undefined, refuseMove?: (card: object, lane: string) => string | undefined, actions?: Record<string, (card: object, user: object) => object> }} hooks
   *   `runNow` and each action return the card's new `thread`; `refuseMove` says why an agent may not move it
   * @returns {() => void}
   */
  onCard(pluginId, hooks) {
    this.cardHooks.set(pluginId, hooks)
    return () => this.cardHooks.delete(pluginId)
  }

  /** @returns {object[]} the card hooks of the plugins this client has on */
  cardHooksFor(tenant) { return [...this.cardHooks].filter(([id]) => this.isEnabled(tenant, id)).map(([, h]) => h) }

  /** @param {{ needs?: string[] }} [opts]  plugins a client must have on for this listener to work its leads @returns {() => void} */
  onLead(fn, { needs = [] } = {}) {
    this.leadListeners.set(fn, needs)
    return () => this.leadListeners.delete(fn)
  }

  /** What keeps this client's leads from being worked: undefined when somebody works them, else plugin names. */
  leadsBlockedBy(tenant) {
    const missing = [...this.leadListeners.values()].map(needs => needs.filter(id => !this.isEnabled(tenant, id)))
    if (missing.some(m => !m.length)) return undefined
    return (missing[0] ?? []).map(id => this.get(id)?.name ?? id)
  }

  /** Hand a lead to the plugins that work it. Never one a person removed. */
  async notifyLead({ tenant, lead }) {
    if (lead.removed_at) return
    for (const fn of this.leadListeners.keys()) {
      try { await fn({ tenant, lead }) } catch (e) { this.ctx.logger?.warn?.('press: lead listener failed: %s', e?.message ?? e) }
    }
  }

  /** A platform plugin's settings: defaults ← global (no client layer). */
  globalSettingsFor(pluginId) {
    const def = this.get(pluginId)
    const g = this.store.getPluginGlobal(pluginId).settings
    return Object.fromEntries((def?.settings ?? []).map(f => [f.key, g[f.key] !== undefined ? g[f.key] : f.default]))
  }

  /**
   * Egress for a PLATFORM plugin (an exporter, an alert webhook): the plugin's
   * declared permissions against the GLOBAL policy. `allowPrivate` is a
   * platform-admin setting of that plugin (a collector in the same private network).
   */
  platformFetch(pluginId, url, init = {}, { allowPrivate = false } = {}) {
    const def = this.get(pluginId)
    if (!def) throw new Error(`unknown plugin ${pluginId}`)
    const policy = effectivePolicy(this.store.getSetting('global_policy', {}), {})
    return guardedFetch(url, init, { permissions: def.permissions ?? [], policy: allowPrivate ? { ...policy, allowPrivateUrls: true } : policy })
  }

  /** @returns {() => void} disposer */
  registerPlugin(def, { source }) {
    if (this.plugins.has(def.id)) throw new Error(`press plugin ${def.id} is already registered`)
    for (const t of def.tools ?? []) {
      if (this.toolOwner.has(t.name)) throw new Error(`press plugin ${def.id}: tool ${t.name} is already owned by ${this.toolOwner.get(t.name)}`)
    }
    const disposers = []
    for (const t of def.tools ?? []) {
      this.toolOwner.set(t.name, def.id)
      for (const old of t.formerly ?? []) this.renamed.set(old, t.name)
      disposers.push(this.ctx.tools.register(this.wrapTool(def, t)))
    }
    this.plugins.set(def.id, { def, source, toolNames: (def.tools ?? []).map(t => t.name) })
    this.ctx.logger?.info?.('press: plugin %s@%s (%d tools) from %s', def.id, def.version, def.tools?.length ?? 0, source)
    return () => {
      for (const d of disposers) d()
      for (const t of def.tools ?? []) { this.toolOwner.delete(t.name); for (const old of t.formerly ?? []) this.renamed.delete(old) }
      this.plugins.delete(def.id)
    }
  }

  catalog() {
    return [...this.plugins.values()].map(({ def, source, toolNames }) => ({
      id: def.id, name: def.name, description: def.description, version: def.version, category: def.category ?? 'geral',
      permissions: def.permissions ?? [], settings: def.settings ?? [], tools: toolNames,
      connection: def.connection ? { label: def.connection.label, provider: def.connection.provider, setupUrl: def.connection.setupUrl ?? null } : null,
      hooks: Object.keys(def.hooks ?? {}), specTools: !!def.specTools, defaultEnabled: !!def.defaultEnabled, source,
      feature: def.feature ?? null, licensed: this.licensed(def.id), signIn: def.signIn ? { label: typeof def.signIn.label === 'string' ? def.signIn.label : def.name } : null,
      retriever: def.retriever ? { label: def.retriever.label ?? def.name, description: def.retriever.description ?? '' } : null,
      global: this.store.getPluginGlobal(def.id), mode: this.networkMode(def.id), locked: this.lockedSettings(def.id),
    }))
  }

  get(id) { return this.plugins.get(id)?.def }

  // ── network (rede) layer ───────────────────────────────────────────────────
  // One state per plugin, chosen by the network admin:
  //   blocked     no client sees it
  //   available   a client may turn it on (starts off)
  //   default_on  on for clients that never touched it; a client may turn it off
  //   required    on for every client, no switch (the network wins over the client)
  // Plus `locked`: setting keys the network fixes for every client.

  /** @returns {Record<string, { mode?: string, locked?: string[] }>} */
  networkPlugins() { return this.store.getSetting('network_plugins', {}) }

  /** @returns {'blocked'|'available'|'default_on'|'required'} */
  networkMode(pluginId) {
    const def = this.get(pluginId)
    if (!def) return 'blocked'
    if (!this.store.getPluginGlobal(pluginId).allowed) return 'blocked'
    if ((this.store.getSetting('global_policy', {}).deniedPlugins ?? []).includes(pluginId)) return 'blocked'
    const m = this.networkPlugins()[pluginId]?.mode
    if (NETWORK_MODES.includes(m) && m !== 'blocked') return m
    return def.defaultEnabled ? 'default_on' : 'available'
  }

  /** Setting keys the network fixed for every client. Secrets and network-only fields cannot be locked. */
  lockedSettings(pluginId) {
    const def = this.get(pluginId)
    const keys = this.networkPlugins()[pluginId]?.locked ?? []
    return keys.filter(k => (def?.settings ?? []).some(f => f.key === k && f.type !== 'secret' && f.scope !== 'global' && !f.managed))
  }

  /**
   * Change a plugin's network state. Nothing changes for an existing client in
   * silence: before the mode changes, every client that never toggled the
   * plugin gets an explicit row with the state it has now. The new default
   * then reaches only clients created afterwards. `required` and `blocked`
   * are the exceptions by design: they are the network deciding for everyone.
   */
  async setNetworkPlugin(pluginId, { mode, locked } = {}) {
    const def = this.get(pluginId)
    if (!def) throw new Error(`unknown plugin ${pluginId}`)
    const before = this.networkMode(pluginId)
    const all = this.networkPlugins()
    const entry = { ...(all[pluginId] ?? {}) }
    if (mode !== undefined && mode !== before) {
      if (!NETWORK_MODES.includes(mode)) throw new Error(`estado inválido: ${mode}`)
      // Every client keeps what it has right now: leaving `required` leaves it
      // on everywhere, leaving `blocked` leaves it off everywhere, and between
      // available/default_on only clients that never chose get a row written.
      for (const t of this.store.listTenants()) {
        const row = this.store.getTenantPlugin(t.id, pluginId)
        if (before === 'required' || before === 'blocked') await this.store.setTenantPlugin(t.id, pluginId, { enabled: before === 'required', settings: row?.settings ?? {} })
        else if (!row) await this.store.setTenantPlugin(t.id, pluginId, { enabled: before === 'default_on', settings: {} })
      }
      await this.store.setPluginGlobal(pluginId, { allowed: mode !== 'blocked' })
      if (mode !== 'blocked') {
        const gp = this.store.getSetting('global_policy', {})
        if ((gp.deniedPlugins ?? []).includes(pluginId)) await this.store.setSetting('global_policy', { ...gp, deniedPlugins: gp.deniedPlugins.filter(x => x !== pluginId) })
        entry.mode = mode
      }
    }
    if (locked !== undefined) {
      const ok = new Set((def.settings ?? []).filter(f => f.type !== 'secret' && f.scope !== 'global' && !f.managed).map(f => f.key))
      entry.locked = [...new Set(locked)].filter(k => ok.has(k))
    }
    await this.store.setSetting('network_plugins', { ...all, [pluginId]: entry })
  }

  /**
   * Does the edition allow this plugin? A plugin that names a licence `feature`
   * is off everywhere without it. No edition (tests, embedding) allows all.
   */
  licensed(pluginId) {
    const feature = this.get(pluginId)?.feature
    return !feature || !this.edition || hasFeature(this.edition, feature)
  }

  /** Is this plugin usable by this client right now (licence, network state, local enable, both policies)? */
  isEnabled(tenant, pluginId, policy = this.policyFor(tenant)) {
    if (!this.licensed(pluginId)) return false
    const mode = this.networkMode(pluginId)
    if (mode === 'blocked') return false
    if (mode === 'required') return true
    if (policy.deniedPlugins.includes(pluginId)) return false
    const local = this.store.getTenantPlugin(tenant.id, pluginId)
    return local ? local.enabled : mode === 'default_on'
  }

  enabledPlugins(tenant, policy = this.policyFor(tenant)) {
    return [...this.plugins.keys()].filter(id => this.isEnabled(tenant, id, policy)).map(id => this.get(id))
  }

  policyFor(tenant) {
    return effectivePolicy(this.store.getSetting('global_policy', {}), tenant.policy)
  }

  /**
   * defaults ← global ← tenant. A `scope: 'global'` field, or one the network
   * locked, ignores the tenant layer. A `secret` field that a client may set does NOT inherit the global
   * value: a platform credential must not reach code a client configures
   * (an HTTP tool whose URL the client chose, for one).
   */
  settingsFor(tenant, pluginId) {
    const def = this.get(pluginId)
    const out = {}
    const g = this.store.getPluginGlobal(pluginId).settings
    const t = this.store.getTenantPlugin(tenant.id, pluginId)?.settings ?? {}
    const locked = this.lockedSettings(pluginId)
    for (const f of def?.settings ?? []) {
      out[f.key] = f.default
      const inheritsGlobal = f.scope === 'global' || f.type !== 'secret'
      if (inheritsGlobal && g[f.key] !== undefined) out[f.key] = g[f.key]
      if (f.scope !== 'global' && !locked.includes(f.key) && t[f.key] !== undefined) out[f.key] = t[f.key]
    }
    return out
  }

  /** Context handed to plugin code. Built only from roster facts, never from tool arguments. */
  toolContext(def, binding, signal, span) {
    const tenant = this.store.getTenant(binding.tenantId)
    const policy = this.policyFor(tenant)
    // The roster carries the conversation's fields (the store read is async, so not repeated here).
    // Studio searches and connector calls outside a chat have no conversation.
    let conv = binding.conversation
    if (!conv && binding.conversationId) conv = { id: binding.conversationId }
    const pluginId = def.id
    const perms = def.permissions ?? []
    const store = this.store
    const telemetry = this.telemetry
    // Logs and events land inside the calling tool's span (or the hook's turn span).
    const where = span ?? binding.span
    const facets = { tenantId: tenant.id, conversationId: conv?.id, agentSlug: binding.agentSlug, pluginId }
    const logAt = level => (msg, attrs) => {
      const text = String(msg)
      if (level === 'warn' || level === 'error') this.ctx.logger?.warn?.(`[${pluginId}/${tenant.slug}] ${text}`)
      else this.ctx.logger?.info?.(`[${pluginId}/${tenant.slug}] ${text}`)
      const a = attrs && typeof attrs === 'object' ? attrs : attrs === undefined ? undefined : { value: attrs }
      if (where) where.log(level, text, { pluginId, attrs: a })
      else telemetry.log(level, text, { ...facets, attrs: a })
    }
    const log = Object.assign(logAt('info'), { debug: logAt('debug'), info: logAt('info'), warn: logAt('warn'), error: logAt('error') })
    const egress = async (url, init = {}) => {
      let u
      try { u = new URL(String(url)) } catch { /* guardedFetch reports it */ }
      const attrs = { method: String(init.method ?? 'GET').toUpperCase(), host: u?.hostname, path: u?.pathname }
      const sp = where ? where.child('egress.request', { pluginId, attrs }) : telemetry.span('egress.request', { ...facets, attrs })
      try {
        const res = await guardedFetch(url, init, { permissions: perms, policy, signal })
        sp.end({ status: res.status >= 500 ? 'error' : res.status >= 400 ? 'http_error' : 'ok', level: res.status >= 500 ? 'error' : res.status >= 400 ? 'warn' : 'info', attrs: { statusCode: res.status } })
        return res
      } catch (e) {
        const blocked = String(e?.message ?? e).startsWith('egress bloqueado')
        sp.end({ status: blocked ? 'blocked' : 'error', level: blocked ? 'warn' : 'error', message: String(e?.message ?? e), attrs: blocked ? { blocked: String(e.message) } : { error: String(e?.message ?? e) } })
        throw e
      }
    }
    const spec = binding.spec ?? tenant.published ?? tenant.draft
    return {
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      spec,
      // Fixed texts for a visitor, in the CLIENT's language; the plugin's own catalog is plugins/<id>/locales.
      t: translator(spec?.language),
      settings: this.settingsFor(tenant, pluginId),
      conversation: { id: conv?.id, channel: conv?.channel, externalId: conv?.external_id, contactName: conv?.contact_name },
      agentSlug: binding.agentSlug,
      kv: {
        get: async key => { if (!perms.includes('storage')) throw new Error(`${pluginId}: permissão "storage" não declarada`); return store.kvGet(tenant.id, pluginId, key) },
        set: async (key, value) => { if (!perms.includes('storage')) throw new Error(`${pluginId}: permissão "storage" não declarada`); await store.kvSet(tenant.id, pluginId, key, value) },
      },
      fetch: egress,
      accessToken: () => connectionToken(this, tenant, pluginId, { fetchFn: egress }),
      press: {
        addLead: async lead => {
          if (!perms.includes('leads')) throw new Error(`${pluginId}: permissão "leads" não declarada`)
          const saved = await store.addLead(tenant.id, { ...lead, conversationId: conv?.id })
          const row = saved && saved.id != null ? saved : { ...lead, tenant_id: tenant.id, conversation_id: conv?.id }
          await this.notifyLead({ tenant, lead: row })
          return row
        },
        /**
         * This client's knowledge: its own collections and its connector
         * plugins, narrowed to the calling agent's `sources`. Async.
         */
        searchKnowledge: async (q, k = 4, opts = {}) => {
          const kk = Math.min(Math.max(1, k), 8)
          if (!this.knowledge) throw new Error('serviço de conhecimento indisponível')
          const spec = binding.spec ?? tenant.published ?? tenant.draft
          const sources = opts.sources ?? this.knowledge.constructor.agentSources(spec, binding.agentSlug)
          return this.knowledge.search(tenant, q, { k: kk, sources, binding: { ...binding, spec }, signal })
        },
        handoff: async reason => {
          if (!perms.includes('handoff')) throw new Error(`${pluginId}: permissão "handoff" não declarada`)
          if (!conv?.id) throw new Error('handoff só dentro de uma conversa')
          await store.setConversation(tenant.id, conv.id, { status: 'human' })
          await store.addMessage(tenant.id, conv.id, 'system', `Transferido para atendimento humano: ${reason}`)
          await store.audit(`agent:${binding.agentSlug}`, 'conversation.handoff', { tenantId: tenant.id, detail: { conversationId: conv.id, reason } })
        },
      },
      signal,
      /** `ctx.log(msg, attrs?)` is info; `ctx.log.debug/info/warn/error` set the level. Structured: attrs is an object. */
      log,
      /** A custom analytics event, named `<plugin>.<name>` in the telemetry. */
      event: (name, attrs) => {
        const evName = `${pluginId}.${String(name).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 60)}`
        if (where) where.event(evName, { pluginId, attrs })
        else telemetry.event(evName, { ...facets, attrs })
      },
    }
  }

  wrapTool(def, t) {
    // dsh's parameter spec marks requiredness per property (`required: true`).
    const properties = Object.fromEntries(Object.entries(t.parameters ?? {}).map(([k, v]) =>
      [k, (t.required ?? []).includes(k) ? { ...v, required: true } : v]))
    return defineTool({
      name: t.name,
      description: t.description,
      parameters: properties,
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] },
      execute: async (args, exec) => this.executeFor(def, t, args, exec),
    })
  }

  /** Shared by global tools and spec tools. */
  async executeFor(def, t, args, exec) {
    const sid = sessionIdOf(exec.agent)
    const binding = sid ? this.roster.binding(sid) : undefined
    const deny = (reason, extra = {}) => {
      this.telemetry.event('plugin.denied', { level: 'warn', status: 'denied', tenantId: binding?.tenantId, sessionId: sid, agentSlug: binding?.agentSlug, pluginId: def.id, tool: t.name, attrs: { reason, ...extra } })
      return { error: reason }
    }
    if (!binding) return deny(`${t.name} só roda dentro de uma conversa de cliente da plataforma.`)
    const tenant = this.store.getTenant(binding.tenantId)
    const policy = this.policyFor(tenant)
    if (tenant.status !== 'active') return deny('este cliente está pausado.')
    if (!this.isEnabled(tenant, def.id, policy)) return deny(`o plugin ${def.name} não está ativo para ${tenant.name}.`)
    if (this.toolDenied(policy, t.name)) return deny(`${t.name} foi bloqueada pela política.`)
    // The span the runtime opened for this call (newest open one with this tool name).
    const span = [...(binding.run?.toolSpans?.values() ?? [])].reverse().find(x => x && !x.ended && x.ctx.tool === t.name) ?? binding.run?.span
    try {
      const out = await t.execute(args ?? {}, this.toolContext(def, binding, exec.signal, span))
      // The harness accepts only lossless JSON: drop `undefined` fields, Dates become strings.
      return out === undefined ? { ok: true } : JSON.parse(JSON.stringify(out))
    } catch (e) {
      const where = span ?? this.telemetry
      const fields = { pluginId: def.id, tool: t.name, attrs: { error: String(e?.message ?? e), stack: String(e?.stack ?? '').slice(0, 4000) } }
      if (span) span.log('error', `tool ${t.name} threw: ${e?.message ?? e}`, fields)
      else where.log('error', `tool ${t.name} threw: ${e?.message ?? e}`, { ...fields, tenantId: tenant.id, sessionId: sid })
      return { error: String(e?.message ?? e) }
    }
  }
}
