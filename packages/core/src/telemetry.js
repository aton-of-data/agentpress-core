/**
 * Telemetry: structured, tamper-evident records of everything an agent does.
 *
 * Three record kinds share ONE shape and ONE table:
 *
 *   span   something with a duration: a turn, an agent run, one model call,
 *          one tool call, a hook, an HTTP request, an outbound fetch
 *   log    a line with a level (a plugin's ctx.log, a failure with its stack)
 *   event  a fact at one instant (routing decision, guard denial, monitor alert)
 *
 * Every record carries the trace context (traceId / spanId / parentId) and the
 * platform facets (tenant, conversation, session, agent, plugin, tool, model),
 * so one customer message can be followed end to end: HTTP request → turn →
 * hooks → agent run → each model call → each tool call → each fetch.
 *
 * Storage is a SINK: Postgres (`telemetry-pg.js`).
 *
 * Privacy: what a customer wrote and what the model answered is CONTENT. The
 * capture mode decides what is kept (`none` | `redacted` | `full`); secrets in
 * attribute keys (authorization, token, api_key, …) are masked in every mode,
 * and `redacted` (the default) scrubs CPF, CNPJ, card numbers, e-mails and
 * phone numbers from every string.
 *
 * Integrity: rows are hash-chained like the audit log. The chain covers the
 * header (time, names, ids, status) and a digest of the content, so erasing a
 * client's content (LGPD) keeps the chain verifiable, while editing, inserting
 * or deleting a row breaks it. Retention pruning moves a recorded anchor. The
 * content digest is over CANONICAL JSON (sorted keys), so a JSONB column that
 * reorders keys verifies the same as a TEXT one.
 *
 * Writes are buffered and flushed in one transaction every `flushMs`, so a
 * turn with ten tool calls costs one commit, not ten. Flushes are serialized:
 * the chain is extended in exactly the order rows are written.
 *
 * @module
 */

import { PRODUCT } from './product.js'
import { createHash, randomBytes } from 'node:crypto'

export const LEVELS = Object.freeze(['debug', 'info', 'warn', 'error'])
export const CAPTURE_MODES = Object.freeze(['none', 'redacted', 'full'])

/** Attribute keys that hold conversation content (subject to the capture mode). */
export const CONTENT_KEYS = Object.freeze(['input', 'output', 'args', 'result', 'prompt', 'system', 'reasoning', 'reply'])
const CONTENT = new Set(CONTENT_KEYS)
const SECRET_KEY = /(authorization|password|passwd|secret|token|api[_-]?key|cookie|signature|credential)/i
/** Columns that are facets. Children inherit INHERITED from their parent span. */
const CONTEXT_FIELDS = ['tenantId', 'conversationId', 'sessionId', 'agentSlug', 'model', 'pluginId', 'tool']
const INHERITED = ['tenantId', 'conversationId', 'sessionId', 'agentSlug', 'model']

const hex = n => randomBytes(n).toString('hex')
/** W3C / OTLP sized ids: 16-byte trace, 8-byte span. */
export const newTraceId = () => hex(16)
export const newSpanId = () => hex(8)

