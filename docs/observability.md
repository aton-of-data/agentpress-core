# Observability and audit

Every customer message leaves a **trace**: one tree of structured records that shows
what happened, in what order, how long each step took, what it cost and what failed.
Studio shows it under **Observabilidade** (per client, and for the whole platform);
the `observability` plugin ships the same records to Datadog, an OpenTelemetry
collector or a webhook and raises alerts.

## What is recorded

| Record | Kind | When | Main attributes |
|---|---|---|---|
| `http.request` | span | every Studio API and public chat call | method, route, path, status code, actor, hashed IP |
| `turn` | span | one customer message, end to end | channel, route, status, input, output, tokens, cost, first-token time, queue time |
| `hook.inbound` / `hook.outbound` | span | each plugin hook | plugin, rewrote/replied, error |
| `turn.route` | event | the routing decision (zero model calls) | route, agent, lexical scores |
| `agent.run` | span | one agent answering (two on a transfer) | agent, model, fresh session, history size, step cap |
| `session.composed` | event | a new dsh session | system prompt, tool set, model route |
| `llm.call` | span | each model attempt (each step) | step, input/cached/output tokens, cost, first token, finish reason, output text |
| `tool.call` | span | each tool call | tool, plugin, arguments, result, error |
| `egress.request` | span | each `ctx.fetch` from plugin code | host, path (no query string), status, blocked reason |
| `guard.denied` / `plugin.denied` | event | a call refused by the guard or the plugin wrapper | tool, reason |
| `log` | log | `ctx.log*` from plugins, failures with stack | level, message |
| `<plugin>.<event>` | event | `ctx.event(name, attrs)` from plugins | anything the plugin sends |
| `monitor.triggered` / `monitor.recovered` | event | the observability plugin's alerts | monitor, metric, value, threshold |

Every record has the same columns: `ts`, `kind`, `name`, `level`, `status`, `trace_id`,
`span_id`, `parent_id`, `tenant_id`, `conversation_id`, `session_id`, `agent_slug`,
`plugin_id`, `tool`, `model`, `duration_ms`, `message`, `attrs` (JSON). The trace id of a
turn is also the run id in **Execuções**, so a row there opens its trace.

## Where it is stored

In Postgres, in the table `press_telemetry` (JSONB attributes) and `press_telemetry_meta`, through the
process's one pool (`packages/core/src/db.js`). There is no other store.

Writes are buffered and committed once every 500 ms, so instrumentation does not add a commit per tool
call. Records are written when a span ENDS: a turn in progress shows up when it finishes.

If Postgres is down, records wait in a bounded buffer and are written when it returns. A long outage
can lose records beyond the bound.

## Privacy (LGPD)

Customer text and model output are **content**. Studio → Plataforma → Observabilidade →
Retenção e integridade sets the capture mode:

| Mode | Content kept |
|---|---|
| `redacted` (default) | text with CPF, CNPJ, card numbers, e-mails and phone numbers replaced by `[cpf]`, `[cnpj]`, `[card]`, `[email]`, `[phone]` |
| `none` | no text, only its length; metadata, tokens, timings and errors stay |
| `full` | everything (debugging a specific problem; switch back afterwards) |

In every mode, attribute keys that look like credentials (`authorization`, `token`,
`api_key`, `secret`, `password`, `cookie`, `signature`) are stored as `[redacted]`, URLs in
`egress.request` drop their query string, and IPs are hashed.

Who sees what in Studio: the telemetry of a client needs `runs.read` on that client and
only ever returns that client's rows; content attributes are also stripped for a reader
without `inbox.read`. The platform view needs a global role.

Deleting a client **erases** its telemetry content (message and attributes) and keeps the
header rows, so the integrity chain stays verifiable. Retention (default 14 days,
`PRESS_TELEMETRY_RETENTION_DAYS` or Studio) deletes older rows every hour; both actions
are written to the audit log.

## Integrity

