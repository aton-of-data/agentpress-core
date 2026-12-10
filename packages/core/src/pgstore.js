/**
 * The press store on Postgres: same tenant rule (every client row has `tenant_id` and
 * every tenant read takes it as its first argument).
 *
 * Two kinds of method:
 *
 *   CACHED, synchronous reads — settings, tenants, global and per-client
 *   plugin rows. They are small, read on every turn and tool call (policy,
 *   guard, plugin enablement), so they are loaded once by `init()` and kept
 *   in memory, written through on every change.
 *
 *   Several replicas may share one database. Every cached write is announced
 *   with NOTIFY on `press_cache` (scoped to this schema), and a store started
 *   with `listen: true` LISTENs on a dedicated connection and reloads the row
 *   another replica changed, then tells subscribers (`onChange`) so the
 *   runtime drops sessions built from the old spec. Halting a canary on one
 *   replica therefore reaches every replica within one round trip. If the
 *   listener connection drops, it reconnects with backoff and reloads every
 *   cached row (notifications sent while it was away are lost), and a full
 *   resync also runs every `resyncMs` as a safety net.
 *
 *   A suspended serverless instance hears nothing and wakes up with an old
 *   cache. So every cached write also bumps the sequence `press_cache_rev`, and
 *   each request calls `fresh()`, which reloads when that number moved.
 *
 *   Everything else is async (users, tokens, conversations, messages, runs,
 *   leads, outbox, audit, plugin KV): callers `await` every store call.
 *
 * Timestamps are TEXT as `YYYY-MM-DD HH:MM:SS` (UTC) so every
 * consumer (Studio, usage windows, exports) reads one format. JSON columns stay TEXT for the same reason (the audit hash is
 * computed over the exact stored text).
 *
 * Knowledge is not here: with Postgres it lives in pgvector.js.
 *
 * @module
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { hashToken } from './tokens.js'
import { leadKey, REMOVED } from './leads.js'
import { utcStamp } from './time.js'
import { runMigrations, readSchemaVersion } from './migrations.js'
import { PLATFORM_VERSION } from './product.js'

/** NOTIFY channel for cached writes; payloads carry the schema, so stores in other schemas ignore them. */
const CACHE_CHANNEL = 'press_cache'

const NOW = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"

const DDL = `
CREATE TABLE IF NOT EXISTS press_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS press_tenants (
  id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  draft TEXT NOT NULL, published TEXT, published_version INTEGER NOT NULL DEFAULT 0, policy TEXT NOT NULL DEFAULT '{}',
  public_key TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL DEFAULT ${NOW}, updated_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS press_tenant_versions (
  tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE, version INTEGER NOT NULL, spec TEXT NOT NULL,
  note TEXT, published_by TEXT, created_at TEXT NOT NULL DEFAULT ${NOW}, PRIMARY KEY (tenant_id, version)
);
CREATE TABLE IF NOT EXISTS press_users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, global_role TEXT, created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS press_memberships (
  user_id TEXT NOT NULL REFERENCES press_users(id) ON DELETE CASCADE, tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL, PRIMARY KEY (user_id, tenant_id)
);
CREATE TABLE IF NOT EXISTS press_tokens (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES press_users(id) ON DELETE CASCADE, label TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS press_tokens_user ON press_tokens(user_id);
ALTER TABLE press_users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE press_tokens ADD COLUMN IF NOT EXISTS expires_at TEXT;
CREATE TABLE IF NOT EXISTS press_invites (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES press_users(id) ON DELETE CASCADE, created_by TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS press_plugin_global (plugin_id TEXT PRIMARY KEY, allowed BOOLEAN NOT NULL DEFAULT TRUE, settings TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS press_tenant_plugins (
  tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE, plugin_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE, settings TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (tenant_id, plugin_id)
);
CREATE TABLE IF NOT EXISTS press_plugin_kv (
  tenant_id TEXT NOT NULL, plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (tenant_id, plugin_id, key)
);
CREATE TABLE IF NOT EXISTS press_conversations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE, channel TEXT NOT NULL,
  external_id TEXT NOT NULL, contact_name TEXT, agent_slug TEXT, status TEXT NOT NULL DEFAULT 'bot',
  created_at TEXT NOT NULL DEFAULT ${NOW}, updated_at TEXT NOT NULL DEFAULT ${NOW}, UNIQUE (tenant_id, channel, external_id)
);
CREATE INDEX IF NOT EXISTS press_conversations_tenant ON press_conversations(tenant_id, updated_at);
CREATE TABLE IF NOT EXISTS press_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES press_conversations(id) ON DELETE CASCADE, role TEXT NOT NULL, text TEXT NOT NULL,
  agent_slug TEXT, created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_messages_conv ON press_messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS press_memory_sections (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES press_conversations(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  until_message_id BIGINT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_memory_sections_conv ON press_memory_sections(conversation_id, id);
CREATE TABLE IF NOT EXISTS press_agent_sessions (
  session_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, conversation_id TEXT NOT NULL, agent_slug TEXT NOT NULL,
  spec_version TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_agent_sessions_conv ON press_agent_sessions(conversation_id, agent_slug);
CREATE TABLE IF NOT EXISTS press_runs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, conversation_id TEXT, session_id TEXT, agent_slug TEXT, channel TEXT, route TEXT,
  model TEXT, status TEXT NOT NULL, llm_calls INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0, first_token_ms INTEGER, tools TEXT NOT NULL DEFAULT '[]', error TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_runs_tenant ON press_runs(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS press_runs_created ON press_runs(created_at);
CREATE TABLE IF NOT EXISTS press_leads (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id TEXT NOT NULL, conversation_id TEXT,
  name TEXT, phone TEXT, email TEXT, interest TEXT, created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_leads_tenant ON press_leads(tenant_id, id);
CREATE TABLE IF NOT EXISTS press_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id TEXT NOT NULL, channel TEXT NOT NULL, external_id TEXT NOT NULL,
  payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sandbox', created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_outbox_tenant ON press_outbox(tenant_id, channel, external_id, id);
CREATE TABLE IF NOT EXISTS press_audit_log (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, tenant_id TEXT,
  action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS press_audit_tenant ON press_audit_log(tenant_id, seq);
CREATE INDEX IF NOT EXISTS press_audit_action ON press_audit_log(action, at);
ALTER TABLE press_leads ADD COLUMN IF NOT EXISTS company TEXT;
ALTER TABLE press_leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE press_leads ADD COLUMN IF NOT EXISTS removed_at TEXT;
ALTER TABLE press_leads ADD COLUMN IF NOT EXISTS removed_by TEXT;
ALTER TABLE press_leads ADD COLUMN IF NOT EXISTS removed_reason TEXT;
CREATE INDEX IF NOT EXISTS press_leads_email ON press_leads(tenant_id, lower(email));
ALTER TABLE press_tenants ADD COLUMN IF NOT EXISTS rollout TEXT NOT NULL DEFAULT '{}';
ALTER TABLE press_runs ADD COLUMN IF NOT EXISTS spec_version TEXT;
CREATE INDEX IF NOT EXISTS press_runs_version ON press_runs(tenant_id, spec_version, created_at);
ALTER TABLE press_tenant_versions ADD COLUMN IF NOT EXISTS section TEXT;
CREATE TABLE IF NOT EXISTS press_branches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  status TEXT NOT NULL,
  base_version INTEGER NOT NULL DEFAULT 0,
  spec TEXT NOT NULL,
  release_version INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_branches_tenant ON press_branches(tenant_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS press_branches_active ON press_branches(tenant_id, section) WHERE status IN ('open', 'review');
CREATE TABLE IF NOT EXISTS press_cards (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  lane TEXT NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  assignee_slug TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  lead_id BIGINT,
  emails_sent INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  retry_minutes INTEGER NOT NULL DEFAULT 1440,
  next_run_at TEXT,
  locked_until TEXT,
  report TEXT,
  thread TEXT NOT NULL DEFAULT '{}',
  conversation_id TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_cards_tenant ON press_cards(tenant_id, updated_at);
CREATE INDEX IF NOT EXISTS press_cards_due ON press_cards(next_run_at) WHERE lane IN ('backlog', 'waiting');
CREATE UNIQUE INDEX IF NOT EXISTS press_cards_lead ON press_cards(tenant_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE SEQUENCE IF NOT EXISTS press_cache_rev;
CREATE TABLE IF NOT EXISTS press_card_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS press_card_events_card ON press_card_events(tenant_id, card_id, id);
CREATE TABLE IF NOT EXISTS press_findings (
  tenant_id TEXT NOT NULL REFERENCES press_tenants(id) ON DELETE CASCADE, kind TEXT NOT NULL, key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', data JSONB NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT ${NOW}, updated_at TEXT NOT NULL DEFAULT ${NOW}, PRIMARY KEY (tenant_id, kind, key)
);
CREATE INDEX IF NOT EXISTS press_findings_status ON press_findings(tenant_id, kind, status, created_at);
`

/**
 * Release columns on versions (see releases.js). Guarded by a column check and
 * run in one transaction: the backfill must happen exactly once, when the
 * columns appear, because every version created before releases went straight
 * to customers (it "was stable"), and none created after may be marked so.
 */