// Order matters: long digit runs first so a card number is not read as a phone.
const PII = [
  [/\b(?:\d[ -]?){14,18}\d\b/g, '[card]'],
  [/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[cnpj]'],
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[cpf]'],
  [/[^\s@<>()"']{1,64}@[^\s@<>()"']{1,190}\.[a-z]{2,}/gi, '[email]'],
  [/(?<!\d)(?:\+?55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[-\s]?\d{4}(?!\d)/g, '[phone]'],
]

/** Credentials recognisable by their provider prefix (OpenAI/Anthropic, Stripe, AWS, Google, GitHub, Slack, AgentPress, JWT). */
const SECRET_VALUE = /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[abprs]-[A-Za-z0-9-]{10,}|ap_[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g

/** Mask credentials pasted into free text. Applied in every capture mode. */
export function scrubSecrets(text, label = '[secret]') {
  return String(text).replace(SECRET_VALUE, label)
}

/** Remove Brazilian personal identifiers and contact data from free text. */
export function scrubPii(text) {
  let s = String(text)
  for (const [re, label] of PII) s = s.replace(re, label)
  return s
}

// NUL is refused by Postgres text/JSONB; other C0 controls are noise in a log.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g
const clean = s => s.replace(CONTROL, '')
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}… [+${s.length - n} chars]` : s)

/**
 * Make a value safe to store: bounded depth/size, secrets masked, content
 * handled per capture mode, PII scrubbed unless mode is `full`.
 * @param {unknown} value
 * @param {{ mode: 'none'|'redacted'|'full', maxContentChars: number, maxStringChars?: number }} opts
 */
export function sanitize(value, opts, key = '', depth = 0) {
  const { mode, maxContentChars, maxStringChars = 1000 } = opts
  if (value === null || value === undefined) return null
  // Counters like "inputTokens" or flags are not credentials.
  if (key && SECRET_KEY.test(key) && value !== '' && typeof value !== 'number' && typeof value !== 'boolean') return '[redacted]'
  if (CONTENT.has(key)) {
    const text = scrubSecrets(clean(typeof value === 'string' ? value : safeJson(value)))
    if (mode === 'none') return `[omitted: ${text.length} chars]`
    return clip(mode === 'full' ? text : scrubPii(text), maxContentChars)
  }
  if (typeof value === 'string') return clip(scrubSecrets(clean(mode === 'full' ? value : scrubPii(value))), maxStringChars)
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return String(value)
  if (value instanceof Error) return sanitize({ name: value.name, message: value.message, stack: value.stack }, opts, key, depth)
  if (depth >= 5) return '[depth]'
  if (Array.isArray(value)) {
    const out = value.slice(0, 50).map(v => sanitize(v, opts, '', depth + 1))
    if (value.length > 50) out.push(`[+${value.length - 50} items]`)
    return out
  }
  if (typeof value === 'object') {
    const out = {}
    let n = 0
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function') continue
      if (++n > 60) { out._truncated = true; break }
      out[clean(k).slice(0, 80)] = sanitize(v, opts, k, depth + 1)
    }
    return out
  }
  return String(value)
}

function safeJson(v) {
  try { return JSON.stringify(v) ?? '' } catch { return String(v) }
}

/** JSON with object keys sorted at every level: the same bytes whatever the storage reordered. */
export function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`
}

const sha = s => createHash('sha256').update(s).digest('hex')

/** Digest of the erasable part of a row: message + attributes. */
export const contentHash = (message, attrs) => sha(`${message ?? ''}\u0000${canonicalJson(attrs ?? {})}`)

/**
 * The chain link for one row. Every header column takes part, so changing a
 * tenant id, a status or a timestamp breaks the chain as surely as changing
 * the content does.
 */
export function rowHash(prev, r) {
  const header = [Number(r.ts), r.kind, r.name, r.level, r.status ?? null, r.traceId ?? null, r.spanId ?? null, r.parentId ?? null,
    r.tenantId ?? null, r.conversationId ?? null, r.sessionId ?? null, r.agentSlug ?? null, r.pluginId ?? null,
    r.tool ?? null, r.model ?? null, r.durationMs == null ? null : Number(r.durationMs), r.contentHash]
  return sha(`${prev}|${JSON.stringify(header)}`)
}

const levelOf = l => (LEVELS.includes(l) ? l : 'info')

// ── query filters (shared by both sinks) ─────────────────────────────────────

/** Column for each filter key. Every one is indexed or cheap to scan within a tenant/time range. */
const FILTER_COLUMNS = { name: 'name', level: 'level', status: 'status', kind: 'kind', agent: 'agent_slug', tool: 'tool', model: 'model', plugin: 'plugin_id', conversation: 'conversation_id', trace: 'trace_id', session: 'session_id' }

/**
 * Build a WHERE clause. `tenantId === undefined` means "every client"
 * (platform roles only; the HTTP layer decides); any other value is enforced.
 * @param {object} f
 * @param {{ ph: (i: number) => string, like: string, attrsText: string }} dialect
 */
export function whereClause(f, dialect, startAt = 1) {
  const parts = []
  const params = []
  const p = v => { params.push(v); return dialect.ph(startAt + params.length - 1) }
  if (f.tenantId !== undefined) parts.push(`tenant_id = ${p(f.tenantId)}`)
  if (f.from != null) parts.push(`ts >= ${p(Number(f.from))}`)
  if (f.to != null) parts.push(`ts < ${p(Number(f.to))}`)
  if (f.after != null) parts.push(`seq > ${p(Number(f.after))}`)
  if (f.before != null) parts.push(`seq < ${p(Number(f.before))}`)
  for (const [k, col] of Object.entries(FILTER_COLUMNS)) {
    const v = f[k]
    if (v === undefined || v === null || v === '') continue
    const list = Array.isArray(v) ? v : String(v).split(',').map(x => x.trim()).filter(Boolean)
    if (list.length === 1) parts.push(`${col} = ${p(list[0])}`)
    else if (list.length > 1) parts.push(`${col} IN (${list.slice(0, 30).map(x => p(x)).join(', ')})`)
  }
  if (f.namePrefix) parts.push(`name ${dialect.like} ${p(`${escapeLike(f.namePrefix)}%`)} ESCAPE '\\'`)
  if (f.q) {
    const term = `%${escapeLike(String(f.q).slice(0, 200))}%`
    parts.push(`(message ${dialect.like} ${p(term)} ESCAPE '\\' OR name ${dialect.like} ${p(term)} ESCAPE '\\' OR ${dialect.attrsText} ${dialect.like} ${p(term)} ESCAPE '\\')`)
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params }
}

const escapeLike = s => String(s).replace(/[\\%_]/g, c => `\\${c}`)

/** The aggregate names metrics are computed from. */
export const METRIC_NAMES = Object.freeze(['turn', 'llm.call', 'tool.call'])

const pct = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))] : null)
const NICE_BUCKETS = [60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 10_800_000, 21_600_000, 43_200_000, 86_400_000]
/** A bucket size that gives ~48 bars for the range. */
export const bucketFor = rangeMs => NICE_BUCKETS.find(b => rangeMs / b <= 60) ?? 86_400_000

