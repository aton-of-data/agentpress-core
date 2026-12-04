import { createHmac } from 'node:crypto'
import { hostname } from 'node:os'
import { definePressPlugin } from '../../packages/core/src/sdk.js'

/**
 * Observability: ships the platform's telemetry to an external backend and
 * raises alerts. A PLATFORM plugin: every setting is global (only the platform
 * admin sets them, in Plataforma → Plugins); turning it on for one client does
 * nothing. The Studio explorer (Observabilidade) works without this plugin;
 * this one is for teams that also want Datadog, an OpenTelemetry collector
 * (Grafana Tempo/Loki, Jaeger, Honeycomb, New Relic…) or a webhook.
 *
 *   exporter = datadog   spans + logs + events → Datadog Logs intake (v2)
 *   exporter = otlp      spans → /v1/traces, logs + events → /v1/logs (OTLP/HTTP JSON)
 *   exporter = webhook   JSON array POST, HMAC-signed when a secret is set
 *
 * Records arrive already sanitized by the core (secrets masked, PII scrubbed in
 * the default mode). `include_content` additionally decides whether customer
 * text and model output leave the host at all; it is OFF by default.
 *
 * Monitors evaluate every minute per client over a sliding window and emit
 * `monitor.triggered` / `monitor.recovered` events (visible in the Studio
 * explorer and audited), optionally POSTing to an alert webhook.
 */

const DD_SITES = ['datadoghq.com', 'us3.datadoghq.com', 'us5.datadoghq.com', 'datadoghq.eu', 'ap1.datadoghq.com', 'ddog-gov.com']
const LEVELS = ['debug', 'info', 'warn', 'error']
const CONTENT_KEYS = ['input', 'output', 'args', 'result', 'prompt', 'system', 'reasoning', 'reply']
const QUEUE_LIMIT = 10_000
const BATCH = 500

export const DEFAULT_MONITORS = [
  { name: 'High error rate', metric: 'error_rate', op: '>', threshold: 0.2, window_minutes: 15, min_count: 5 },
  { name: 'High p95 latency', metric: 'p95_latency_ms', op: '>', threshold: 20_000, window_minutes: 15, min_count: 5 },
  { name: 'Tools failing', metric: 'tool_error_rate', op: '>', threshold: 0.3, window_minutes: 15, min_count: 5 },
  { name: 'Model failing', metric: 'llm_error_rate', op: '>', threshold: 0.2, window_minutes: 15, min_count: 5 },
]

/** The value a monitor watches, from window stats. `undefined` when there is too little traffic to judge. */
export function metricValue(metric, s, minCount = 1) {
  switch (metric) {
    case 'error_rate': return s.turns >= minCount ? s.turnErrors / s.turns : undefined
    case 'tool_error_rate': return s.toolCalls >= minCount ? s.toolErrors / s.toolCalls : undefined
    case 'llm_error_rate': return s.llmCalls >= minCount ? s.llmErrors / s.llmCalls : undefined
    case 'p95_latency_ms': return s.turns >= minCount ? s.p95TurnMs : undefined
    case 'cost_usd': return s.costUsd
    case 'turns': return s.turns
    default: return undefined
  }
}

/** @returns {'breach'|'ok'|'unknown'} */
export function evaluateMonitor(rule, stats) {
  const v = metricValue(rule.metric, stats, rule.min_count ?? 1)
  if (v === undefined || v === null || Number.isNaN(v)) return { state: 'unknown', value: v }
  const t = Number(rule.threshold)
  const breach = rule.op === '<' ? v < t : rule.op === '>=' ? v >= t : rule.op === '<=' ? v <= t : v > t
  return { state: breach ? 'breach' : 'ok', value: v }
}

/** Validate the monitors JSON an admin typed. Bad rules are dropped, not fatal. */
export function normalizeMonitors(list) {
  if (!Array.isArray(list)) return []
  return list.filter(r => r && typeof r === 'object' && typeof r.metric === 'string' && Number.isFinite(Number(r.threshold)))
    .slice(0, 50)
    .map(r => ({
      name: String(r.name ?? r.metric).slice(0, 80), metric: r.metric, op: ['>', '<', '>=', '<='].includes(r.op) ? r.op : '>',
      threshold: Number(r.threshold), window_minutes: Math.min(1440, Math.max(1, Math.trunc(Number(r.window_minutes) || 15))),
      min_count: Math.max(1, Math.trunc(Number(r.min_count) || 1)), tenant: typeof r.tenant === 'string' ? r.tenant : undefined,
    }))
}

function stripContent(rec) {
  const attrs = { ...rec.attrs }
  for (const k of CONTENT_KEYS) if (k in attrs) attrs[k] = '[not exported]'
  return { ...rec, attrs }
}