const RELEASE_COLUMNS = `
ALTER TABLE press_tenant_versions
  ADD COLUMN status TEXT NOT NULL DEFAULT 'approved', ADD COLUMN track TEXT, ADD COLUMN percent INTEGER,
  ADD COLUMN summary TEXT, ADD COLUMN testing TEXT, ADD COLUMN evidence TEXT NOT NULL DEFAULT '{}', ADD COLUMN base_version INTEGER,
  ADD COLUMN reviewed_by TEXT, ADD COLUMN review_note TEXT, ADD COLUMN reviewed_at TEXT, ADD COLUMN promoted_at TEXT;
UPDATE press_tenant_versions SET promoted_at = created_at;
CREATE INDEX IF NOT EXISTS press_tenant_versions_status ON press_tenant_versions(tenant_id, status);
`

export { utcStamp } from './time.js'

const json = (v, d) => {
  if (v === null || v === undefined) return d
  try { return JSON.parse(v) } catch { return d }
}
const normalizeEmail = e => String(e ?? '').trim().toLowerCase()

/** int8 (counts, identity ids) and numeric (sums) as JS numbers, for THIS store's queries only. */
let TYPES
async function typesFor() {
  if (TYPES) return TYPES
  const { default: pg } = await import('pg')
  TYPES = { getTypeParser: (oid, format) => (oid === 20 || oid === 1700 ? v => (v === null ? null : Number(v)) : pg.types.getTypeParser(oid, format)) }
  return TYPES
}

export class PgStore {
  /** @param {{ pool: import('pg').Pool, logger?: any }} o */
  /**
   * @param {{ pool: import('pg').Pool, logger?: any, listen?: boolean, listenUrl?: string, resyncMs?: number, migrations?: import('./migrations.js').Migration[] }} o
   *   `listen`: follow other replicas' cached writes (production). `listenUrl`:
   *   a DIRECT connection for LISTEN when `pool` goes through a transaction
   *   pooler (PgBouncer / Neon pooled URLs drop LISTEN).
   */
  constructor({ pool, logger, listen = false, listenUrl, resyncMs, migrations }) {
    resyncMs ??= 5 * 60_000
    this.kind = 'postgres'
    /** Only tests pass a list; the default is MIGRATIONS. */
    this.migrations = migrations
    this.pool = pool
    this.logger = logger
    /** Who sent a notification: a replica ignores its own. */
    this.instanceId = randomUUID()
    this.sync = { listen, listenUrl, resyncMs, client: undefined, timer: undefined, retry: undefined, closed: false, schema: undefined, connected: false }
    this.subscribers = new Set()
    this.settings = new Map()
    this.tenants = new Map()
    this.pluginGlobal = new Map()
    this.tenantPlugins = new Map()
    this.auditQueue = Promise.resolve()
    this.ready = undefined
    /** `press_cache_rev` this cache reflects. */
    this.rev = -1
    this.reloading = undefined
  }