/**
 * Turn the sink's raw aggregates into the dashboard model. Shared so both
 * sinks produce byte-identical answers.
 * @param {{ groups: any[], durations: any[], ttft: number[], errors: any[], alerts: any[] }} raw
 */
export function composeMetrics(raw, { from, to, bucketMs }) {
  const start = Math.floor(from / bucketMs) * bucketMs
  const buckets = []
  const byT = new Map()
  for (let t = start; t < to; t += bucketMs) {
    const b = { t, turns: 0, ok: 0, errors: 0, refused: 0, llmCalls: 0, llmErrors: 0, toolCalls: 0, toolErrors: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, p50Ms: null, p95Ms: null }
    buckets.push(b)
    byT.set(t, b)
  }
  const totals = { turns: 0, errors: 0, refused: 0, llmCalls: 0, llmErrors: 0, toolCalls: 0, toolErrors: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0 }
  const tools = new Map()
  const models = new Map()
  const agents = new Map()
  const get = (m, k, init) => { if (!m.has(k)) m.set(k, init()); return m.get(k) }
  for (const g of raw.groups) {
    const n = Number(g.n) || 0
    const b = byT.get(Number(g.b))
    const err = g.status === 'error' || g.level === 'error'
    if (g.name === 'turn') {
      const refused = g.status === 'refused'
      totals.turns += n
      if (err) totals.errors += n
      if (refused) totals.refused += n
      if (b) { b.turns += n; if (err) b.errors += n; else if (refused) b.refused += n; else b.ok += n }
      if (g.agent) {
        const a = get(agents, g.agent, () => ({ agent: g.agent, turns: 0, errors: 0, durSum: 0, costUsd: 0 }))
        a.turns += n; if (err) a.errors += n; a.durSum += Number(g.dur) || 0; a.costUsd += Number(g.cost) || 0
      }
    } else if (g.name === 'llm.call') {
      const it = Number(g.it) || 0, ct = Number(g.ct) || 0, ot = Number(g.ot) || 0, cost = Number(g.cost) || 0
      totals.llmCalls += n; if (err) totals.llmErrors += n
      totals.inputTokens += it; totals.cachedTokens += ct; totals.outputTokens += ot; totals.costUsd += cost
      if (b) { b.llmCalls += n; if (err) b.llmErrors += n; b.inputTokens += it; b.cachedTokens += ct; b.outputTokens += ot; b.costUsd += cost }
      const key = g.model ?? '—'
      const m = get(models, key, () => ({ model: key, calls: 0, errors: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, durSum: 0 }))
      m.calls += n; if (err) m.errors += n; m.inputTokens += it; m.cachedTokens += ct; m.outputTokens += ot; m.costUsd += cost; m.durSum += Number(g.dur) || 0
    } else if (g.name === 'tool.call') {
      totals.toolCalls += n; if (err) totals.toolErrors += n
      if (b) { b.toolCalls += n; if (err) b.toolErrors += n }
      const key = g.tool ?? '—'
      const t = get(tools, key, () => ({ tool: key, calls: 0, errors: 0, durSum: 0, durs: [] }))
      t.calls += n; if (err) t.errors += n; t.durSum += Number(g.dur) || 0
    }
  }
  const turnDurs = new Map()
  const allTurn = []
  for (const d of raw.durations) {
    const v = Number(d.d)
    if (d.name === 'turn') {
      allTurn.push(v)
      const k = Number(d.b)
      if (!turnDurs.has(k)) turnDurs.set(k, [])
      turnDurs.get(k).push(v)
    } else if (d.name === 'tool.call' && tools.has(d.tool ?? '—')) tools.get(d.tool ?? '—').durs.push(v)
  }
  for (const [k, list] of turnDurs) {
    const b = byT.get(k)
    if (!b) continue
    list.sort((x, y) => x - y)
    b.p50Ms = pct(list, 0.5); b.p95Ms = pct(list, 0.95)
  }
  allTurn.sort((x, y) => x - y)
  const ttft = [...raw.ttft].sort((x, y) => x - y)
  const r4 = v => Math.round(v * 10_000) / 10_000
  for (const b of buckets) b.costUsd = r4(b.costUsd)
  return {
    from, to, bucketMs, buckets,
    totals: { ...totals, costUsd: r4(totals.costUsd), p50TurnMs: pct(allTurn, 0.5), p95TurnMs: pct(allTurn, 0.95), ttftP50Ms: pct(ttft, 0.5) },
    byTool: [...tools.values()].map(t => { t.durs.sort((x, y) => x - y); return { tool: t.tool, calls: t.calls, errors: t.errors, avgMs: t.calls ? t.durSum / t.calls : null, p95Ms: pct(t.durs, 0.95) } }).sort((a, b) => b.calls - a.calls),
    byModel: [...models.values()].map(m => ({ model: m.model, calls: m.calls, errors: m.errors, inputTokens: m.inputTokens, cachedTokens: m.cachedTokens, outputTokens: m.outputTokens, costUsd: r4(m.costUsd), avgMs: m.calls ? m.durSum / m.calls : null })).sort((a, b) => b.calls - a.calls),
    byAgent: [...agents.values()].map(a => ({ agent: a.agent, turns: a.turns, errors: a.errors, avgMs: a.turns ? a.durSum / a.turns : null, costUsd: r4(a.costUsd) })).sort((a, b) => b.turns - a.turns),
    topErrors: raw.errors.map(e => ({ name: e.name, tool: e.tool ?? null, message: e.message, count: Number(e.n), lastTs: Number(e.last_ts), traceId: e.trace_id ?? null })),
    alerts: raw.alerts,
  }
}