/** One record as a Datadog log (v2 intake). Trace ids go in `dd`-friendly attributes. */
export function toDatadog(rec, { service, env, tenants = new Map(), host = hostname() }) {
  const tenant = rec.tenantId ? tenants.get(rec.tenantId) : undefined
  const tags = [`env:${env}`, `kind:${rec.kind}`, tenant ? `tenant:${tenant}` : null, rec.agentSlug ? `agent:${rec.agentSlug}` : null,
    rec.model ? `model:${rec.model}` : null, rec.tool ? `tool:${rec.tool}` : null].filter(Boolean)
  return {
    ddsource: 'agentpress', service, hostname: host, ddtags: tags.join(','),
    status: rec.level === 'warn' ? 'warning' : rec.level,
    date: new Date(rec.ts).toISOString(),
    message: rec.message ?? `${rec.name}${rec.status ? ` ${rec.status}` : ''}${rec.durationMs != null ? ` ${rec.durationMs}ms` : ''}`,
    trace_id: rec.traceId, span_id: rec.spanId, parent_id: rec.parentId,
    duration: rec.durationMs != null ? Math.round(rec.durationMs * 1e6) : undefined, // Datadog's `duration` is nanoseconds
    agentpress: { kind: rec.kind, name: rec.name, status: rec.status, tenant_id: rec.tenantId, tenant, conversation_id: rec.conversationId, session_id: rec.sessionId, agent: rec.agentSlug, plugin: rec.pluginId, tool: rec.tool, model: rec.model, ...rec.attrs },
  }
}

const SEVERITY = { debug: 5, info: 9, warn: 13, error: 17 }
const attrValue = v => (typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v })
  : typeof v === 'boolean' ? { boolValue: v } : { stringValue: typeof v === 'string' ? v : JSON.stringify(v) })
const otlpAttrs = rec => {
  const flat = { 'agentpress.kind': rec.kind, 'agentpress.status': rec.status, 'agentpress.tenant_id': rec.tenantId, 'agentpress.conversation_id': rec.conversationId,
    'agentpress.session_id': rec.sessionId, 'agentpress.agent': rec.agentSlug, 'agentpress.plugin': rec.pluginId, 'agentpress.tool': rec.tool,
    'gen_ai.request.model': rec.model }
  for (const [k, v] of Object.entries(rec.attrs ?? {})) flat[`agentpress.${k}`] = v
  return Object.entries(flat).filter(([, v]) => v !== null && v !== undefined).map(([key, v]) => ({ key, value: attrValue(v) }))
}
const nanos = ms => (BigInt(Math.round(ms * 1000)) * 1000n).toString()

/** Records as OTLP/HTTP JSON payloads: spans become traces, the rest become logs. */
export function toOtlp(records, { service, env }) {
  const resource = { attributes: [{ key: 'service.name', value: { stringValue: service } }, { key: 'deployment.environment', value: { stringValue: env } }] }
  const scope = { name: 'agentpress', version: '1' }
  const spans = records.filter(r => r.kind === 'span' && r.traceId && r.spanId).map(r => ({
    traceId: r.traceId, spanId: r.spanId, ...(r.parentId ? { parentSpanId: r.parentId } : {}), name: r.name,
    kind: r.name === 'http.request' ? 2 : r.name === 'llm.call' || r.name === 'egress.request' ? 3 : 1,
    startTimeUnixNano: nanos(r.ts), endTimeUnixNano: nanos(r.ts + (r.durationMs ?? 0)),
    attributes: otlpAttrs(r), status: { code: r.status === 'ok' ? 1 : r.level === 'error' ? 2 : 0, ...(r.message ? { message: r.message } : {}) },
  }))
  const logs = records.filter(r => r.kind !== 'span').map(r => ({
    timeUnixNano: nanos(r.ts), severityNumber: SEVERITY[r.level] ?? 9, severityText: r.level.toUpperCase(),
    body: { stringValue: r.message ?? r.name }, attributes: [{ key: 'event.name', value: { stringValue: r.name } }, ...otlpAttrs(r)],
    ...(r.traceId ? { traceId: r.traceId } : {}), ...(r.parentId ? { spanId: r.parentId } : {}),
  }))
  return {
    traces: spans.length ? { resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] } : null,
    logs: logs.length ? { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: logs }] }] } : null,
  }
}

export const signBody = (secret, body) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