  /** Create the tables and load the cached rows. Idempotent; every other method waits for it. */
  init() {
    this.ready ??= (async () => {
      this.types = await typesFor()
      await this.#migrate()
      for (const r of (await this.pool.query('SELECT key, value FROM press_settings')).rows) this.settings.set(r.key, json(r.value, undefined))
      for (const r of (await this.pool.query('SELECT * FROM press_tenants')).rows) this.tenants.set(r.id, this.#tenant(r))
      for (const r of (await this.pool.query('SELECT * FROM press_plugin_global')).rows) this.pluginGlobal.set(r.plugin_id, { allowed: r.allowed, settings: json(r.settings, {}) })
      await this.#loadCache()
      this.sync.schema = (await this.pool.query('SELECT current_schema() AS s')).rows[0].s
      if (this.sync.listen) await this.#startListening()
      return this
    })().catch(e => { this.ready = undefined; throw e })
    return this.ready
  }

  /** (Re)load every cached row. Replaces the maps at once, so readers never see a half-loaded cache. */
  async #loadCache() {
    // Read before the rows: a write during the load leaves this number behind, and the next fresh() loads again.
    const rev = await this.#currentRev()
    const [settings, tenants, pluginGlobal, tenantPlugins] = await Promise.all([
      this.pool.query('SELECT key, value FROM press_settings'), this.pool.query('SELECT * FROM press_tenants'),
      this.pool.query('SELECT * FROM press_plugin_global'), this.pool.query('SELECT * FROM press_tenant_plugins'),
    ])
    this.settings = new Map(settings.rows.map(r => [r.key, json(r.value, undefined)]))
    this.tenants = new Map(tenants.rows.map(r => [r.id, this.#tenant(r)]))
    this.pluginGlobal = new Map(pluginGlobal.rows.map(r => [r.plugin_id, { allowed: r.allowed, settings: json(r.settings, {}) }]))
    this.tenantPlugins = new Map(tenantPlugins.rows.map(r => [`${r.tenant_id}|${r.plugin_id}`, { enabled: r.enabled, settings: json(r.settings, {}) }]))
    this.rev = rev
  }

  async #currentRev() {
    const { last_value: v, is_called: used } = (await this.pool.query('SELECT last_value, is_called FROM press_cache_rev')).rows[0]
    return used ? Number(v) : 0
  }

  /** Call at the start of a request: one cheap query, and a reload only when another replica changed something. */
  async fresh() {
    await this.init()
    try {
      const rev = await this.#currentRev()
      // Twice at most: a reload already running may have started before the change.
      for (let i = 0; i < 2 && this.rev < rev; i++) await (this.reloading ??= this.#resync('stale').finally(() => { this.reloading = undefined }))
    } catch (e) { this.logger?.warn?.('press: cache check failed: %s', e?.message ?? e) }
  }

  // ── replicas: NOTIFY / LISTEN on cached writes ─────────────────────────────

  /**
   * Called with `{ kind: 'tenant'|'setting'|'plugin_global'|'tenant_plugin'|'resync', tenantId?, key? }`
   * after ANOTHER replica changed a cached row and this one reloaded it.
   * @returns {() => void} unsubscribe
   */
  onChange(fn) { this.subscribers.add(fn); return () => this.subscribers.delete(fn) }

  #emit(event) {
    for (const fn of this.subscribers) {
      try { fn(event) } catch (e) { this.logger?.warn?.('press: cache subscriber failed: %s', e?.message ?? e) }
    }
  }

  /** Tell the other replicas. Never throws: the write already happened, and the periodic resync covers a lost notice. */
  async #announce(kind, id) {
    try {
      const rev = Number((await this.pool.query("SELECT nextval('press_cache_rev') AS v")).rows[0].v)
      // Our own write is already in the cache; a gap means another replica wrote too, and fresh() picks it up.
      if (rev === this.rev + 1) this.rev = rev
      await this.pool.query('SELECT pg_notify($1, $2)', [CACHE_CHANNEL, JSON.stringify({ from: this.instanceId, schema: this.sync.schema, kind, id, rev })])
    } catch (e) { this.logger?.warn?.('press: cache notify failed (%s); other replicas resync within %ds', e?.message ?? e, Math.round(this.sync.resyncMs / 1000)) }
  }

  async #startListening() {
    if (this.sync.resyncMs > 0 && !this.sync.timer) {
      this.sync.timer = setInterval(() => { void this.#resync('periodic') }, this.sync.resyncMs)
      this.sync.timer.unref?.()
    }
    await this.#connectListener(0)
  }

  async #connectListener(attempt) {
    if (this.sync.closed) return
    const { default: pg } = await import('pg')
    const client = new pg.Client(this.sync.listenUrl ? { connectionString: this.sync.listenUrl } : this.pool.options)
    const retry = () => {
      if (this.sync.closed || this.sync.client !== client) return
      this.sync.client = undefined
      this.sync.connected = false
      client.end().catch(() => {})
      const wait = Math.min(30_000, 500 * 2 ** attempt)
      this.logger?.warn?.('press: cache listener lost; reconnecting in %dms', wait)
      this.sync.retry = setTimeout(() => { void this.#connectListener(attempt + 1) }, wait)
      this.sync.retry.unref?.()
    }
    this.sync.client = client
    client.on('error', retry)
    client.on('end', retry)
    client.on('notification', msg => { if (msg.channel === CACHE_CHANNEL) void this.#onNotice(msg.payload) })
    try {
      await client.connect()
      await client.query(`LISTEN ${CACHE_CHANNEL}`)
      this.sync.connected = true
      // Anything announced while we were not listening is lost: reload it all once.
      if (attempt > 0) await this.#resync('reconnect')
      attempt = 0
    } catch (e) {
      this.logger?.warn?.('press: cache listener unavailable (%s); relying on the %ds resync', e?.message ?? e, Math.round(this.sync.resyncMs / 1000))
      retry()
    }
  }

  async #resync(reason) {
    try {
      await this.#loadCache()
      this.#emit({ kind: 'resync', reason })
    } catch (e) { this.logger?.warn?.('press: cache resync failed: %s', e?.message ?? e) }
  }

  async #onNotice(payload) {
    let n
    try { n = JSON.parse(payload) } catch { return }
    if (!n || n.from === this.instanceId || n.schema !== this.sync.schema) return
    try {
      if (n.kind === 'tenant') {
        await this.#reloadTenant(n.id, { announce: false })
        if (!this.tenants.has(n.id)) for (const k of [...this.tenantPlugins.keys()]) if (k.startsWith(`${n.id}|`)) this.tenantPlugins.delete(k)
        this.#emit({ kind: 'tenant', tenantId: n.id })
      } else if (n.kind === 'setting') {
        const r = await this.#one('SELECT value FROM press_settings WHERE key = $1', [n.id])
        if (r) this.settings.set(n.id, json(r.value, undefined)); else this.settings.delete(n.id)
        this.#emit({ kind: 'setting', key: n.id })
      } else if (n.kind === 'plugin_global') {
        const r = await this.#one('SELECT * FROM press_plugin_global WHERE plugin_id = $1', [n.id])
        if (r) this.pluginGlobal.set(n.id, { allowed: r.allowed, settings: json(r.settings, {}) }); else this.pluginGlobal.delete(n.id)
        this.#emit({ kind: 'plugin_global', key: n.id })
      } else if (n.kind === 'tenant_plugin') {
        const [tenantId, pluginId] = String(n.id).split('|')
        const r = await this.#one('SELECT * FROM press_tenant_plugins WHERE tenant_id = $1 AND plugin_id = $2', [tenantId, pluginId])
        if (r) this.tenantPlugins.set(n.id, { enabled: r.enabled, settings: json(r.settings, {}) }); else this.tenantPlugins.delete(n.id)
        this.#emit({ kind: 'tenant_plugin', tenantId, key: pluginId })
      }
      if (n.rev === this.rev + 1) this.rev = n.rev
    } catch (e) { this.logger?.warn?.('press: cache reload after notice failed (%s); the next resync fixes it', e?.message ?? e) }
  }

  /** Health: whether this replica is following the others. */
  syncStatus() { return { listen: this.sync.listen, connected: this.sync.connected, resyncMs: this.sync.resyncMs } }

  async #migrate() {
    const client = await this.pool.connect()
    const q = async (text, values = []) => (await client.query({ text, values, types: this.types })).rows
    try {
      await client.query('BEGIN')
      await runMigrations(q, { platformVersion: PLATFORM_VERSION, migrations: this.migrations, ctx: { ddl: DDL, releases: RELEASE_COLUMNS } })
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally { client.release() }
  }

  /** The schema version recorded in the database. */
  async schemaVersion() {
    await this.init()
    return readSchemaVersion(async (text, values = []) => (await this.pool.query({ text, values, types: this.types })).rows)
  }

  async #q(text, values = []) {
    await this.init()
    return (await this.pool.query({ text, values, types: this.types })).rows
  }

  async #one(text, values) { return (await this.#q(text, values))[0] }

  async #tx(fn) {
    await this.init()
    const client = await this.pool.connect()
    const q = async (text, values = []) => (await client.query({ text, values, types: this.types })).rows
    try {
      await client.query('BEGIN')
      const out = await fn(q)
      await client.query('COMMIT')
      return out
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally { client.release() }
  }

  async ping() { await this.#q('SELECT 1'); return true }
  /** Stop following other replicas. The pool is shared (db.js); the process closes it. */
  async close() {
    this.sync.closed = true
    clearInterval(this.sync.timer)
    clearTimeout(this.sync.retry)
    const c = this.sync.client
    this.sync.client = undefined
    this.sync.connected = false
    if (c) await c.end().catch(() => {})
  }

  // ── settings (cached) ──────────────────────────────────────────────────────
  getSetting(key, dflt) { const v = this.settings.get(key); return v === undefined ? dflt : structuredClone(v) }
  async setSetting(key, value) {
    await this.#q('INSERT INTO press_settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)])
    this.settings.set(key, structuredClone(value))
    await this.#announce('setting', key)
  }

  /** Write `key` only if nobody has: true for the one caller that got it (atomic, across replicas). */
  async claimSetting(key, value) {
    const r = await this.#q('INSERT INTO press_settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO NOTHING RETURNING key', [key, JSON.stringify(value)])
    if (!r.length) return false
    this.settings.set(key, structuredClone(value))
    await this.#announce('setting', key)
    return true
  }
  async deleteSetting(key) {
    await this.#q('DELETE FROM press_settings WHERE key = $1', [key])
    this.settings.delete(key)
    await this.#announce('setting', key)
  }

  // ── tenants (cached) ───────────────────────────────────────────────────────
  #tenant(row) {
    return {
      id: row.id, slug: row.slug, name: row.name, status: row.status,
      draft: json(row.draft, {}), published: json(row.published, null),
      publishedVersion: row.published_version, policy: json(row.policy, {}),
      /** Canary tracks: { alpha?: { version, percent, spec }, beta?: … } (releases.js). */
      rollout: json(row.rollout, {}),
      publicKey: row.public_key, createdAt: row.created_at, updatedAt: row.updated_at,
    }
  }

  /** Refresh one cached client from the database; `announce` tells the other replicas (off when reacting to them). */
  async #reloadTenant(id, { announce = true } = {}) {
    const r = await this.#one('SELECT * FROM press_tenants WHERE id = $1', [id])
    if (r) this.tenants.set(id, this.#tenant(r)); else this.tenants.delete(id)
    if (announce) await this.#announce('tenant', id)
    return this.getTenant(id)
  }

  /** Copies: a caller mutating a tenant object must never change the cache. */
  listTenants() { return [...this.tenants.values()].sort((a, b) => a.name.localeCompare(b.name)).map(t => structuredClone(t)) }
  getTenant(id) { const t = this.tenants.get(id); return t && structuredClone(t) }
  getTenantBySlug(slug) { for (const t of this.tenants.values()) if (t.slug === slug) return structuredClone(t); return undefined }
  getTenantByPublicKey(key) { for (const t of this.tenants.values()) if (t.publicKey === key) return structuredClone(t); return undefined }

  async createTenant({ slug, name, spec, policy = {} }) {
    const id = randomUUID()
    await this.#q('INSERT INTO press_tenants(id, slug, name, draft, policy, public_key) VALUES($1, $2, $3, $4, $5, $6)',
      [id, slug, name, JSON.stringify(spec), JSON.stringify(policy), `pk_${randomBytes(12).toString('hex')}`])
    return this.#reloadTenant(id)
  }

  async updateDraft(id, spec) {
    await this.#q(`UPDATE press_tenants SET draft = $1, name = $2, updated_at = ${NOW} WHERE id = $3`, [JSON.stringify(spec), spec.name ?? this.getTenant(id).name, id])
    await this.#reloadTenant(id)
  }

  async setTenantStatus(id, status) { await this.#q(`UPDATE press_tenants SET status = $1, updated_at = ${NOW} WHERE id = $2`, [status, id]); await this.#reloadTenant(id) }
  async setTenantPolicy(id, policy) { await this.#q(`UPDATE press_tenants SET policy = $1, updated_at = ${NOW} WHERE id = $2`, [JSON.stringify(policy), id]); await this.#reloadTenant(id) }

  /** Remove a client and every row that belongs to it. The audit log keeps its rows. */
  async deleteTenant(id) {
    await this.#tx(async q => {
      for (const table of ['press_card_events', 'press_cards', 'press_plugin_kv', 'press_agent_sessions', 'press_runs', 'press_leads', 'press_outbox', 'press_memory_sections', 'press_messages']) {
        await q(`DELETE FROM ${table} WHERE tenant_id = $1`, [id])
      }
      await q('DELETE FROM press_tenants WHERE id = $1', [id])
    })
    this.tenants.delete(id)
    for (const k of [...this.tenantPlugins.keys()]) if (k.startsWith(`${id}|`)) this.tenantPlugins.delete(k)
    await this.#announce('tenant', id)
  }

  // ── versions and releases (releases.js) ────────────────────────────────────
  /** Lock the client row and return the next version number (pending and rejected ones count). */
  async #nextVersion(q, id) {
    await q('SELECT 1 FROM press_tenants WHERE id = $1 FOR UPDATE', [id])
    return (await q('SELECT coalesce(max(version), 0) + 1 AS v FROM press_tenant_versions WHERE tenant_id = $1', [id]))[0].v
  }

