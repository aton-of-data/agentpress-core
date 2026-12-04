/**
 * Telemetry sink on Postgres (DATABASE_URL / POSTGRES_URL), on the process's
 * one shared pool (`db.js`). Table `press_telemetry`, created on first use.
 *
 * Every insert takes a transaction-scoped advisory lock and links the batch
 * to the chain head read INSIDE that transaction, so several processes (or a
 * rolling deploy with two versions up) extend one chain instead of forking it.
 *
 * @module
 */

import { whereClause } from './telemetry.js'

const DDL = `
CREATE TABLE IF NOT EXISTS press_telemetry (
  seq BIGSERIAL PRIMARY KEY,
  ts BIGINT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  level TEXT NOT NULL,
  status TEXT,
  trace_id TEXT,
  span_id TEXT,
  parent_id TEXT,
  tenant_id TEXT,
  conversation_id TEXT,
  session_id TEXT,
  agent_slug TEXT,
  plugin_id TEXT,
  tool TEXT,
  model TEXT,
  duration_ms DOUBLE PRECISION,
  message TEXT,
  attrs JSONB NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  erased BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS press_telemetry_tenant_ts ON press_telemetry (tenant_id, ts DESC);
CREATE INDEX IF NOT EXISTS press_telemetry_trace ON press_telemetry (trace_id) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS press_telemetry_conv ON press_telemetry (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS press_telemetry_name_ts ON press_telemetry (name, ts DESC);
CREATE INDEX IF NOT EXISTS press_telemetry_ts_brin ON press_telemetry USING brin (ts);
CREATE TABLE IF NOT EXISTS press_telemetry_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

/** Any fixed 64-bit key; only telemetry writers take it. */
const LOCK_KEY = 7_350_021_118

const DIALECT = { ph: i => `$${i}`, like: 'ILIKE', attrsText: 'attrs::text' }
const COLS = 'seq, ts, kind, name, level, status, trace_id, span_id, parent_id, tenant_id, conversation_id, session_id, agent_slug, plugin_id, tool, model, duration_ms, message, attrs, content_hash, prev_hash, hash, erased'
const FACET_COLUMNS = { name: 'name', level: 'level', status: 'status', agent: 'agent_slug', tool: 'tool', model: 'model', plugin: 'plugin_id', kind: 'kind' }
const num = v => (v == null ? null : Number(v))

export const fromPgRow = r => ({
  seq: Number(r.seq), ts: Number(r.ts), kind: r.kind, name: r.name, level: r.level, status: r.status, traceId: r.trace_id, spanId: r.span_id,
  parentId: r.parent_id, tenantId: r.tenant_id, conversationId: r.conversation_id, sessionId: r.session_id, agentSlug: r.agent_slug,
  pluginId: r.plugin_id, tool: r.tool, model: r.model, durationMs: num(r.duration_ms), message: r.message, attrs: r.attrs ?? {},
  contentHash: r.content_hash, prevHash: r.prev_hash, hash: r.hash, erased: !!r.erased,
})

export class PgTelemetrySink {
  /** @param {{ pool: import('pg').Pool, logger?: any }} opts */
  constructor({ pool, logger }) {
    this.kind = 'postgres'
    this.pool = pool
    this.logger = logger
    this.ready = undefined
  }

  init() {
    this.ready ??= this.pool.query(DDL).then(() => undefined, e => { this.ready = undefined; throw e })
    return this.ready
  }

  async q(sql, params = []) { await this.init(); return (await this.pool.query(sql, params)).rows }

  async #head(client) {
    const r = (await client.query('SELECT hash FROM press_telemetry ORDER BY seq DESC LIMIT 1')).rows[0]
    if (r) return r.hash
    return (await client.query("SELECT value FROM press_telemetry_meta WHERE key = 'anchor'")).rows[0]?.value ?? 'genesis'
  }

  async lastHash() { await this.init(); return this.#head(this.pool) }
  async getAnchor() { return (await this.q("SELECT value FROM press_telemetry_meta WHERE key = 'anchor'"))[0]?.value ?? null }

  /**
   * @param {object[]} rows
   * @param {(prev: string) => string} link  fills prevHash/hash on every row from `prev`; returns the new head
   */
  async insert(rows, link) {
    await this.init()
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY])
      const head = link(await this.#head(client))
      // One multi-row INSERT per 200 rows (23 params each stays far below the 65535 limit).
      for (let i = 0; i < rows.length; i += 200) {
        const part = rows.slice(i, i + 200)
        const params = []
        const values = part.map(r => {
          const base = params.length
          params.push(r.ts, r.kind, r.name, r.level, r.status, r.traceId, r.spanId, r.parentId, r.tenantId, r.conversationId, r.sessionId,
            r.agentSlug, r.pluginId, r.tool, r.model, r.durationMs, r.message, r.attrsJson, r.contentHash, r.prevHash, r.hash)
          return `(${Array.from({ length: 21 }, (_, k) => `$${base + k + 1}${k === 17 ? '::jsonb' : ''}`).join(', ')})`
        })
        await client.query(`INSERT INTO press_telemetry (ts, kind, name, level, status, trace_id, span_id, parent_id, tenant_id, conversation_id, session_id,
          agent_slug, plugin_id, tool, model, duration_ms, message, attrs, content_hash, prev_hash, hash) VALUES ${values.join(', ')}`, params)
      }
      await client.query('COMMIT')
      return head
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally { client.release() }
  }

  async *iterate() {
    let after = 0
    for (;;) {
      const rows = await this.q(`SELECT ${COLS} FROM press_telemetry WHERE seq > $1 ORDER BY seq LIMIT 5000`, [after])
      for (const r of rows) yield fromPgRow(r)
      if (rows.length < 5000) return
      after = Number(rows[rows.length - 1].seq)
    }
  }

  /** Delete the oldest contiguous prefix (by seq) older than the cutoff and move the anchor. */
  async prune(cutoff) {
    await this.init()
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY])
      const keep = (await client.query('SELECT min(seq) AS s FROM press_telemetry WHERE ts >= $1', [cutoff])).rows[0]?.s
      const last = keep == null
        ? (await client.query('SELECT hash FROM press_telemetry ORDER BY seq DESC LIMIT 1')).rows[0]?.hash
        : (await client.query('SELECT prev_hash AS hash FROM press_telemetry WHERE seq = $1', [keep])).rows[0]?.hash
      const del = keep == null
        ? await client.query('DELETE FROM press_telemetry')
        : await client.query('DELETE FROM press_telemetry WHERE seq < $1', [keep])
      if (del.rowCount && last) {
        await client.query("INSERT INTO press_telemetry_meta(key, value) VALUES('anchor', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [last])
      }
      await client.query('COMMIT')
      return { deleted: del.rowCount ?? 0 }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally { client.release() }
  }

  async eraseTenant(tenantId) {
    await this.init()
    const r = await this.pool.query(`UPDATE press_telemetry SET message = NULL, attrs = '{"_erased":true}'::jsonb, erased = true WHERE tenant_id = $1 AND NOT erased`, [tenantId])
    return r.rowCount ?? 0
  }

  async query(f, limit) {
    const w = whereClause(f, DIALECT)
    const order = f.after != null ? 'ASC' : 'DESC'
    const rows = await this.q(`SELECT ${COLS} FROM press_telemetry ${w.sql} ORDER BY seq ${order} LIMIT ${Number(limit) | 0}`, w.params)
    const out = rows.map(fromPgRow)
    return order === 'ASC' ? out.reverse() : out
  }

  async facets(f) {
    const out = {}
    for (const [k, col] of Object.entries(FACET_COLUMNS)) {
      const w = whereClause({ ...f, [k]: undefined }, DIALECT)
      const rows = await this.q(`SELECT ${col} AS value, count(*) AS n FROM press_telemetry ${w.sql ? `${w.sql} AND` : 'WHERE'} ${col} IS NOT NULL GROUP BY ${col} ORDER BY n DESC LIMIT 15`, w.params)
      out[k] = rows.map(r => ({ value: r.value, count: Number(r.n) }))
    }
    return out
  }

  async aggregates(f, bucketMs) {
    const w = whereClause(f, DIALECT)
    const and = w.sql ? `${w.sql} AND` : 'WHERE'
    const b = `$${w.params.length + 1}::bigint`
    const n = k => `coalesce((attrs->>'${k}')::float8, 0)`
    const [groups, durations, ttft, errors, alerts] = await Promise.all([
      this.q(`SELECT (ts / ${b}) * ${b} AS b, name, status, level, tool, model, agent_slug AS agent, count(*) AS n, sum(duration_ms) AS dur,
        sum(${n('inputTokens')}) AS it, sum(${n('cachedTokens')}) AS ct, sum(${n('outputTokens')}) AS ot, sum(${n('costUsd')}) AS cost
        FROM press_telemetry ${and} kind = 'span' AND name IN ('turn', 'llm.call', 'tool.call') GROUP BY 1, 2, 3, 4, 5, 6, 7`, [...w.params, bucketMs]),
      this.q(`SELECT (ts / ${b}) * ${b} AS b, name, tool, duration_ms AS d FROM press_telemetry ${and} kind = 'span' AND name IN ('turn', 'tool.call')
        AND duration_ms IS NOT NULL ORDER BY seq DESC LIMIT 200000`, [...w.params, bucketMs]),
      this.q(`SELECT (attrs->>'firstTokenMs')::float8 AS v FROM press_telemetry ${and} kind = 'span' AND name = 'turn' AND attrs ? 'firstTokenMs' LIMIT 100000`, w.params),
      this.q(`SELECT name, tool, coalesce(message, attrs->>'error') AS message, count(*) AS n, max(ts) AS last_ts, max(trace_id) AS trace_id
        FROM press_telemetry ${and} level = 'error' GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 10`, w.params),
      this.q(`SELECT ${COLS} FROM press_telemetry ${and} name IN ('monitor.triggered', 'monitor.recovered') ORDER BY seq DESC LIMIT 10`, w.params),
    ])
    return { groups, durations, ttft: ttft.map(r => Number(r.v)).filter(Number.isFinite), errors, alerts: alerts.map(fromPgRow) }
  }

  async info() {
    const r = (await this.q('SELECT count(*) AS n, min(ts) AS oldest FROM press_telemetry'))[0]
    return { rows: Number(r?.n ?? 0), oldestTs: num(r?.oldest) }
  }
}