export default definePressPlugin({
  id: 'observability',
  name: 'Observabilidade: exportação e alertas',
  description: 'Plataforma: envia spans, logs e eventos dos agentes para Datadog, um coletor OpenTelemetry ou um webhook, e dispara alertas (taxa de erro, latência, falhas de ferramenta). Configure em Plataforma → Plugins.',
  version: '1.0.0',
  category: 'plataforma',
  permissions: ['network:*'],
  settings: [
    { key: 'exporter', label: 'Enviar telemetria para', type: 'select', options: ['nenhum', 'datadog', 'otlp', 'webhook'], default: 'nenhum', scope: 'global' },
    { key: 'service', label: 'Nome do serviço', type: 'string', default: 'agentpress', scope: 'global' },
    { key: 'env', label: 'Ambiente', type: 'string', default: 'production', scope: 'global', help: 'Vira a tag env: no Datadog e deployment.environment no OTLP.' },
    { key: 'min_level', label: 'Nível mínimo exportado', type: 'select', options: LEVELS, default: 'info', scope: 'global' },
    { key: 'include_content', label: 'Exportar o texto das conversas (entrada do cliente, respostas, argumentos de ferramentas)', type: 'boolean', default: false, scope: 'global', help: 'Desligado: só metadados saem do servidor. Ligue apenas se o contrato com o provedor cobre dados pessoais (LGPD).' },
    { key: 'datadog_site', label: 'Datadog: site', type: 'select', options: DD_SITES, default: 'datadoghq.com', scope: 'global' },
    { key: 'datadog_api_key', label: 'Datadog: API key', type: 'secret', scope: 'global' },
    { key: 'otlp_endpoint', label: 'OTLP: endereço do coletor', type: 'string', scope: 'global', help: 'Base OTLP/HTTP, ex.: https://otel.suaempresa.com:4318 (o plugin acrescenta /v1/traces e /v1/logs).' },
    { key: 'otlp_authorization', label: 'OTLP: cabeçalho Authorization', type: 'secret', scope: 'global', help: 'Opcional, ex.: "Bearer …" ou "Basic …".' },
    { key: 'webhook_url', label: 'Webhook: URL', type: 'string', scope: 'global' },
    { key: 'webhook_secret', label: 'Webhook: segredo HMAC', type: 'secret', scope: 'global', help: 'Assina o corpo em X-AgentPress-Signature (sha256=…).' },
    { key: 'allow_private_endpoint', label: 'Permitir coletor em rede privada (ex.: otel-collector:4318 no mesmo docker compose)', type: 'boolean', default: false, scope: 'global' },
    { key: 'monitors', label: 'Monitores (JSON)', type: 'json', default: DEFAULT_MONITORS, scope: 'global', help: 'metric: error_rate | p95_latency_ms | tool_error_rate | llm_error_rate | cost_usd | turns; op: > < >= <=; tenant: slug opcional.' },
    { key: 'alert_webhook_url', label: 'Alertas: webhook (Slack, Teams, Discord, n8n…)', type: 'string', scope: 'global', help: 'Recebe {text, monitor, tenant, value, threshold}. Vazio: o alerta fica só no Studio e na auditoria.' },
  ],
  setup(ctx) {
    const press = ctx.press
    const telemetry = press.telemetry
    if (!telemetry) return
    const settings = () => press.registry.globalSettingsFor('observability')
    const allowed = () => press.store.getPluginGlobal('observability').allowed
    const queue = []
    let failing = false
    let backoffUntil = 0
    let sending = false

    ctx.effect(() => telemetry.subscribe(rec => {
      const s = settings()
      if (!allowed() || s.exporter === 'nenhum' || !s.exporter) return
      if (LEVELS.indexOf(rec.level) < LEVELS.indexOf(s.min_level ?? 'info')) return
      // The exporter's own failure notices are not re-exported (no feedback loop).
      if (rec.name === 'observability.export_failed') return
      if (queue.length >= QUEUE_LIMIT) queue.shift()
      queue.push(rec)
    }))

    const post = (url, body, headers, s) => press.registry.platformFetch('observability', url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
    }, { allowPrivate: !!s.allow_private_endpoint })

    async function ship(batch, s) {
      const records = s.include_content ? batch : batch.map(stripContent)
      const service = s.service || 'agentpress'
      const env = s.env || 'production'
      if (s.exporter === 'datadog') {
        if (!s.datadog_api_key) throw new Error('datadog: api key not set')
        const tenants = new Map(press.store.listTenants().map(t => [t.id, t.slug]))
        const r = await post(`https://http-intake.logs.${s.datadog_site || 'datadoghq.com'}/api/v2/logs`, JSON.stringify(records.map(rec => toDatadog(rec, { service, env, tenants }))), { 'dd-api-key': s.datadog_api_key }, s)
        if (!r.ok) throw new Error(`Datadog HTTP ${r.status}`)
      } else if (s.exporter === 'otlp') {
        if (!s.otlp_endpoint) throw new Error('otlp: endpoint not set')
        const base = String(s.otlp_endpoint).replace(/\/+$/, '')
        const auth = s.otlp_authorization ? { authorization: s.otlp_authorization } : {}
        const { traces, logs } = toOtlp(records, { service, env })
        for (const [path, payload] of [['/v1/traces', traces], ['/v1/logs', logs]]) {
          if (!payload) continue
          const r = await post(base + path, JSON.stringify(payload), auth, s)
          if (!r.ok) throw new Error(`OTLP ${path} HTTP ${r.status}`)
        }
      } else if (s.exporter === 'webhook') {
        if (!s.webhook_url) throw new Error('webhook: url not set')
        const body = JSON.stringify({ service, env, records })
        const r = await post(s.webhook_url, body, s.webhook_secret ? { 'x-agentpress-signature': signBody(s.webhook_secret, body) } : {}, s)
        if (!r.ok) throw new Error(`webhook HTTP ${r.status}`)
      }
    }

    async function drain() {
      if (sending || !queue.length || Date.now() < backoffUntil) return
      sending = true
      const s = settings()
      const batch = queue.splice(0, BATCH)
      try {
        await ship(batch, s)
        if (failing) { failing = false; telemetry.event('observability.export_recovered', { pluginId: 'observability', attrs: { exporter: s.exporter } }) }
      } catch (e) {
        queue.unshift(...batch.slice(0, QUEUE_LIMIT - queue.length))
        backoffUntil = Date.now() + 30_000
        if (!failing) {
          failing = true
          ctx.logger?.warn?.('press observability: export to %s failed: %s', s.exporter, e?.message ?? e)
          telemetry.event('observability.export_failed', { level: 'warn', pluginId: 'observability', message: String(e?.message ?? e).slice(0, 300), attrs: { exporter: s.exporter, queued: queue.length } })
        }
      } finally { sending = false }
    }

    const exportTimer = setInterval(() => void drain(), 5_000)
    exportTimer.unref?.()

    // ── monitors ────────────────────────────────────────────────────────
    /** `${monitor name}|${tenant id}` → 'breach' while alerting */
    const active = new Map()
    async function alert(s, payload) {
      if (!s.alert_webhook_url) return
      try {
        const body = JSON.stringify(payload)
        const r = await post(s.alert_webhook_url, body, {}, s)
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
      } catch (e) {
        ctx.logger?.warn?.('press observability: alert webhook failed: %s', e?.message ?? e)
      }
    }

    async function checkMonitors() {
      if (!allowed()) return
      const s = settings()
      const rules = normalizeMonitors(s.monitors ?? DEFAULT_MONITORS)
      const now = Date.now()
      for (const tenant of press.store.listTenants()) {
        for (const rule of rules) {
          if (rule.tenant && rule.tenant !== tenant.slug) continue
          const stats = await telemetry.stats({ tenantId: tenant.id, from: now - rule.window_minutes * 60_000, to: now })
          const { state, value } = evaluateMonitor(rule, stats)
          const key = `${rule.name}|${tenant.id}`
          const was = active.get(key)
          if (state === 'breach' && was !== 'breach') {
            active.set(key, 'breach')
            const text = `⚠️ ${rule.name} on ${tenant.name}: ${rule.metric} = ${round(value)} (threshold ${rule.op} ${rule.threshold}, window ${rule.window_minutes} min)`
            telemetry.event('monitor.triggered', { level: 'error', status: 'alert', tenantId: tenant.id, pluginId: 'observability', message: text, attrs: { monitor: rule.name, metric: rule.metric, value, threshold: rule.threshold, op: rule.op, windowMinutes: rule.window_minutes, stats } })
            press.store.audit('system:observability', 'monitor.triggered', { tenantId: tenant.id, detail: { monitor: rule.name, metric: rule.metric, value, threshold: rule.threshold } })
            void alert(s, { text, monitor: rule.name, metric: rule.metric, tenant: tenant.slug, value, threshold: rule.threshold, state: 'triggered' })
          } else if (state === 'ok' && was === 'breach') {
            active.delete(key)
            const text = `✅ ${rule.name} recovered on ${tenant.name}: ${rule.metric} = ${round(value)}`
            telemetry.event('monitor.recovered', { level: 'info', status: 'ok', tenantId: tenant.id, pluginId: 'observability', message: text, attrs: { monitor: rule.name, metric: rule.metric, value } })
            void alert(s, { text, monitor: rule.name, metric: rule.metric, tenant: tenant.slug, value, threshold: rule.threshold, state: 'recovered' })
          }
        }
      }
    }
    let checking = false
    const monitorTimer = setInterval(() => {
      if (checking) return
      checking = true
      checkMonitors().catch(e => ctx.logger?.warn?.('press observability: monitors failed: %s', e?.message ?? e)).finally(() => { checking = false })
    }, 60_000)
    monitorTimer.unref?.()

    ctx.effect(() => () => { clearInterval(exportTimer); clearInterval(monitorTimer); void drain() })
  },
})

const round = v => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)
