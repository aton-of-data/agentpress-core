/**
 * agentpress-platform — the multi-client host, as ONE dsh host row.
 *
 * Mounted in `profiles/press/cordis.patch.yml`. It owns every process
 * singleton (the Postgres store, the roster, the plugin registry, the HTTP
 * routes), provides `ctx.press` to plugins, installs the execution guard, and
 * loads the plugin folders and starter blueprints.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { hashToken } from './tokens.js'
import { PgStore } from './pgstore.js'
import { PluginRegistry } from './plugins.js'
import { TurnRuntime } from './runtime.js'
import { installGuard } from './guard.js'
import { installHttp } from './http.js'
import { importBlueprint, syncManagedBlueprints } from './blueprints.js'
import { OfflineAdapter, OFFLINE_PROVIDER } from './offline.js'
import { ProviderKeys, SETTING as PROVIDER_KEYS } from './provider-keys.js'
import { MIN_CODE, SETUP_DONE } from './first-access.js'
import { ConcurrencyGate } from './limits.js'
import { readLicense } from './edition.js'
import { createCheckin } from './checkin.js'
import { setModelDefaults } from './policy.js'
import providers from './providers.cjs'
import { trimSlashes } from './site.js'
import { KnowledgeService, deferredBackend } from './knowledge.js'
import { KnowledgeAssistant } from './assistant.js'
import { embedderFromEnv } from './embeddings.js'
import { pgBackendFromEnv } from './pgvector.js'
import { closePools, databaseUrl, pgPoolFromEnv } from './db.js'
import { createTelemetry } from './telemetry-host.js'
import { hashPassword, passwordProblem } from './password.js'
import { PLATFORM_VERSION, PRODUCT } from './product.js'
import { requiresProblem } from './semver.js'

export const name = 'press-core'
export const inject = ['webServer', 'agents', 'tools', 'llm']

export const Config = z.object({
  staticRoot: z.string().default('./apps'),
  pluginDirs: z.array(z.string()).default(['./plugins', './ee']),
  blueprintsDir: z.string().default('./blueprints'),
  llmMode: z.union(['auto', 'online', 'deepseek', 'offline']).default('auto'),
  /** Where providers and models are declared. */
  providersFile: z.string().default('./config/providers.yaml'),
  idleMinutes: z.number().default(15),
  historyTurns: z.number().default(6),
  killFile: z.string().default('./KILL'),
  publicUrl: z.string().default('http://127.0.0.1:8787'),
  adminTokenFile: z.string().default('./data/admin-token.txt'),
  disabledPlugins: z.array(z.string()).default([]),
  /** Trust X-Forwarded-For for the client IP. Only behind a reverse proxy you control. */
  trustProxy: z.boolean().default(false),
  /** Public chat: messages per minute per client IP, and per visitor. */
  chatPerMinutePerIp: z.number().default(20),
  chatPerMinutePerVisitor: z.number().default(10),
  /** Turns in flight at once, per client and for the whole process. */
  maxConcurrentTurnsPerTenant: z.number().default(8),
  maxConcurrentTurns: z.number().default(64),
})