/** Window stats for monitors: the same numbers the dashboard shows, one bucket. */
export function statsFromMetrics(m) {
  const t = m.totals
  return { turns: t.turns, turnErrors: t.errors, llmCalls: t.llmCalls, llmErrors: t.llmErrors, toolCalls: t.toolCalls, toolErrors: t.toolErrors, costUsd: t.costUsd, p95TurnMs: t.p95TurnMs }
}

// ── spans ────────────────────────────────────────────────────────────────────

export class Span {
  /**
   * @param {Telemetry} t
   * @param {string} name
   * @param {{ parent?: Span, traceId?: string, attrs?: object } & Record<string, any>} [fields]
   */
  constructor(t, name, fields = {}) {
    const { parent, traceId, attrs, ...ctx } = fields
    this.t = t
    this.name = name
    this.traceId = traceId ?? parent?.traceId ?? newTraceId()
    this.spanId = newSpanId()
    this.parentId = parent?.spanId ?? fields.parentId ?? null
    this.ctx = {}
    for (const k of INHERITED) if (parent?.ctx[k] != null) this.ctx[k] = parent.ctx[k]
    for (const k of CONTEXT_FIELDS) if (ctx[k] != null) this.ctx[k] = ctx[k]
    this.attrs = { ...(attrs ?? {}) }
    this.ts = Date.now()
    this.t0 = performance.now()
    this.ended = false
  }

