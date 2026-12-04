/**
 * Studio API for telemetry, mounted inside the admin router (`http.js`), so it
 * inherits bearer auth, rate limits and headers.
 *
 *   /tenants/:id/telemetry/{events,facets,metrics,export,traces/:traceId}   runs.read on that client
 *   /global/telemetry/{events,facets,metrics,export,traces/:traceId}        global roles (runs.read on any)
 *   /global/telemetry/verify                                                audit.read
 *   /global/telemetry/config  GET (runs.read) · PUT (policy.global.edit)
 *
 * Isolation: a client route always pins `tenantId` to that client; a platform
 * route may narrow with `tenant=`. Content attributes (customer text, model
 * output, tool arguments/results) are removed from every row whose client the
 * reader may not read conversations of (`inbox.read`).
 *
 * @module
 */

import { CONTENT_KEYS } from './telemetry.js'

const RANGES = { '15m': 900_000, '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 }
const MAX_RANGE = 31 * 86_400_000
const FILTER_KEYS = ['name', 'level', 'status', 'kind', 'agent', 'tool', 'model', 'plugin', 'conversation', 'trace', 'session', 'q']

/** @param {URLSearchParams} query */
export function parseFilter(query, now = Date.now()) {
  const f = {}
  for (const k of FILTER_KEYS) {
    const v = query.get(k)
    if (v) f[k] = v.slice(0, 300)
  }
  const to = Number(query.get('to')) || now
  const from = Number(query.get('from')) || to - (RANGES[query.get('range') ?? '24h'] ?? RANGES['24h'])
  f.from = Math.max(from, to - MAX_RANGE)
  f.to = to
  if (query.get('after')) f.after = Number(query.get('after'))
  if (query.get('before')) f.before = Number(query.get('before'))
  // A trace or a conversation is looked at whole, whatever the time window.
  if (f.trace || f.conversation) { delete f.from; delete f.to }
  return f
}

/**
 * @param {{ telemetry: import('./telemetry.js').Telemetry, can: Function, need: Function,
 *   tenantOr404: (id: string) => any, HttpError: any, audit: Function }} deps
 */
export function telemetryRoutes({ telemetry, can, need, tenantOr404, HttpError, audit }) {
  const strip = (user, rows) => rows.map(r => {
    if (r.tenantId && can(user, 'inbox.read', r.tenantId)) return r
    if (!r.tenantId && can(user, 'inbox.read', '__any__')) return r
    const attrs = { ...r.attrs }
    for (const k of CONTENT_KEYS) if (k in attrs) attrs[k] = '[hidden: needs inbox.read]'
    return { ...r, attrs }
  })

  /** Resolve the scope of a request: a pinned client, or the platform (optionally narrowed). */
  const scope = ({ user, params, query }) => {
    if (params.id) {
      const t = tenantOr404(params.id)
      need(user, 'runs.read', t.id)
      return t.id
    }
    need(user, 'runs.read', '__any__')
    if (!user.globalRole) throw new HttpError(403, 'sem permissão: visão da plataforma')
    const tid = query.get('tenant')
    return tid ? tenantOr404(tid).id : undefined
  }

  const events = async a => {
    const tenantId = scope(a)
    const limit = Math.min(Number(a.query.get('limit')) || 200, 1000)
    const rows = await telemetry.query({ ...parseFilter(a.query), tenantId }, limit)
    return { rows: strip(a.user, rows), storage: telemetry.storage }
  }
  const facets = async a => telemetry.facets({ ...parseFilter(a.query), tenantId: scope(a) })
  const metrics = async a => {
    const tenantId = scope(a)
    const f = parseFilter(a.query)
    return telemetry.metrics({ ...f, from: f.from ?? Date.now() - RANGES['24h'], to: f.to ?? Date.now(), tenantId })
  }
  const trace = async a => {
    const tenantId = scope(a)
    const id = String(a.params.trace ?? '')
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw new HttpError(400, 'trace inválido')
    return { rows: strip(a.user, await telemetry.trace(id, tenantId)) }
  }
  const exportNdjson = async a => {
    const tenantId = scope(a)
    const rows = strip(a.user, await telemetry.query({ ...parseFilter(a.query), tenantId }, 1000))
    audit(a.user, 'telemetry.export', tenantId ?? null, { rows: rows.length, filter: Object.fromEntries(a.query) })
    a.res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="telemetry.ndjson"' })
    a.res.end(rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    return undefined
  }

  const both = (method, path, fn) => [[method, `/tenants/:id/telemetry${path}`, fn], [method, `/global/telemetry${path}`, fn]]
  return [
    ...both('GET', '/events', events),
    ...both('GET', '/facets', facets),
    ...both('GET', '/metrics', metrics),
    ...both('GET', '/export', exportNdjson),
    ...both('GET', '/traces/:trace', trace),
    ['GET', '/global/telemetry/verify', async ({ user }) => {
      need(user, 'audit.read', '__any__')
      const v = await telemetry.verify()
      audit(user, 'telemetry.verify', null, { ok: v.ok, rows: v.rows, brokenAt: v.brokenAt })
      return v
    }],
    ['GET', '/global/telemetry/config', async ({ user }) => {
      need(user, 'runs.read', '__any__')
      if (!user.globalRole) throw new HttpError(403, 'sem permissão: visão da plataforma')
      return telemetry.info()
    }],
    ['PUT', '/global/telemetry/config', ({ user, body }) => {
      need(user, 'policy.global.edit')
      let next
      try { next = telemetry.configure(body ?? {}) } catch (e) { throw new HttpError(422, `configuração inválida: ${e.message}`) }
      audit(user, 'telemetry.config.update', null, { captureContent: body?.captureContent, retentionDays: body?.retentionDays, minLevel: body?.minLevel })
      return next
    }],
  ]
}