export function apply(ctx, config) {
  // The catalog decides which models exist and which have a key right now. Keys come from the
  // environment and, once the store is ready, from Studio (provider-keys.js); `refreshLlm()`
  // recomputes all of it when either changes, so a key pasted in Studio switches the running
  // process from offline to online without a restart.
  const requested = config.llmMode === 'auto' ? (process.env.PRESS_LLM_MODE ?? 'auto') : config.llmMode
  let catalog = providers.loadCatalog({ file: config.providersFile })
  let llmMode = 'offline'
  const computeMode = () => requested === 'offline' || (requested === 'auto' && !catalog.available.length) ? 'offline' : 'online'
  llmMode = computeMode()
  setModelDefaults({ allowedModels: catalog.available.map(m => m.id), tiers: catalog.tiers })
  if (llmMode === 'online' && !catalog.available.length) ctx.logger?.warn?.('press: llmMode=%s but no provider in %s has a key; every turn will fail', requested, catalog.file)
  // Everything on Postgres (clients, users, versions and releases, conversations,
  // runs, audit, knowledge, telemetry: one database, one pool). The store loads
  // its cached rows asynchronously; HTTP requests and the boot steps below wait
  // for `store.ready`.
  if (!databaseUrl()) {
    throw new Error('press: DATABASE_URL (or POSTGRES_URL) is required. Local: `docker compose up -d postgres` and DATABASE_URL=postgresql://press:press@localhost:5432/press in .env')
  }
  // `listen`: follow other replicas' writes to the cached rows (clients, rollout,
  // settings, plugins) over LISTEN/NOTIFY. Behind a transaction pooler, LISTEN
  // needs a direct URL: PRESS_LISTEN_URL, or the unpooled URL Neon/Vercel set.
  const store = new PgStore({
    pool: undefined, logger: ctx.logger, listen: process.env.PRESS_CACHE_LISTEN !== '0',
    listenUrl: process.env.PRESS_LISTEN_URL || process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING || undefined,
    resyncMs: Number(process.env.PRESS_CACHE_RESYNC_MS) || undefined,
  })
  store.ready = pgPoolFromEnv({ logger: ctx.logger }).then(pool => { store.pool = pool; store.ready = undefined; return store.init() })
  store.ready.catch(e => ctx.logger?.warn?.('press: Postgres unavailable (%s); the platform cannot serve until it is reachable', e?.message ?? e))
  // Telemetry first: everything below records into it. It buffers until its storage is attached.
  const { telemetry } = createTelemetry({ store, logger: ctx.logger })
  telemetry.start(ctx)
  ctx.effect(() => () => store.close())
  const keys = new ProviderKeys({ store, logger: ctx.logger })
  let offlineHandle
  /** Recompute the catalog and mode from the environment + Studio keys, and apply them to the running process. */
  const refreshLlm = () => {
    keys.reload()
    keys.attach(ctx)
    catalog = providers.loadCatalog({ file: config.providersFile, env: keys.effectiveEnv() })
    const before = llmMode
    llmMode = computeMode()
    setModelDefaults({ allowedModels: catalog.available.map(m => m.id), tiers: catalog.tiers })
    if (llmMode === 'offline' && !offlineHandle) offlineHandle = ctx.llm.registerAdapter([OFFLINE_PROVIDER], new OfflineAdapter())
    if (runtime) {
      runtime.opts.catalog = catalog
      runtime.opts.llmMode = llmMode
      // Sessions composed before the change still hold the old model: start them again.
      for (const t of store.listTenants()) runtime.invalidate(t.id)
    }
    if (llmMode !== before) ctx.logger?.info?.('press: llm=%s (%s)', llmMode, catalog.available.map(m => m.id).join(', ') || 'no keys')
  }

  /** @type {TurnRuntime} */
  let runtime
  const roster = { binding: sid => runtime?.binding(sid) }
  const registry = new PluginRegistry(ctx, store, roster)
  registry.telemetry = telemetry
  runtime = new TurnRuntime(ctx, store, registry, { telemetry, llmMode, catalog, idleMs: config.idleMinutes * 60_000, historyTurns: config.historyTurns, killFile: config.killFile })
  runtime.install()
  // Another replica changed a client (a rollout halted, a policy tightened, a plugin
  // turned off): drop the sessions composed from the old state, as the local route would.
  store.onChange(e => {
    if (e.tenantId) runtime.invalidate(e.tenantId)
    else for (const t of store.listTenants()) runtime.invalidate(t.id)
  })
  const channels = new Map()
  /** Turns in flight, shared by the public chat, the playground and every channel plugin. */
  const turns = new ConcurrencyGate({ perKey: config.maxConcurrentTurnsPerTenant, total: config.maxConcurrentTurns })

  if (llmMode === 'offline') offlineHandle = ctx.llm.registerAdapter([OFFLINE_PROVIDER], new OfflineAdapter())
  ctx.effect(() => () => { const h = offlineHandle; offlineHandle = undefined; typeof h === 'function' ? h() : h?.dispose?.() })
  // Another replica saved or removed a key: follow it.
  store.onChange(e => { if ((e.kind === 'setting' && e.key === PROVIDER_KEYS) || e.kind === 'resync') refreshLlm() })

  // ── knowledge: Postgres + pgvector ──
  const embedder = embedderFromEnv(process.env, { logger: ctx.logger })
  // Built-in model: start the one-time download now, not on the first document saved.
  embedder?.warm?.().catch(e => ctx.logger?.warn?.('press: built-in embeddings unavailable (%s); search is lexical until fixed', e?.message ?? e))
  const pgReady = pgBackendFromEnv({ embedder, logger: ctx.logger }).then(async b => { await b.init(); return b })
  pgReady.catch(e => ctx.logger?.warn?.('press: Postgres/pgvector unavailable (%s); knowledge calls will fail until it is fixed', e?.message ?? e))
  ctx.effect(() => () => { void closePools() })
  const knowledge = new KnowledgeService({ store, registry, logger: ctx.logger, backend: deferredBackend(pgReady, { kind: 'pgvector', embedder }) })
  registry.knowledge = knowledge
  // The edition caps projects and agents. A key in the environment wins over one saved in Studio.
  // Read on each use, so a key saved on one replica reaches the others through the settings cache.
  // Re-read each minute too, so a key that expires ends without a restart.
  let licence = { key: undefined, edition: undefined, at: 0 }
  Object.defineProperty(registry, 'edition', {
    configurable: true,
    get() {
      const key = process.env.PRESS_LICENSE_KEY || store.getSetting('license_key', null) || ''
      const now = Date.now()
      if (licence.key !== key || now - licence.at > 60_000) licence = { key, edition: readLicense(key), at: now }
      return licence.edition
    },
  })
  const checkin = createCheckin({ store, registry, logger: ctx.logger })
  ctx.effect(() => () => checkin.stop())
  const assistant = new KnowledgeAssistant({ ctx, store, registry, runtime, knowledge })
  assistant.install()

  ctx.effect(() => ctx.tools.register(runtime.transferTool()))
  installGuard(ctx, { runtime, registry, store, telemetry, killFile: config.killFile })

  /** @type {Map<string, (opts: { deadline: number }) => Promise<unknown>>} */
  const jobs = new Map()
  ctx.effect(() => ctx.provide('press', {
    store, registry, runtime, get llmMode() { return llmMode }, knowledge, telemetry,
    registerPlugin: (def, opts) => registry.registerPlugin(def, opts),
    /** A channel plugin registers how to deliver a human (inbox) reply. */
    registerChannel: (id, channel) => {
      channels.set(id, channel)
      if (typeof channel?.style === 'string' && channel.style.trim()) runtime.channelStyles.set(id, channel.style.trim().slice(0, 1000))
      return () => { channels.delete(id); runtime.channelStyles.delete(id) }
    },
    runTurn: input => runtime.runTurn(input),
    /** Reserve a turn slot for a client; returns a release function, or undefined when the platform is full. */
    tryAcquireTurn: tenantId => turns.tryAcquire(tenantId),
    /**
     * Background work a plugin needs done on a schedule (pick up due cards, poll an inbox).
     * A long-running server also runs it on its own timer; on serverless hosts the only
     * clock is /press/cron/tick, which calls every job with a deadline.
     */
    registerJob: (id, run) => { jobs.set(id, run); return () => jobs.delete(id) },
    publicUrl: trimSlashes(config.publicUrl),
  }))

  /** Boot progress, reported by /press/health: `ready` once the admin, plugins and seed are done. */
  const boot = { ready: false, error: undefined }
  installHttp(ctx, {
    boot, store, registry, runtime, channels, knowledge, assistant, turns, telemetry, jobs, checkin, staticRoot: config.staticRoot, llmMode, catalog, publicUrl: config.publicUrl,
    llm: { get mode() { return llmMode }, get catalog() { return catalog } }, providerKeys: keys, onProviderKeys: refreshLlm,
    limits: {
      trustProxy: config.trustProxy || process.env.PRESS_TRUST_PROXY === '1',
      chatPerMinutePerIp: config.chatPerMinutePerIp, chatPerMinutePerVisitor: config.chatPerMinutePerVisitor,
      maxConcurrentTurnsPerTenant: config.maxConcurrentTurnsPerTenant, maxConcurrentTurns: config.maxConcurrentTurns,
    },
  })

  // ── bootstrap: the first platform admin ───────────────────────────────────
  const bootstrap = async () => {
    await store.ready
    // Keys saved in Studio live in the database: a cold start (serverless) picks them up here.
    refreshLlm()
    const ed = registry.edition
    if (ed.problem) ctx.logger?.warn?.('press: licence key ignored (%s); running as %s', ed.problem, ed.label)
    else ctx.logger?.info?.('press: edition %s%s', ed.label, ed.grace ? ' (expired, in grace period)' : '')
    // E-mail + password admin from the environment (on-premise and Vercel): no token to
    // copy around. The password is applied while the account has none (first boot), or
    // again when PRESS_ADMIN_PASSWORD_RESET=1; afterwards it is changed in Studio.
    const adminEmail = String(process.env.PRESS_ADMIN_EMAIL ?? '').trim().toLowerCase()
    const adminPassword = process.env.PRESS_ADMIN_PASSWORD ?? ''
    if (adminEmail && adminPassword) {
      const problem = passwordProblem(adminPassword)
      if (problem) ctx.logger?.warn?.('press: PRESS_ADMIN_PASSWORD ignored: %s', problem)
      else {
        const existing = await store.getUserByEmail(adminEmail)
        const uid = existing?.id ?? await store.upsertUser({ email: adminEmail, name: 'Administrador', globalRole: 'platform_admin' })
        if (existing && existing.globalRole !== 'platform_admin') await store.upsertUser({ email: adminEmail, globalRole: 'platform_admin' })
        if (!await store.hasPassword(uid) || process.env.PRESS_ADMIN_PASSWORD_RESET === '1') {
          await store.setPasswordHash(uid, await hashPassword(adminPassword))
          await store.audit('system', 'bootstrap.admin_password', { detail: { email: adminEmail, reset: !!existing } })
          ctx.logger?.info?.('press: admin %s can sign in to Studio with the password from PRESS_ADMIN_PASSWORD', adminEmail)
        }
      }
    }
    if ((await store.listUsers()).length > 0) return
    // First access in Studio (PRESS_SETUP_CODE): no placeholder admin and no token file to lose.
    if (String(process.env.PRESS_SETUP_CODE ?? '').length >= MIN_CODE && !store.getSetting(SETUP_DONE, null)) {
      ctx.logger?.info?.('press: waiting for first access in Studio (#/primeiro-acesso)')
      return
    }
    const uid = await store.upsertUser({ email: PRODUCT.adminEmail, name: 'Administrador', globalRole: 'platform_admin' })
    let token = process.env.PRESS_ADMIN_TOKEN
    if (token) await store.addTokenHash(hashToken(token), uid, 'env')
    else token = await store.issueToken(uid, 'bootstrap')
    try { mkdirSync(dirname(resolve(config.adminTokenFile)), { recursive: true }); writeFileSync(config.adminTokenFile, token + '\n', { mode: 0o600 }) } catch (e) { ctx.logger?.warn?.('press: could not write %s (%s)', config.adminTokenFile, e?.message ?? e) }
    await store.audit('system', 'bootstrap.admin', { detail: { email: PRODUCT.adminEmail } })
    ctx.logger?.info?.('press: first admin created; token written to %s', config.adminTokenFile)
  }

  // ── plugin folders (built-ins + whatever a developer drops in) ───────────
  const loadPlugins = async () => {
    for (const dir of config.pluginDirs) {
      const abs = resolve(dir)
      if (!existsSync(abs)) continue
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('_') || config.disabledPlugins.includes(entry.name)) continue
        const file = join(abs, entry.name, 'index.js')
        if (!existsSync(file)) continue
        try {
          const mod = await import(pathToFileURL(file).href)
          const plugin = mod.default ?? mod
          const incompatible = requiresProblem(plugin?.pressPlugin, PLATFORM_VERSION)
          if (incompatible) {
            ctx.logger?.warn?.('press: plugin %s skipped: %s', entry.name, incompatible)
            store.audit('system', 'plugin.incompatible', { detail: { plugin: entry.name, requires: plugin.pressPlugin.requires, platform: PLATFORM_VERSION } })
            telemetry.log('error', `plugin ${entry.name} skipped: ${incompatible}`, { name: 'plugin.incompatible', pluginId: entry.name })
            continue
          }
          ctx.plugin(plugin, { source: dir === './plugins' ? 'builtin' : dir === './ee' ? 'ee' : dir })
        } catch (e) {
          // One broken plugin must not take the platform down (recovery mode).
          ctx.logger?.warn?.('press: plugin %s failed to load: %s', entry.name, e?.stack ?? e)
          store.audit('system', 'plugin.load_failed', { detail: { plugin: entry.name, error: String(e?.message ?? e) } })
          telemetry.log('error', `plugin ${entry.name} failed to load: ${e?.message ?? e}`, { name: 'plugin.load_failed', pluginId: entry.name, attrs: { stack: String(e?.stack ?? '').slice(0, 4000) } })
        }
      }
    }
  }

  // ── first boot: one client per starter blueprint ─────────────────────────
  const seed = async () => {
    if (store.listTenants().length > 0 || !existsSync(config.blueprintsDir)) return
    // The demo blueprints call the local demo API, which is a private address.
    if (process.env.PRESS_DEMO === '1' && !store.getSetting('global_policy')) await store.setSetting('global_policy', { allowPrivateUrls: true })
    for (const f of readdirSync(config.blueprintsDir).filter(f => /\.ya?ml$/.test(f) && !f.startsWith('_')).sort()) {
      try {
        const text = readFileSync(join(config.blueprintsDir, f), 'utf8')
        // Managed blueprints are created by syncManaged right after, with their eval suite.
        if (/^managed:\s*true\s*$/m.test(text)) continue
        const r = await importBlueprint(store, registry, text, { actor: 'system:seed', knowledge })
        ctx.logger?.info?.('press: seeded %s (%d docs)', r.tenant.slug, r.docs)
      } catch (e) {
        ctx.logger?.warn?.('press: blueprint %s failed: %s', f, e?.message ?? e)
        store.audit('system', 'blueprint.seed_failed', { detail: { file: f, error: String(e?.message ?? e) } })
        telemetry.log('error', `blueprint ${f} failed to seed: ${e?.message ?? e}`, { name: 'blueprint.seed_failed', attrs: { file: f } })
      }
    }
  }

  // Managed blueprints (`managed: true` + `version`) follow the repository on every deploy.
  const syncManaged = async () => {
    for (const r of await syncManagedBlueprints(store, registry, config.blueprintsDir, { knowledge, logger: ctx.logger })) {
      ctx.logger?.info?.('press: managed blueprint %s → v%d%s', r.slug, r.version, r.pendingVersion ? ` (awaiting review as version ${r.pendingVersion})` : '')
      runtime?.invalidate?.(store.getTenantBySlug(r.slug)?.id)
    }
  }

  void bootstrap().then(loadPlugins).then(seed).then(syncManaged).then(() => {
    boot.ready = true
    ctx.logger?.info?.('press: ready — store=%s, llm=%s (%s), knowledge=%s%s, %d clients, %d plugins, Studio at %s/press/studio/', store.kind, llmMode, catalog.available.map(m => m.id).join(', ') || 'no keys', knowledge.kind, embedder ? ` + ${embedder.id}` : ' (lexical)', store.listTenants().length, registry.plugins.size, config.publicUrl)
    checkin.start()
  }).catch(e => { boot.ready = true; boot.error = String(e?.message ?? e).slice(0, 200); ctx.logger?.warn?.('press: boot failed: %s', e?.stack ?? e) })
}