  /** Merge facets (tenantId, agentSlug, …) and/or `attrs`. Returns this. */
  set({ attrs, ...ctx } = {}) {
    for (const k of CONTEXT_FIELDS) if (ctx[k] != null) this.ctx[k] = ctx[k]
    if (attrs) Object.assign(this.attrs, attrs)
    return this
  }

  child(name, fields = {}) { return new Span(this.t, name, { ...fields, parent: this }) }

  /** A log line inside this span. */
  log(level, message, fields = {}) {
    const { attrs, name = 'log', ...ctx } = fields
    this.t.emit({ kind: 'log', name, level, message, traceId: this.traceId, parentId: this.spanId, ...this.ctx, ...ctx, attrs })
  }

  /** A point-in-time event inside this span. */
  event(name, fields = {}) {
    const { attrs, level = 'info', message, status, ...ctx } = fields
    this.t.emit({ kind: 'event', name, level, message, status, traceId: this.traceId, parentId: this.spanId, ...this.ctx, ...ctx, attrs })
  }

  /** Close the span and write it. A second end() is ignored. */
  end({ status = 'ok', level, message, attrs, ...ctx } = {}) {
    if (this.ended) return
    this.ended = true
    this.set({ attrs, ...ctx })
    const lvl = level ?? (status === 'error' ? 'error' : status === 'ok' ? 'info' : 'warn')
    this.t.emit({
      kind: 'span', name: this.name, level: lvl, status, message, ts: this.ts, durationMs: performance.now() - this.t0,
      traceId: this.traceId, spanId: this.spanId, parentId: this.parentId, ...this.ctx, attrs: this.attrs,
    })
  }
}

// ── the service ──────────────────────────────────────────────────────────────