  /** Snapshot the draft as an approved version and make it stable at once (no review). */
  async publish(id, { note, by }) {
    const version = await this.#tx(async q => {
      const v = await this.#nextVersion(q, id)
      await q(`INSERT INTO press_tenant_versions(tenant_id, version, spec, note, published_by, track, base_version, reviewed_at, promoted_at)
        SELECT id, $2, draft, $3, $4, 'stable', published_version, ${NOW}, ${NOW} FROM press_tenants WHERE id = $1`, [id, v, note ?? null, by ?? null])
      await q(`UPDATE press_tenants SET published = draft, published_version = $2, updated_at = ${NOW} WHERE id = $1`, [id, v])
      return v
    })
    await this.#reloadTenant(id)
    return version
  }

  /**
   * Snapshot the draft as a release candidate: `pending` waits for a reviewer,
   * `approved` (no review required) may be rolled out right away.
   * @returns {Promise<number>} the version number
   */
  submitRelease(id, { note, summary, testing, track, percent, by, evidence = {}, status, spec, section }) {
    return this.#tx(async q => {
      const v = await this.#nextVersion(q, id)
      const approved = status === 'approved'
      await q(`INSERT INTO press_tenant_versions(tenant_id, version, spec, note, published_by, status, track, percent, summary, testing, evidence, base_version, review_note, reviewed_at, section)
        SELECT id, $2, COALESCE($12::text, draft), $3, $4, $5, $6, $7, $8, $9, $10, published_version, $11, ${approved ? NOW : 'NULL'}, $13 FROM press_tenants WHERE id = $1`,
      [id, v, note ?? null, by ?? null, approved ? 'approved' : 'pending', track ?? null, percent ?? null, summary ?? null, testing ?? null, JSON.stringify(evidence), approved ? 'revisão não exigida' : null, spec ? JSON.stringify(spec) : null, section ?? null])
      return v
    })
  }

  /** Replace the stored snapshot (a part is rebased onto the stable spec at merge). */
  async replaceReleaseSpec(id, version, spec) {
    await this.#q('UPDATE press_tenant_versions SET spec = $3 WHERE tenant_id = $1 AND version = $2', [id, version, JSON.stringify(spec)])
  }

  /**
   * Close a pending review. `spec` (a part rebased at merge) replaces the
   * snapshot in the same guarded update, so a review that lost the race never
   * rewrites what the winner approved.
   * @returns {Promise<boolean>} false when it was not pending anymore.
   */
  async reviewRelease(id, version, { status, by, note, spec }) {
    const r = await this.#q(`UPDATE press_tenant_versions SET status = $3, reviewed_by = $4, review_note = $5, reviewed_at = ${NOW}, spec = COALESCE($6::text, spec)
      WHERE tenant_id = $1 AND version = $2 AND status = 'pending' RETURNING version`, [id, version, status, by ?? null, note ?? null, spec ? JSON.stringify(spec) : null])
    return r.length > 0
  }

  #version(r, withSpec = false) {
    if (!r) return undefined
    const { spec, ...rest } = r
    return { ...rest, evidence: json(r.evidence, {}), ...(withSpec ? { spec: json(spec, null) } : {}) }
  }

  async listVersions(id) {
    return (await this.#q(`SELECT version, note, published_by, created_at, status, track, percent, summary, testing, evidence, base_version, reviewed_by, review_note, reviewed_at, promoted_at, section
      FROM press_tenant_versions WHERE tenant_id = $1 ORDER BY version DESC`, [id])).map(r => this.#version(r))
  }

  async getVersion(id, version) { return json((await this.#one('SELECT spec FROM press_tenant_versions WHERE tenant_id = $1 AND version = $2', [id, version]))?.spec, null) }
  async getRelease(id, version) { return this.#version(await this.#one('SELECT * FROM press_tenant_versions WHERE tenant_id = $1 AND version = $2', [id, version]), true) }
  async latestRelease(id) { return this.#version(await this.#one('SELECT * FROM press_tenant_versions WHERE tenant_id = $1 ORDER BY version DESC LIMIT 1', [id]), true) }

  // ── section branches: one open or in-review branch per construct part ──────
  #branch(r) {
    if (!r) return undefined
    return {
      id: r.id, tenantId: r.tenant_id, section: r.section, status: r.status, baseVersion: r.base_version,
      spec: json(r.spec, {}), releaseVersion: r.release_version, by: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    }
  }

  async listBranches(tenantId, { active = false } = {}) {
    return (await this.#q(`SELECT * FROM press_branches WHERE tenant_id = $1 ${active ? "AND status IN ('open', 'review')" : ''} ORDER BY updated_at DESC`, [tenantId])).map(r => this.#branch(r))
  }

  async getBranch(tenantId, id) {
    return this.#branch(await this.#one('SELECT * FROM press_branches WHERE tenant_id = $1 AND id = $2', [tenantId, id]))
  }

  /** Open a branch, or return the one already open or in review for this part. */
  async openBranch(tenantId, { section, spec, baseVersion, by }) {
    const existing = await this.#one("SELECT * FROM press_branches WHERE tenant_id = $1 AND section = $2 AND status IN ('open', 'review')", [tenantId, section])
    if (existing) return { branch: this.#branch(existing), created: false }
    const id = randomUUID()
    try {
      await this.#q(`INSERT INTO press_branches(id, tenant_id, section, status, base_version, spec, created_by) VALUES ($1, $2, $3, 'open', $4, $5, $6)`,
        [id, tenantId, section, baseVersion ?? 0, JSON.stringify(spec), by ?? null])
    } catch (e) {
      if (e.code !== '23505') throw e
      const again = await this.#one("SELECT * FROM press_branches WHERE tenant_id = $1 AND section = $2 AND status IN ('open', 'review')", [tenantId, section])
      return { branch: this.#branch(again), created: false }
    }
    return { branch: await this.getBranch(tenantId, id), created: true }
  }

  /** Write the branch and the working draft together. False when the branch is not open. */
  async writeBranch(tenantId, branchId, { spec, draft, name }) {
    const ok = await this.#tx(async q => {
      const updated = await q(`UPDATE press_branches SET spec = $3, updated_at = ${NOW} WHERE tenant_id = $1 AND id = $2 AND status = 'open' RETURNING id`, [tenantId, branchId, JSON.stringify(spec)])
      if (!updated.length) return false
      await q(`UPDATE press_tenants SET draft = $2, name = $3, updated_at = ${NOW} WHERE id = $1`, [tenantId, JSON.stringify(draft), name])
      return true
    })
    if (ok) await this.#reloadTenant(tenantId)
    return ok
  }

  /** Drop an open branch and put the draft back. False when it was not open. */
  async discardBranch(tenantId, branchId, { draft, name }) {
    const ok = await this.#tx(async q => {
      const updated = await q(`UPDATE press_branches SET status = 'discarded', release_version = NULL, updated_at = ${NOW} WHERE tenant_id = $1 AND id = $2 AND status = 'open' RETURNING id`, [tenantId, branchId])
      if (!updated.length) return false
      await q(`UPDATE press_tenants SET draft = $2, name = $3, updated_at = ${NOW} WHERE id = $1`, [tenantId, JSON.stringify(draft), name])
      return true
    })
    if (ok) await this.#reloadTenant(tenantId)
    return ok
  }

  async setBranchStatus(tenantId, branchId, { status, releaseVersion }) {
    await this.#q(`UPDATE press_branches SET status = $3, release_version = $4, updated_at = ${NOW} WHERE tenant_id = $1 AND id = $2`, [tenantId, branchId, status, releaseVersion ?? null])
  }

  /** tenant id → versions waiting for review. With `tenantId`, only that client is counted. */
  async pendingReviews(tenantId) {
    const rows = tenantId
      ? await this.#q("SELECT tenant_id, count(*)::int AS n FROM press_tenant_versions WHERE status = 'pending' AND tenant_id = $1 GROUP BY tenant_id", [tenantId])
      : await this.#q("SELECT tenant_id, count(*)::int AS n FROM press_tenant_versions WHERE status = 'pending' GROUP BY tenant_id")
    return new Map(rows.map(r => [r.tenant_id, r.n]))
  }

  /**
   * Point the audience at versions: `stable` gets everyone outside the tracks.
   * Only approved versions may be served; a version that becomes stable is
   * marked as such forever (rolling back to it later narrows exposure).
   * @param {{ stable: number, alpha?: { version: number, percent: number } | null, beta?: { version: number, percent: number } | null }} next
   */
  async setRollout(id, next) {
    await this.#tx(async q => {
      const [t] = await q('SELECT published_version FROM press_tenants WHERE id = $1 FOR UPDATE', [id])
      const specOf = async v => {
        const r = (await q("SELECT spec FROM press_tenant_versions WHERE tenant_id = $1 AND version = $2 AND status = 'approved'", [id, v]))[0]
        if (!r) throw new Error(`v${v} não está aprovada`)
        return r.spec
      }
      const tracks = {}
      for (const k of ['alpha', 'beta']) if (next[k]) tracks[k] = { version: next[k].version, percent: next[k].percent, spec: json(await specOf(next[k].version), null) }
      if (next.stable !== t.published_version) {
        await q(`UPDATE press_tenants SET published = $2, published_version = $3 WHERE id = $1`, [id, await specOf(next.stable), next.stable])
        await q(`UPDATE press_tenant_versions SET promoted_at = coalesce(promoted_at, ${NOW}) WHERE tenant_id = $1 AND version = $2`, [id, next.stable])
      }
      await q(`UPDATE press_tenants SET rollout = $2, updated_at = ${NOW} WHERE id = $1`, [id, JSON.stringify(tracks)])
    })
    return this.#reloadTenant(id)
  }

  /**
   * Volume, errors, latency and cost per served version (`v7`, `draft:…`):
   * what a canary is judged on.
   */
  runStats(tenantId, { since, specVersion } = {}) {
    const from = since ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ')
    return this.#q(`SELECT spec_version, count(*)::int AS runs, (count(*) FILTER (WHERE status = 'error'))::int AS errors, count(DISTINCT conversation_id)::int AS conversations,
      coalesce(avg(latency_ms), 0)::float8 AS avg_latency_ms, coalesce(sum(cost_usd), 0)::float8 AS cost_usd
      FROM press_runs WHERE tenant_id = $1 AND created_at >= $2 AND spec_version IS NOT NULL${specVersion ? ' AND spec_version = $3' : ''}
      GROUP BY spec_version`, specVersion ? [tenantId, from, specVersion] : [tenantId, from])
  }

  /** Same numbers as runStats, one row per (agent, version). */
  agentRunStats(tenantId, { since } = {}) {
    const from = since ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ')
    return this.#q(`SELECT agent_slug, spec_version, count(*)::int AS runs, (count(*) FILTER (WHERE status = 'error'))::int AS errors, count(DISTINCT conversation_id)::int AS conversations,
      coalesce(avg(latency_ms), 0)::float8 AS avg_latency_ms, coalesce(sum(cost_usd), 0)::float8 AS cost_usd, max(created_at) AS last_at
      FROM press_runs WHERE tenant_id = $1 AND created_at >= $2 AND spec_version IS NOT NULL AND agent_slug IS NOT NULL
      GROUP BY agent_slug, spec_version`, [tenantId, from])
  }

  // ── users, memberships, tokens ─────────────────────────────────────────────
  async upsertUser({ email, name, globalRole }) {
    const mail = normalizeEmail(email)
    const existing = await this.#one('SELECT * FROM press_users WHERE email = $1', [mail])
    if (existing) {
      await this.#q('UPDATE press_users SET name = $1, global_role = $2 WHERE id = $3', [name ?? existing.name, globalRole === undefined ? existing.global_role : globalRole, existing.id])
      return existing.id
    }
    const id = randomUUID()
    await this.#q('INSERT INTO press_users(id, email, name, global_role) VALUES($1, $2, $3, $4)', [id, mail, name ?? mail, globalRole ?? null])
    return id
  }

  async ensureUser({ email, name }) {
    const mail = normalizeEmail(email)
    const existing = await this.#one('SELECT id FROM press_users WHERE email = $1', [mail])
    if (existing) return { id: existing.id, created: false }
    const id = randomUUID()
    const r = await this.#q('INSERT INTO press_users(id, email, name, global_role) VALUES($1, $2, $3, NULL) ON CONFLICT (email) DO NOTHING RETURNING id', [id, mail, String(name || mail).slice(0, 120)])
    if (r.length) return { id, created: true }
    return { id: (await this.#one('SELECT id FROM press_users WHERE email = $1', [mail])).id, created: false }
  }

  async getUserByEmail(email) {
    const r = await this.#one('SELECT id FROM press_users WHERE email = $1', [normalizeEmail(email)])
    return r ? this.getUser(r.id) : undefined
  }

  async countGlobalRole(role) { return (await this.#one('SELECT count(*) AS n FROM press_users WHERE global_role = $1', [role])).n }

  async getUser(id) {
    const u = await this.#one('SELECT * FROM press_users WHERE id = $1', [id])
    if (!u) return undefined
    const memberships = await this.#q('SELECT tenant_id, role FROM press_memberships WHERE user_id = $1', [id])
    return { id: u.id, email: u.email, name: u.name, globalRole: u.global_role, memberships: Object.fromEntries(memberships.map(m => [m.tenant_id, m.role])) }
  }

  async listUsers() {
    const users = await this.#q('SELECT * FROM press_users ORDER BY email')
    const ms = await this.#q('SELECT user_id, tenant_id, role FROM press_memberships')
    return users.map(u => ({ id: u.id, email: u.email, name: u.name, globalRole: u.global_role, memberships: Object.fromEntries(ms.filter(m => m.user_id === u.id).map(m => [m.tenant_id, m.role])) }))
  }

  listTenantMembers(tenantId) {
    return this.#q('SELECT u.id, u.email, u.name, m.role FROM press_memberships m JOIN press_users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.email', [tenantId])
  }

  async setMembership(userId, tenantId, role) {
    if (role === null) { await this.#q('DELETE FROM press_memberships WHERE user_id = $1 AND tenant_id = $2', [userId, tenantId]); return }
    await this.#q('INSERT INTO press_memberships(user_id, tenant_id, role) VALUES($1, $2, $3) ON CONFLICT(user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role', [userId, tenantId, role])
  }

  async deleteUser(id) { await this.#q('DELETE FROM press_users WHERE id = $1', [id]) }

  /**
   * @param {{ ttlDays?: number }} [opts]  a session token from sign-in expires; an access token does not.
   * @returns {Promise<string>} the plaintext token, shown once. Only its hash is stored.
   */
  async issueToken(userId, label, { ttlDays } = {}) {
    const token = `ap_${randomBytes(24).toString('base64url')}`
    const expires = ttlDays ? new Date(Date.now() + ttlDays * 86_400_000).toISOString().slice(0, 19).replace('T', ' ') : null
    await this.#q('INSERT INTO press_tokens(hash, user_id, label, expires_at) VALUES($1, $2, $3, $4)', [hashToken(token), userId, label ?? null, expires])
    return token
  }

  // ── passwords (Studio sign-in with e-mail + password) ──────────────────────
  async setPasswordHash(userId, hash) { await this.#q('UPDATE press_users SET password_hash = $1 WHERE id = $2', [hash, userId]) }
  /** @returns {Promise<{ id: string, hash: string|null }|undefined>} */
  async passwordHashFor(email) {
    const r = await this.#one('SELECT id, password_hash FROM press_users WHERE email = $1', [normalizeEmail(email)])
    return r ? { id: r.id, hash: r.password_hash } : undefined
  }
  /** Has anybody set a password yet? (First access is open only while nobody has.) */
  /** Does any user account exist at all? (First access is open only on an installation with none.) */
  async anyUser() { return !!(await this.#one('SELECT 1 AS x FROM press_users LIMIT 1')) }
  async anyPassword() { return !!(await this.#one('SELECT 1 AS x FROM press_users WHERE password_hash IS NOT NULL LIMIT 1')) }
  async hasPassword(userId) { return !!(await this.#one('SELECT password_hash FROM press_users WHERE id = $1', [userId]))?.password_hash }

  /** Register a token whose plaintext the operator chose (PRESS_ADMIN_TOKEN). */
  async addTokenHash(hash, userId, label) {
    await this.#q('INSERT INTO press_tokens(hash, user_id, label) VALUES($1, $2, $3) ON CONFLICT (hash) DO NOTHING', [hash, userId, label ?? null])
  }

  async userForToken(token) {
    const hash = hashToken(token)
    const row = await this.#one(`SELECT user_id FROM press_tokens WHERE hash = $1 AND (expires_at IS NULL OR expires_at > ${NOW})`, [hash])
    if (!row) return undefined
    // At most one write per token per minute: every Studio request authenticates.
    await this.#q(`UPDATE press_tokens SET last_used_at = ${NOW} WHERE hash = $1 AND (last_used_at IS NULL OR last_used_at < to_char((now() - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))`, [hash])
    return this.getUser(row.user_id)
  }

  async revokeToken(token) { await this.#q('DELETE FROM press_tokens WHERE hash = $1', [hashToken(token)]) }
  async revokeUserTokens(userId) { await this.#q('DELETE FROM press_tokens WHERE user_id = $1', [userId]) }

  // ── invitation links (first access without e-mail) ─────────────────────────
  /** A new link replaces any earlier one for the same person. */
  async createInvite(userId, createdBy, { ttlHours = 72 } = {}) {
    const token = `inv_${randomBytes(32).toString('base64url')}`
    const expiresAt = new Date(Date.now() + ttlHours * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')
    await this.#q('DELETE FROM press_invites WHERE user_id = $1', [userId])
    await this.#q('INSERT INTO press_invites(hash, user_id, created_by, expires_at) VALUES($1, $2, $3, $4)', [hashToken(token), userId, createdBy ?? null, expiresAt])
    return { token, expiresAt }
  }
  async userForInvite(token) {
    const row = await this.#one(`SELECT user_id FROM press_invites WHERE hash = $1 AND expires_at > ${NOW}`, [hashToken(String(token))])
    return row ? this.getUser(row.user_id) : undefined
  }
  /** Spends the link: true only for the one caller that removed it (safe across instances). */
  async consumeInvite(token) {
    const r = await this.#one(`DELETE FROM press_invites WHERE hash = $1 AND expires_at > ${NOW} RETURNING user_id`, [hashToken(String(token))])
    return !!r
  }

  // ── plugins (cached) and plugin KV ─────────────────────────────────────────
  getPluginGlobal(pluginId) {
    const r = this.pluginGlobal.get(pluginId)
    return { allowed: r ? r.allowed : true, settings: structuredClone(r?.settings ?? {}) }
  }

  async setPluginGlobal(pluginId, { allowed, settings }) {
    const cur = this.getPluginGlobal(pluginId)
    const next = { allowed: !!(allowed ?? cur.allowed), settings: settings ?? cur.settings }
    await this.#q('INSERT INTO press_plugin_global(plugin_id, allowed, settings) VALUES($1, $2, $3) ON CONFLICT(plugin_id) DO UPDATE SET allowed = EXCLUDED.allowed, settings = EXCLUDED.settings',
      [pluginId, next.allowed, JSON.stringify(next.settings)])
    this.pluginGlobal.set(pluginId, structuredClone(next))
    await this.#announce('plugin_global', pluginId)
  }

  getTenantPlugin(tenantId, pluginId) {
    const r = this.tenantPlugins.get(`${tenantId}|${pluginId}`)
    return r && structuredClone(r)
  }

  listTenantPlugins(tenantId) {
    return [...this.tenantPlugins.entries()].filter(([k]) => k.startsWith(`${tenantId}|`)).map(([k, v]) => ({ pluginId: k.slice(tenantId.length + 1), ...structuredClone(v) }))
  }

  async setTenantPlugin(tenantId, pluginId, { enabled, settings }) {
    const cur = this.getTenantPlugin(tenantId, pluginId) ?? { enabled: false, settings: {} }
    const next = { enabled: !!(enabled ?? cur.enabled), settings: settings ?? cur.settings }
    await this.#q('INSERT INTO press_tenant_plugins(tenant_id, plugin_id, enabled, settings) VALUES($1, $2, $3, $4) ON CONFLICT(tenant_id, plugin_id) DO UPDATE SET enabled = EXCLUDED.enabled, settings = EXCLUDED.settings',
      [tenantId, pluginId, next.enabled, JSON.stringify(next.settings)])
    this.tenantPlugins.set(`${tenantId}|${pluginId}`, structuredClone(next))
    await this.#announce('tenant_plugin', `${tenantId}|${pluginId}`)
  }

  async kvGet(tenantId, pluginId, key) { return json((await this.#one('SELECT value FROM press_plugin_kv WHERE tenant_id = $1 AND plugin_id = $2 AND key = $3', [tenantId, pluginId, key]))?.value, undefined) }
  async kvSet(tenantId, pluginId, key, value) {
    await this.#q('INSERT INTO press_plugin_kv(tenant_id, plugin_id, key, value) VALUES($1, $2, $3, $4) ON CONFLICT(tenant_id, plugin_id, key) DO UPDATE SET value = EXCLUDED.value', [tenantId, pluginId, key, JSON.stringify(value)])
  }

  // ── conversations, messages, agent sessions ───────────────────────────────
  async deleteConversationByExternal(tenantId, channel, externalId) {
    await this.#q('DELETE FROM press_conversations WHERE tenant_id = $1 AND channel = $2 AND external_id = $3', [tenantId, channel, externalId])
  }

  async getOrCreateConversation(tenantId, channel, externalId, contactName) {
    await this.#q('INSERT INTO press_conversations(id, tenant_id, channel, external_id, contact_name) VALUES($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, channel, external_id) DO NOTHING',
      [randomUUID(), tenantId, channel, externalId, contactName ?? null])
    return this.findConversation(tenantId, channel, externalId)
  }

  findConversation(tenantId, channel, externalId) {
    return this.#one('SELECT * FROM press_conversations WHERE tenant_id = $1 AND channel = $2 AND external_id = $3', [tenantId, channel, externalId])
  }

  getConversation(tenantId, id) { return this.#one('SELECT * FROM press_conversations WHERE tenant_id = $1 AND id = $2', [tenantId, id]) }

  listConversations(tenantId, limit = 50) {
    return this.#q(`SELECT c.*, (SELECT text FROM press_messages m WHERE m.conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_text,
      (SELECT count(*) FROM press_messages m WHERE m.conversation_id = c.id) AS message_count
      FROM press_conversations c WHERE c.tenant_id = $1 AND c.channel <> 'task' ORDER BY c.updated_at DESC LIMIT $2`, [tenantId, limit])
  }

  async setConversation(tenantId, id, fields) {
    if (fields.agentSlug !== undefined) await this.#q(`UPDATE press_conversations SET agent_slug = $1, updated_at = ${NOW} WHERE tenant_id = $2 AND id = $3`, [fields.agentSlug, tenantId, id])
    if (fields.status !== undefined) await this.#q(`UPDATE press_conversations SET status = $1, updated_at = ${NOW} WHERE tenant_id = $2 AND id = $3`, [fields.status, tenantId, id])
  }

  async addMessage(tenantId, conversationId, role, text, agentSlug) {
    await this.#q('INSERT INTO press_messages(tenant_id, conversation_id, role, text, agent_slug) VALUES($1, $2, $3, $4, $5)', [tenantId, conversationId, role, text, agentSlug ?? null])
    await this.#q(`UPDATE press_conversations SET updated_at = ${NOW} WHERE id = $1`, [conversationId])
  }

  async listMessages(tenantId, conversationId, limit = 200) {
    return (await this.#q('SELECT id, role, text, agent_slug, created_at FROM press_messages WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY id DESC LIMIT $3', [tenantId, conversationId, limit])).reverse()
  }

  async earliestMessage(tenantId, conversationId) {
    return this.#one('SELECT id, role, text, agent_slug, created_at FROM press_messages WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY id ASC LIMIT 1', [tenantId, conversationId])
  }

  async listMessagesAfter(tenantId, conversationId, afterId = 0, limit = 800) {
    const rows = (await this.#q(`SELECT id, role, text, agent_slug, created_at FROM press_messages
      WHERE tenant_id = $1 AND conversation_id = $2 AND id > $3 ORDER BY id DESC LIMIT $4`, [tenantId, conversationId, afterId, limit])).reverse()
    if (rows.length < limit) return rows
    const first = await this.#one(`SELECT id, role, text, agent_slug, created_at FROM press_messages
      WHERE tenant_id = $1 AND conversation_id = $2 AND id > $3 ORDER BY id ASC LIMIT 1`, [tenantId, conversationId, afterId])
    if (first && first.id < rows[0].id) return [first, ...rows]
    return rows
  }

  async listMemorySections(tenantId, conversationId) {
    return (await this.#q('SELECT id, summary, until_message_id, created_at FROM press_memory_sections WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY id ASC', [tenantId, conversationId]))
      .map(r => ({ id: r.id, summary: r.summary, untilMessageId: r.until_message_id, created_at: r.created_at }))
  }

  async addMemorySection(tenantId, conversationId, { summary, untilMessageId }) {
    await this.#q('INSERT INTO press_memory_sections(tenant_id, conversation_id, summary, until_message_id) VALUES($1, $2, $3, $4)',
      [tenantId, conversationId, summary, untilMessageId])
  }

  async bindSession(sessionId, { tenantId, conversationId, agentSlug, specVersion }) {
    await this.#q(`INSERT INTO press_agent_sessions(session_id, tenant_id, conversation_id, agent_slug, spec_version) VALUES($1, $2, $3, $4, $5)
      ON CONFLICT (session_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, conversation_id = EXCLUDED.conversation_id, agent_slug = EXCLUDED.agent_slug, spec_version = EXCLUDED.spec_version`,
    [sessionId, tenantId, conversationId, agentSlug, String(specVersion)])
  }

  async sessionFor(conversationId, agentSlug, specVersion) {
    return (await this.#one('SELECT session_id FROM press_agent_sessions WHERE conversation_id = $1 AND agent_slug = $2 AND spec_version = $3 ORDER BY created_at DESC LIMIT 1', [conversationId, agentSlug, String(specVersion)]))?.session_id
  }

  async sessionBinding(sessionId) {
    const r = await this.#one('SELECT * FROM press_agent_sessions WHERE session_id = $1', [sessionId])
    return r ? { tenantId: r.tenant_id, conversationId: r.conversation_id, agentSlug: r.agent_slug, specVersion: r.spec_version } : undefined
  }

  // ── runs and usage ─────────────────────────────────────────────────────────
  async recordRun(run) {
    await this.#q(`INSERT INTO press_runs(id, tenant_id, conversation_id, session_id, agent_slug, channel, route, model, status, llm_calls,
      input_tokens, cached_tokens, output_tokens, cost_usd, latency_ms, first_token_ms, tools, error, spec_version)
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`, [
      run.id, run.tenantId, run.conversationId ?? null, run.sessionId ?? null, run.agentSlug ?? null, run.channel ?? null,
      run.route ?? null, run.model ?? null, run.status, run.llmCalls ?? 0, run.inputTokens ?? 0, run.cachedTokens ?? 0,
      run.outputTokens ?? 0, run.costUsd ?? 0, Math.round(run.latencyMs ?? 0), run.firstTokenMs == null ? null : Math.round(run.firstTokenMs), JSON.stringify(run.tools ?? []), run.error ?? null,
      run.specVersion ?? null])
  }

  /** The runs of one conversation (a card's task thread), newest first. */
  async listRunsByConversation(tenantId, conversationId, limit = 30) {
    return (await this.#q('SELECT * FROM press_runs WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY created_at DESC LIMIT $3', [tenantId, conversationId, limit])).map(r => ({ ...r, tools: json(r.tools, []) }))
  }

  async listRuns(tenantId, limit = 100) {
    return (await this.#q('SELECT * FROM press_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2', [tenantId, limit])).map(r => ({ ...r, tools: json(r.tools, []) }))
  }

  /** Spend and volume since a date (default: start of the current month, UTC). */
  async usage(tenantId, since) {
    const from = since ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString().slice(0, 19).replace('T', ' ')
    const sql = `SELECT count(*) AS runs, coalesce(sum(llm_calls),0) AS llm_calls, coalesce(sum(input_tokens),0) AS input_tokens,
      coalesce(sum(cached_tokens),0) AS cached_tokens, coalesce(sum(output_tokens),0) AS output_tokens,
      coalesce(sum(cost_usd),0)::float8 AS cost_usd, coalesce(avg(latency_ms),0)::float8 AS avg_latency_ms
      FROM press_runs WHERE created_at >= $1${tenantId ? ' AND tenant_id = $2' : ''}`
    return this.#one(sql, tenantId ? [from, tenantId] : [from])
  }

  // ── leads and outbox ───────────────────────────────────────────────────────
  /** A contact a person removed stays removed when it shows up again, whatever the source. */
  async addLead(tenantId, lead) {
    const gone = await this.contactBlocked(tenantId, lead)
    return this.#one(`INSERT INTO press_leads(tenant_id, conversation_id, name, phone, email, interest, company, source, removed_at, removed_by, removed_reason)
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [tenantId, lead.conversationId ?? null, lead.name ?? null, lead.phone ?? null, lead.email ?? null, lead.interest ?? null,
      lead.company ?? null, lead.source ?? 'chat', gone?.removed_at ?? null, gone?.removed_by ?? null, gone?.removed_reason ?? null])
  }

  /** Every row of the same contact (see leadKey), newest first. */
  async sameContact(tenantId, lead) {
    const key = leadKey(lead)
    if (!key) return []
    return key.email
      ? this.#q('SELECT * FROM press_leads WHERE tenant_id = $1 AND lower(email) = $2 ORDER BY id DESC', [tenantId, key.email])
      : this.#q('SELECT * FROM press_leads WHERE tenant_id = $1 AND phone = $2 ORDER BY id DESC', [tenantId, key.phone])
  }

  /** The removed row of this contact, if a person took it off the list. Ask before any proactive message. */
  async contactBlocked(tenantId, contact) { return (await this.sameContact(tenantId, contact)).find(r => r.removed_at) }

  getLead(tenantId, id) { return this.#one('SELECT * FROM press_leads WHERE tenant_id = $1 AND id = $2', [tenantId, id]) }

  /** Take the contact off the list, all its rows, and close its open cards. One transaction: no card outlives the removal. */
  async removeLead(tenantId, id, { by, reason } = {}) {
    const lead = await this.getLead(tenantId, id)
    if (!lead) return undefined
    const ids = [lead.id, ...(await this.sameContact(tenantId, lead)).map(r => r.id)]
    await this.#tx(async q => {
      await q(`UPDATE press_leads SET removed_at = ${NOW}, removed_by = $3, removed_reason = $4 WHERE tenant_id = $1 AND id = ANY($2::bigint[]) AND removed_at IS NULL`, [tenantId, ids, by ?? null, reason ?? null])
      const cards = await q(`UPDATE press_cards SET lane = 'failed', next_run_at = NULL, report = $3, updated_at = ${NOW}
        WHERE tenant_id = $1 AND lead_id = ANY($2::bigint[]) AND lane NOT IN ('done', 'failed') RETURNING id`, [tenantId, ids, REMOVED])
      for (const c of cards) await q('INSERT INTO press_card_events(tenant_id, card_id, kind, detail) VALUES($1,$2,$3,$4)', [tenantId, c.id, 'move', JSON.stringify({ lane: 'failed', reason: REMOVED })])
    })
    return this.getLead(tenantId, id)
  }

  /** Back on the list. Closed cards stay closed: a person reopens one on the board. */
  async restoreLead(tenantId, id) {
    const lead = await this.getLead(tenantId, id)
    if (!lead) return undefined
    const ids = [lead.id, ...(await this.sameContact(tenantId, lead)).map(r => r.id)]
    await this.#q('UPDATE press_leads SET removed_at = NULL, removed_by = NULL, removed_reason = NULL WHERE tenant_id = $1 AND id = ANY($2::bigint[])', [tenantId, ids])
    // The block is computed while the lead is removed, but an agent may have written the thread back with it.
    const cards = await this.#q('SELECT * FROM press_cards WHERE tenant_id = $1 AND lead_id = ANY($2::bigint[])', [tenantId, ids])
    for (const c of cards.map(r => this.#card(r))) if (c.thread.blocked === REMOVED) await this.updateCard(tenantId, c.id, { thread: { ...c.thread, blocked: undefined } })
    return this.getLead(tenantId, id)
  }

  /** When the last lead still waiting for its first contact is due. */
  async leadQueueEnd(tenantId) {
    return (await this.#one("SELECT max(next_run_at) AS at FROM press_cards WHERE tenant_id = $1 AND lead_id IS NOT NULL AND lane = 'backlog'", [tenantId]))?.at ?? null
  }

  /** Move the first run of a scheduled card. One statement: a card a worker already took is left alone. */
  async delayCard(tenantId, id, at) {
    await this.#q("UPDATE press_cards SET next_run_at = $3 WHERE tenant_id = $1 AND id = $2 AND lane = 'backlog' AND next_run_at IS NOT NULL", [tenantId, id, at])
  }

  // ── kanban cards (Postgres only) ───────────────────────────────────────────
  #card(row) {
    if (!row) return undefined
    const { lead_removed: removed, ...card } = row
    const thread = json(row.thread, {})
    return { ...card, thread: removed ? { ...thread, blocked: REMOVED } : thread }
  }

  async addCard(tenantId, card) {
    const id = card.id ?? randomUUID()
    await this.#q(`INSERT INTO press_cards(id, tenant_id, lane, title, brief, assignee_slug, source, lead_id, emails_sent, max_attempts, retry_minutes, next_run_at, report, thread, conversation_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [
      id, tenantId, card.lane ?? 'backlog', String(card.title ?? '').slice(0, 200), String(card.brief ?? '').slice(0, 4000),
      card.assigneeSlug ?? null, card.source ?? 'manual', card.leadId ?? null, card.emailsSent ?? 0, card.maxAttempts ?? 3,
      card.retryMinutes ?? 1440, card.nextRunAt === undefined ? utcStamp() : card.nextRunAt, card.report ?? null,
      JSON.stringify(card.thread ?? {}), card.conversationId ?? null,
    ])
    await this.addCardEvent(tenantId, id, 'created', { lane: card.lane ?? 'backlog', source: card.source ?? 'manual' })
    return this.getCard(tenantId, id)
  }

  /** While its lead is removed the card reads as blocked, so a turn already running cannot write to the lead. */
  getCard(tenantId, id) {
    return this.#one(`SELECT c.*, l.removed_at IS NOT NULL AS lead_removed FROM press_cards c
      LEFT JOIN press_leads l ON l.tenant_id = c.tenant_id AND l.id = c.lead_id WHERE c.tenant_id = $1 AND c.id = $2`, [tenantId, id]).then(r => this.#card(r))
  }
  getCardByLead(tenantId, leadId) { return this.#one('SELECT * FROM press_cards WHERE tenant_id = $1 AND lead_id = $2', [tenantId, leadId]).then(r => this.#card(r)) }
  async listCards(tenantId) { return (await this.#q('SELECT * FROM press_cards WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 300', [tenantId])).map(r => this.#card(r)) }

  async updateCard(tenantId, id, patch) {
    const cur = await this.getCard(tenantId, id)
    if (!cur) return undefined
    const next = {
      lane: patch.lane === undefined ? cur.lane : patch.lane,
      title: patch.title === undefined ? cur.title : patch.title,
      brief: patch.brief === undefined ? cur.brief : patch.brief,
      assignee_slug: patch.assigneeSlug === undefined ? cur.assignee_slug : patch.assigneeSlug,
      emails_sent: patch.emailsSent === undefined ? cur.emails_sent : patch.emailsSent,
      max_attempts: patch.maxAttempts === undefined ? cur.max_attempts : patch.maxAttempts,
      retry_minutes: patch.retryMinutes === undefined ? cur.retry_minutes : patch.retryMinutes,
      next_run_at: patch.nextRunAt === undefined ? cur.next_run_at : patch.nextRunAt,
      locked_until: patch.lockedUntil === undefined ? cur.locked_until : patch.lockedUntil,
      report: patch.report === undefined ? cur.report : patch.report,
      thread: patch.thread === undefined ? cur.thread : patch.thread,
      conversation_id: patch.conversationId === undefined ? cur.conversation_id : patch.conversationId,
    }
    // The turn that was running when the lead was removed cannot put the card back in the queue.
    if (cur.thread.blocked === REMOVED && next.lane !== 'done') Object.assign(next, { lane: 'failed', next_run_at: null })
    await this.#q(`UPDATE press_cards SET lane=$1, title=$2, brief=$3, assignee_slug=$4, emails_sent=$5, max_attempts=$6, retry_minutes=$7,
      next_run_at=$8, locked_until=$9, report=$10, thread=$11, conversation_id=$12, updated_at=${NOW} WHERE tenant_id=$13 AND id=$14`, [
      next.lane, next.title, next.brief, next.assignee_slug, next.emails_sent, next.max_attempts, next.retry_minutes,
      next.next_run_at, next.locked_until, next.report, JSON.stringify(next.thread ?? {}), next.conversation_id, tenantId, id,
    ])
    return this.getCard(tenantId, id)
  }

  async addCardEvent(tenantId, cardId, kind, detail = {}) {
    await this.#q('INSERT INTO press_card_events(tenant_id, card_id, kind, detail) VALUES($1,$2,$3,$4)', [tenantId, cardId, kind, JSON.stringify(detail)])
  }

  async listCardEvents(tenantId, cardId) {
    return (await this.#q('SELECT * FROM press_card_events WHERE tenant_id = $1 AND card_id = $2 ORDER BY id', [tenantId, cardId])).map(r => ({ ...r, detail: json(r.detail, {}) }))
  }

  /** Run an idle card now. One statement: a card a worker already took, or one with a date of its own, is left alone. */
  async wakeCard(tenantId, id) {
    return (await this.#q(`UPDATE press_cards SET next_run_at = $3, updated_at = ${NOW} WHERE tenant_id = $1 AND id = $2 AND lane IN ('backlog', 'waiting') AND next_run_at IS NULL RETURNING id`, [tenantId, id, utcStamp()])).length > 0
  }

  // ── findings: what a scout agent found outside and still has to judge ───────
  /** The same key is stored once, whatever happened to it. @returns {Promise<number>} how many are new */
  async addFindings(tenantId, kind, rows) {
    let added = 0
    for (const r of rows) {
      added += (await this.#q('INSERT INTO press_findings(tenant_id, kind, key, status, data) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING key',
        [tenantId, kind, r.key, r.status ?? 'new', JSON.stringify(r.data ?? {})])).length
    }
    return added
  }

  /** Oldest first. */
  listFindings(tenantId, kind, status, limit = 50) {
    return this.#q('SELECT * FROM press_findings WHERE tenant_id = $1 AND kind = $2 AND status = $3 ORDER BY created_at, key LIMIT $4', [tenantId, kind, status, limit])
  }

  /** Rows per status. */
  async countFindings(tenantId, kind) {
    return Object.fromEntries((await this.#q('SELECT status, count(*)::int AS n FROM press_findings WHERE tenant_id = $1 AND kind = $2 GROUP BY status', [tenantId, kind])).map(r => [r.status, Number(r.n)]))
  }

  /** Move one finding, only from the status the caller saw: two workers never both win. @returns the row, or undefined */
  moveFinding(tenantId, kind, key, from, status, data = {}) {
    return this.#one(`UPDATE press_findings SET status = $5, data = data || $6::jsonb, updated_at = ${NOW} WHERE tenant_id = $1 AND kind = $2 AND key = $3 AND status = $4 RETURNING *`,
      [tenantId, kind, key, from, status, JSON.stringify(data)])
  }

  /** One worker, possibly on another replica, gets each due card. A `doing` card whose lock expired lost its worker (crash, timeout) and is taken again. */
  async claimDueCards({ limit = 1, lockMs = 360_000, now = Date.now() } = {}) {
    const at = utcStamp(now)
    const until = utcStamp(now + lockMs)
    const rows = await this.#tx(async q => q(`WITH picked AS (
      SELECT id FROM press_cards
      WHERE next_run_at IS NOT NULL AND next_run_at <= $1
        AND ((lane IN ('backlog', 'waiting') AND (locked_until IS NULL OR locked_until < $1))
          OR (lane = 'doing' AND locked_until < $1))
        AND NOT EXISTS (SELECT 1 FROM press_leads l WHERE l.tenant_id = press_cards.tenant_id AND l.id = press_cards.lead_id AND l.removed_at IS NOT NULL)
      ORDER BY next_run_at
      FOR UPDATE SKIP LOCKED
      LIMIT $2
    )
    UPDATE press_cards c SET lane = 'doing', locked_until = $3, updated_at = ${NOW}
    FROM picked WHERE c.id = picked.id
    RETURNING c.*`, [at, limit, until]))
    return rows.map(r => this.#card(r))
  }

  /** With the board card of each lead, when it has one. */
  listLeads(tenantId, { removed = false, limit = 2000 } = {}) {
    return this.#q(`SELECT l.*, c.id AS card_id, c.lane AS card_lane FROM press_leads l
      LEFT JOIN press_cards c ON c.tenant_id = l.tenant_id AND c.lead_id = l.id
      WHERE l.tenant_id = $1 AND l.removed_at IS ${removed ? 'NOT NULL' : 'NULL'} ORDER BY l.id DESC LIMIT $2`, [tenantId, limit])
  }

  async addOutbox(tenantId, channel, externalId, payload, status = 'sandbox') {
    await this.#q('INSERT INTO press_outbox(tenant_id, channel, external_id, payload, status) VALUES($1, $2, $3, $4, $5)', [tenantId, channel, externalId, JSON.stringify(payload), status])
  }

  async listOutbox(tenantId, channel, externalId) {
    return (await this.#q('SELECT * FROM press_outbox WHERE tenant_id = $1 AND channel = $2 AND external_id = $3 ORDER BY id', [tenantId, channel, externalId])).map(r => ({ ...r, payload: json(r.payload, {}) }))
  }

  // ── audit (append-only, hash-chained) ──────────────────────────────────────
  /**
   * Append one entry. Entries are chained in a transaction holding an
   * advisory lock, so concurrent writers (in this process or a stray second
   * one) can never fork the chain. Callers may fire and forget: entries from
   * this process are also queued, so their order is the call order.
   */
  /** Entries of `action` since an ISO time whose detail contains `needle` (durable sign-in lockout, across instances). */
  async countAuditSince(action, sinceIso, needle) {
    const r = await this.#one('SELECT COUNT(*) AS n FROM press_audit_log WHERE action = $1 AND at > $2 AND strpos(detail, $3) > 0', [action, sinceIso, needle])
    return Number(r?.n ?? 0)
  }

  audit(actor, action, { tenantId = null, detail = {} } = {}) {
    const at = new Date().toISOString()
    const body = JSON.stringify(detail)
    const next = this.auditQueue.then(() => this.#tx(async q => {
      await q("SELECT pg_advisory_xact_lock(hashtext('press_audit_log'))")
      const prev = (await q('SELECT hash FROM press_audit_log ORDER BY seq DESC LIMIT 1'))[0]?.hash ?? 'genesis'
      const hash = createHash('sha256').update(`${prev}|${at}|${actor}|${tenantId}|${action}|${body}`).digest('hex')
      await q('INSERT INTO press_audit_log(at, actor, tenant_id, action, detail, prev_hash, hash) VALUES($1, $2, $3, $4, $5, $6, $7)', [at, actor, tenantId, action, body, prev, hash])
    }))
    // Never rejects: callers fire and forget (a hook failure, a guard denial).
    this.auditQueue = next.catch(e => this.logger?.warn?.('press: audit write failed (%s %s): %s', actor, action, e?.message ?? e))
    return this.auditQueue
  }

  async listAudit(tenantId, limit = 200) {
    const rows = tenantId
      ? await this.#q('SELECT * FROM press_audit_log WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2', [tenantId, limit])
      : await this.#q('SELECT * FROM press_audit_log ORDER BY seq DESC LIMIT $1', [limit])
    return rows.map(r => ({ ...r, detail: json(r.detail, {}) }))
  }

  /**
   * Audit rows oldest first, for an export. `from` and `to` are ISO strings compared with `at`.
   * @param {string | null} tenantId null for every row
   * @param {{ from?: string, to?: string, limit?: number }} [range]
   */
  async exportAudit(tenantId, { from, to, limit = 100_000 } = {}) {
    const where = []
    const args = []
    if (tenantId) { args.push(tenantId); where.push(`tenant_id = $${args.length}`) }
    if (from) { args.push(from); where.push(`at >= $${args.length}`) }
    if (to) { args.push(to); where.push(`at <= $${args.length}`) }
    args.push(limit)
    const rows = await this.#q(`SELECT * FROM press_audit_log${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq LIMIT $${args.length}`, args)
    return rows.map(r => ({ ...r, detail: json(r.detail, {}) }))
  }

  async lastAudit(tenantId, actions) {
    const r = await this.#one('SELECT at, actor, action, detail FROM press_audit_log WHERE tenant_id = $1 AND action = ANY($2) ORDER BY seq DESC LIMIT 1', [tenantId, actions])
    return r ? { ...r, detail: json(r.detail, {}) } : null
  }

  /** @returns {Promise<number | null>} the first broken seq, or null when the chain is intact. */
  async verifyAudit() {
    await this.auditQueue
    let prev = 'genesis'
    for (const r of await this.#q('SELECT * FROM press_audit_log ORDER BY seq')) {
      const hash = createHash('sha256').update(`${prev}|${r.at}|${r.actor}|${r.tenant_id}|${r.action}|${r.detail}`).digest('hex')
      if (r.prev_hash !== prev || r.hash !== hash) return r.seq
      prev = r.hash
    }
    return null
  }
}