Like the audit log, telemetry rows are **hash-chained**: each row's hash covers the
previous hash, every header column and a digest of the content (canonical JSON, so a
JSONB column that reorders keys verifies the same). Changing, inserting or deleting a row
breaks the chain from there; Studio's "Verificar cadeia" (or `GET
/press/api/global/telemetry/verify`) reports the first broken row. On Postgres, writers
take an advisory lock and link to the head read inside their transaction, so several
processes extend one chain.

What the chain proves: rows were not altered after they were written. It does not prove
that a compromised host wrote honest rows in the first place; for that, ship them off the
host as they happen (the plugin below) into storage the host cannot rewrite.

## Studio

- **Painel**: messages per period (ok / error / refused), p50 and p95 latency, tokens
  (input / cache / output), cost, and tables per tool, model and agent, plus the most
  frequent errors and recent alerts. Click a tool, model or agent to filter the explorer.
- **Eventos e logs**: every record, newest first, with facets (event, level, status,
  agent, tool, model, plugin, kind), free-text search over messages and attributes, live
  tail, and NDJSON export of the current filter.
- **Trace**: the waterfall of one message: HTTP request → turn → hooks → agent → each
  model call and tool call, with durations; click a row for its attributes (the prompt,
  the tool arguments and result, the tokens).
- From **Execuções**, each row links to its trace; from a trace, "conversa inteira" filters
  the explorer by conversation.

## Shipping it elsewhere

Three ways, combinable:

1. **JSON lines on stdout**: `PRESS_LOG_FORMAT=json`. One JSON object per record, ready for
   the Datadog agent, Vector, Fluent Bit, Promtail/Loki, CloudWatch or any log collector.
2. **The `observability` plugin** (Plataforma → Plugins → Observabilidade: exportação e
   alertas), with global settings only:
   - `datadog`: Logs intake v2 (`DD-API-KEY`), tags `env`, `tenant`, `agent`, `model`,
     `tool`; `trace_id`/`span_id` attributes and `duration` in ns, so Datadog facets and
     measures work out of the box.
   - `otlp`: OTLP/HTTP JSON; spans to `/v1/traces` (Jaeger, Tempo, Honeycomb, New Relic,
     Datadog via OTLP), logs and events to `/v1/logs`. Optional `Authorization` header.
   - `webhook`: a JSON array POST, signed with HMAC-SHA256 in `X-AgentPress-Signature`.
   - `include_content` is OFF by default: only metadata leaves the host.
   - Delivery is batched every 5 s, retried with backoff, bounded to 10 000 queued records.
3. **Read the table directly** (Postgres): `press_telemetry` is a plain table; point
   Metabase, Grafana or a notebook at it with a read-only role.

## Alerts

The plugin evaluates its monitors every minute, per client, over a sliding window:

```json
[
  { "name": "High error rate", "metric": "error_rate", "op": ">", "threshold": 0.2, "window_minutes": 15, "min_count": 5 },
  { "name": "High p95 latency", "metric": "p95_latency_ms", "op": ">", "threshold": 20000, "window_minutes": 15, "min_count": 5 },
  { "name": "Tools failing", "metric": "tool_error_rate", "op": ">", "threshold": 0.3, "window_minutes": 15, "min_count": 5 },
  { "name": "Store spend", "metric": "cost_usd", "op": ">", "threshold": 5, "window_minutes": 60, "tenant": "loja-aurora" }
]
```

Metrics: `error_rate`, `p95_latency_ms`, `tool_error_rate`, `llm_error_rate`, `cost_usd`,
`turns`. `min_count` keeps a single failure in a quiet hour from paging anyone. A breach
writes `monitor.triggered` (and an audit entry), recovery writes `monitor.recovered`, and
both POST `{text, monitor, tenant, value, threshold, state}` to `alert_webhook_url` if set
(Slack/Teams/Discord incoming webhooks, n8n, PagerDuty Events via a relay).

## From plugin code

```js
async execute(args, ctx) {
  ctx.log('consultando estoque', { sku: args.sku })     // info
  ctx.log.warn('API lenta', { ms: 4200 })
  ctx.log.error('API fora', { status: 503 })
  ctx.event('reserva_criada', { valor: 120 })          // name: <plugin>.reserva_criada
}
```

Logs and events written inside a tool call are attached to that call's span, so they show
up in the trace exactly where they happened.

## HTTP API

Per client (needs `runs.read` on it): `GET /press/api/tenants/:id/telemetry/{events,facets,metrics,export}`
and `GET /press/api/tenants/:id/telemetry/traces/:traceId`. Platform (global roles):
the same under `/press/api/global/telemetry/…` with an optional `tenant=` filter, plus
`verify` and `config` (GET, PUT with `policy.global.edit`).

Filters: `range` (`1h` `6h` `24h` `7d` `30d`) or `from`/`to` (epoch ms), `name`, `level`,
`status`, `kind`, `agent`, `tool`, `model`, `plugin`, `conversation`, `trace`, `q`, and
`after`/`before` (row seq) for paging and live tail.