/**
 * @typedef {object} TelemetrySink
 * @property {string} kind                                   'postgres'
 * @property {() => Promise<void>} init
 * @property {(rows: object[], link: (head: string) => string) => Promise<string>} insert   one transaction; returns the new head
 * @property {() => Promise<string>} lastHash
 * @property {() => Promise<string|null>} getAnchor
 * @property {() => AsyncIterable<object>} iterate            rows in seq order, camelCase, attrs parsed
 * @property {(cutoffTs: number) => Promise<{ deleted: number }>} prune   also moves the anchor
 * @property {(tenantId: string) => Promise<number>} eraseTenant
 * @property {(f: object, limit: number) => Promise<object[]>} query       newest first
 * @property {(f: object) => Promise<Record<string, {value:string,count:number}[]>>} facets
 * @property {(f: object, bucketMs: number) => Promise<{ groups: any[], durations: any[], ttft: number[], errors: any[], alerts: any[] }>} aggregates
 * @property {() => Promise<{ rows: number, oldestTs: number|null }>} info
 * @property {() => Promise<void>} [close]
 */

export class Telemetry {
  /**
   * @param {{ sink?: TelemetrySink, settings?: { get(k: string, d: any): any, set(k: string, v: any): void },
   *   audit?: (actor: string, action: string, opts: object) => void, logger?: any, config?: {
   *   captureContent?: 'none'|'redacted'|'full', maxContentChars?: number, retentionDays?: number,
   *   stdout?: boolean, minLevel?: string, flushMs?: number, write?: (line: string) => void } }} [opts]
   */
  constructor({ sink, settings, audit, logger, deferred = false, config = {} } = {}) {
    this.sink = sink
    /** Buffer records until a sink is attached (the host opens Postgres asynchronously). */
    this.deferred = deferred
    this.settingsStore = settings
    this.audit = audit
    this.logger = logger
    this.defaults = { captureContent: 'redacted', maxContentChars: 4000, retentionDays: 14, stdout: false, minLevel: 'debug', flushMs: 500, ...config }
    this.overrides = settings?.get('telemetry', {}) ?? {}
    this.buffer = []
    this.subscribers = new Set()
    this.timer = undefined
    this.lastHash = undefined
    this.flushing = Promise.resolve(0)
    this.write = config.write ?? (line => process.stdout.write(line + '\n'))
    this.dropped = 0
    this.ready = false
  }

  /** Create tables and load the chain head. Records emitted before init() are buffered. */
  async init(sink) {
    if (sink) this.sink = sink
    if (!this.sink) return this
    await this.sink.init()
    this.lastHash = await this.sink.lastHash()
    this.ready = true
    if (this.buffer.length) this.#schedule()
    return this
  }

  /** Effective settings: host config, then what the platform admin saved in Studio. */
  get settings() {
    const s = { ...this.defaults, ...this.overrides }
    if (!CAPTURE_MODES.includes(s.captureContent)) s.captureContent = 'redacted'
    return s
  }

  get storage() { return this.sink?.kind ?? 'none' }

  /** Persist admin overrides (`captureContent`, `retentionDays`, `minLevel`). */
  configure(patch) {
    const next = { ...this.overrides }
    if (patch.captureContent !== undefined) {
      if (!CAPTURE_MODES.includes(patch.captureContent)) throw new Error(`captureContent must be one of ${CAPTURE_MODES.join(' | ')}`)
      next.captureContent = patch.captureContent
    }
    if (patch.retentionDays !== undefined) {
      const d = Number(patch.retentionDays)
      if (!Number.isFinite(d) || d < 1 || d > 400) throw new Error('retentionDays must be between 1 and 400')
      next.retentionDays = Math.trunc(d)
    }
    if (patch.minLevel !== undefined) {
      if (!LEVELS.includes(patch.minLevel)) throw new Error(`minLevel must be one of ${LEVELS.join(' | ')}`)
      next.minLevel = patch.minLevel
    }
    this.overrides = next
    this.settingsStore?.set('telemetry', next)
    return this.settings
  }

  span(name, fields) { return new Span(this, name, fields) }

  log(level, message, fields = {}) {
    const { attrs, name = 'log', ...ctx } = fields
    this.emit({ kind: 'log', name, level, message, ...ctx, attrs })
  }

  event(name, fields = {}) {
    const { attrs, level = 'info', message, status, ...ctx } = fields
    this.emit({ kind: 'event', name, level, message, status, ...ctx, attrs })
  }

  /**
   * Live feed for exporters and monitors. The callback receives each record
   * AFTER sanitization, before it is written. A throwing subscriber is ignored.
   * @returns {() => void}
   */
  subscribe(fn) {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }

  /** Normalize, sanitize, fan out, buffer. Never throws into the caller's code path. */
  emit(raw) {
    try {
      const s = this.settings
      const level = levelOf(raw.level)
      if (LEVELS.indexOf(level) < LEVELS.indexOf(s.minLevel)) return
      const opts = { mode: s.captureContent, maxContentChars: s.maxContentChars }
      const str = (v, n) => (v == null ? null : clean(String(v)).slice(0, n))
      const rec = {
        ts: raw.ts ?? Date.now(),
        kind: ['span', 'log', 'event'].includes(raw.kind) ? raw.kind : 'event',
        name: str(raw.name ?? 'event', 120),
        level,
        status: str(raw.status, 40),
        traceId: str(raw.traceId, 64),
        spanId: str(raw.spanId ?? (raw.kind === 'span' ? newSpanId() : null), 32),
        parentId: str(raw.parentId, 32),
        tenantId: str(raw.tenantId, 64),
        conversationId: str(raw.conversationId, 64),
        sessionId: str(raw.sessionId, 120),
        agentSlug: str(raw.agentSlug, 80),
        pluginId: str(raw.pluginId, 80),
        tool: str(raw.tool, 80),
        model: str(raw.model, 120),
        durationMs: raw.durationMs == null ? null : Math.round(raw.durationMs * 10) / 10,
        message: raw.message == null ? null : sanitize(String(raw.message), opts, '', 0),
        attrs: sanitize(raw.attrs ?? {}, opts) ?? {},
      }
      for (const fn of this.subscribers) {
        try { fn(rec) } catch { /* a broken exporter must not break a turn */ }
      }
      if (s.stdout) {
        try { this.write(JSON.stringify({ '@timestamp': new Date(rec.ts).toISOString(), service: PRODUCT.service, ...rec })) } catch { /* stdout closed */ }
      }
      if (!this.sink && !this.deferred) return
      if (this.buffer.length >= 20_000) { this.buffer.shift(); this.dropped++ }
      this.buffer.push(rec)
      if (this.ready) this.#schedule()
    } catch (e) {
      this.logger?.warn?.('press telemetry: emit failed: %s', e?.message ?? e)
    }
  }

  #schedule() {
    const ms = this.settings.flushMs
    if (ms <= 0) { void this.flush(); return }
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush() }, ms)
    this.timer.unref?.()
  }

  /**
   * Write the buffer in one transaction, extending the hash chain. Flushes run
   * one after another; on failure the rows go back to the front of the buffer
   * and the chain head is unchanged, so the next flush retries them in order.
   * @returns {Promise<number>} rows written
   */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    this.flushing = this.flushing.then(() => this.#flushNow(), () => this.#flushNow())
    return this.flushing
  }

  async #flushNow() {
    if (!this.sink || !this.ready || !this.buffer.length) return 0
    const rows = this.buffer.splice(0, 2000)
    for (const r of rows) {
      r.attrsJson = canonicalJson(r.attrs)
      r.contentHash = contentHash(r.message, r.attrs)
    }
    // The sink calls `link` with the chain head it read inside its write
    // transaction (under a lock on Postgres), so concurrent writers never fork it.
    const link = head => {
      let prev = head
      for (const r of rows) { r.prevHash = prev; r.hash = rowHash(prev, r); prev = r.hash }
      return prev
    }
    try {
      this.lastHash = await this.sink.insert(rows, link)
      if (this.buffer.length) this.#schedule()
      return rows.length
    } catch (e) {
      this.buffer.unshift(...rows)
      this.logger?.warn?.('press telemetry: flush of %d rows to %s failed: %s', rows.length, this.storage, e?.message ?? e)
      if (!this.timer) { this.timer = setTimeout(() => { this.timer = undefined; void this.flush() }, 5_000); this.timer.unref?.() }
      return 0
    }
  }

  /**
   * Walk the chain. A row whose content was erased is checked on its header
   * only (its content digest is kept); every other row is checked in full.
   * @returns {Promise<{ ok: boolean, rows: number, erased: number, brokenAt: number | null, reason?: 'prev_hash_mismatch'|'header_modified'|'content_modified' }>}
   *   prev_hash_mismatch: a row was deleted or inserted; header_modified / content_modified: a row was edited
   */
  async verify() {
    await this.flush()
    let prev = (await this.sink.getAnchor()) ?? 'genesis'
    let rows = 0
    let erased = 0
    for await (const r of this.sink.iterate()) {
      rows++
      if (r.prevHash !== prev) return { ok: false, rows, erased, brokenAt: r.seq, reason: 'prev_hash_mismatch' }
      if (rowHash(prev, r) !== r.hash) return { ok: false, rows, erased, brokenAt: r.seq, reason: 'header_modified' }
      if (r.erased) erased++
      else if (contentHash(r.message, r.attrs) !== r.contentHash) return { ok: false, rows, erased, brokenAt: r.seq, reason: 'content_modified' }
      prev = r.hash
    }
    return { ok: true, rows, erased, brokenAt: null }
  }

  /** Drop rows older than the retention window; the chain re-anchors on the first kept row. */
  async prune(now = Date.now()) {
    await this.flush()
    const cutoff = now - this.settings.retentionDays * 86_400_000
    const r = await this.sink.prune(cutoff)
    if (r.deleted) this.audit?.('system', 'telemetry.prune', { detail: { deleted: r.deleted, before: new Date(cutoff).toISOString(), storage: this.storage } })
    return r
  }

  /** Erase a client's content (message + attributes); the chain stays verifiable. */
  async eraseTenant(tenantId) {
    await this.flush()
    const n = await this.sink.eraseTenant(tenantId)
    if (n) this.audit?.('system', 'telemetry.erase', { detail: { tenantId, rows: n } })
    return n
  }

  // ── reads (the HTTP layer enforces who may ask for which tenant) ──────────
  async query(f, limit = 200) { await this.flush(); return this.sink.query(f, Math.min(Math.max(1, limit), 1000)) }
  async facets(f) { await this.flush(); return this.sink.facets(f) }
  async trace(traceId, tenantId) { await this.flush(); return this.sink.query({ trace: traceId, tenantId }, 2000).then(rows => rows.reverse()) }
  async metrics({ from, to, bucketMs = bucketFor(to - from), ...f }) {
    await this.flush()
    const raw = await this.sink.aggregates({ ...f, from, to }, bucketMs)
    return composeMetrics(raw, { from, to, bucketMs })
  }
  async stats({ from, to, ...f }) {
    return statsFromMetrics(await this.metrics({ ...f, from, to, bucketMs: Math.max(60_000, to - from) }))
  }
  async info() { await this.flush(); return { storage: this.storage, ...(await this.sink.info()), ...this.settings, buffered: this.buffer.length, dropped: this.dropped } }

  /** Hourly prune; flush on dispose. Called once by the host. */
  start(ctx) {
    const timer = setInterval(() => { this.prune().catch(e => this.logger?.warn?.('press telemetry: prune failed: %s', e?.message ?? e)) }, 3_600_000)
    timer.unref?.()
    ctx?.effect?.(() => () => { clearInterval(timer); void this.flush().then(() => this.sink?.close?.()) })
    return () => clearInterval(timer)
  }
}

/** A Telemetry that records nothing: the default where none is wired (tests, old callers). */
export const NOOP_TELEMETRY = new Telemetry({ config: { stdout: false } })
