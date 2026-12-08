// Studio — Observabilidade: painel, explorador de eventos/logs e trace de cada mensagem.
// Same conventions as app.js: views return HTML; this module owns its own listeners (data-obs) inside its root.
import { locale, t as tr } from './i18n.js'

const RANGES = [['1h', 'última hora'], ['6h', 'últimas 6 horas'], ['24h', 'últimas 24 horas'], ['7d', 'últimos 7 dias'], ['30d', 'últimos 30 dias']]
const LEVEL_PILL = { debug: '', info: 'accent', warn: 'warn', error: 'bad' }
const FACETS = [['name', 'Evento'], ['level', 'Nível'], ['status', 'Status'], ['agent', 'Agente'], ['tool', 'Ferramenta'], ['model', 'Modelo'], ['plugin', 'Plugin'], ['kind', 'Tipo']]
const NAME_LABEL = {
  'turn': 'mensagem', 'agent.run': 'execução do agente', 'llm.call': 'chamada ao modelo', 'tool.call': 'ferramenta', 'http.request': 'requisição HTTP',
  'egress.request': 'chamada externa', 'hook.inbound': 'hook de entrada', 'hook.outbound': 'hook de saída', 'turn.route': 'roteamento',
  'session.composed': 'sessão criada', 'guard.denied': 'bloqueio do guard', 'plugin.denied': 'bloqueio do plugin', 'monitor.triggered': 'alerta', 'monitor.recovered': 'alerta resolvido',
}

/** Studio wording for Telemetry.verify() reason codes. */
const VERIFY_REASON = { prev_hash_mismatch: 'uma linha foi removida ou inserida', header_modified: 'o cabeçalho de uma linha foi alterado', content_modified: 'o conteúdo de uma linha foi alterado' }
/** Filters survive navigation inside the module (per browser tab). */
const filters = { range: '24h' }
let liveTimer
/** Rows of the trace on screen, in waterfall order. */
let wfData = []

/**
 * @param {{ api: Function, esc: Function, when: Function, money: Function, num: Function, ms: Function,
 *   scope: { base: string, hash: string, tenantName?: string, tenants?: {id:string,name:string,slug:string}[], global?: boolean, canConfig?: boolean },
 *   sub?: string }} deps
 * @returns {Promise<{ html: string, mount: (main: HTMLElement) => void }>}
 */
export async function observabilityView(deps) {
  clearInterval(liveTimer)
  if (!document.querySelector('link[data-obs-css]')) {
    document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="/press/studio/observability.css" data-obs-css>')
  }
  const { scope } = deps
  const sub = decodeURIComponent(deps.sub ?? '')
  if (sub.startsWith('conv:')) { filters.conversation = sub.slice(5); filters.trace = undefined }
  const mode = sub.startsWith('trace:') ? 'trace' : sub === 'config' ? 'config' : sub.startsWith('conv:') || sub === 'explorar' ? 'explorar' : 'painel'
  const nav = `<nav class="obs-nav">
    <a href="${scope.hash}" class="${mode === 'painel' ? 'on' : ''}">Painel</a>
    <a href="${scope.hash}/explorar" class="${mode === 'explorar' ? 'on' : ''}">Eventos e logs</a>
    ${mode === 'trace' ? '<a class="on">Trace</a>' : ''}
    ${scope.global ? `<a href="${scope.hash}/config" class="${mode === 'config' ? 'on' : ''}">Retenção e integridade</a>` : ''}
    <span class="spacer"></span>
    ${mode === 'trace' || mode === 'config' ? '' : rangeSelect(deps)}
    ${scope.global && mode !== 'trace' && mode !== 'config' ? tenantSelect(deps) : ''}
  </nav>`
  const inner = mode === 'trace' ? await traceView(deps, sub.slice(6)) : mode === 'config' ? await configView(deps) : mode === 'explorar' ? await explorerView(deps) : await dashboardView(deps)
  return {
    html: `<div class="obs" data-obs-root>${nav}<div data-obs-body>${inner}</div></div>`,
    mount: main => mount(main.querySelector('[data-obs-root]'), deps, mode),
  }
}

function rangeSelect({ esc }) {
  return `<select data-obs="range" style="width:auto">${RANGES.map(([v, l]) => `<option value="${v}" ${filters.range === v ? 'selected' : ''}>${esc(tr(l))}</option>`).join('')}</select>`
}

function tenantSelect({ esc, scope }) {
  return `<select data-obs="tenant" style="width:auto"><option value="">todos os clientes</option>${(scope.tenants ?? []).map(t => `<option value="${esc(t.id)}" ${filters.tenant === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`
}

function qs(extra = {}) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries({ ...filters, ...extra })) if (v !== undefined && v !== null && v !== '') p.set(k, v)
  return p.toString()
}

// ── dashboard ───────────────────────────────────────────────────────────────
async function dashboardView(deps) {
  const { api, esc, money, num, ms, when, scope } = deps
  const m = await api('GET', `${scope.base}/metrics?${qs()}`)
  const t = m.totals
  const errRate = t.turns ? t.errors / t.turns : 0
  const cacheRate = t.inputTokens + t.cachedTokens ? t.cachedTokens / (t.inputTokens + t.cachedTokens) : 0
  const tile = (v, k, cls = '') => `<div class="card stat ${cls}"><span class="v">${v}</span><span class="k">${k}</span></div>`
  const tenantName = id => (scope.tenants ?? []).find(x => x.id === id)?.name ?? ''
  return `
    <div class="obs-tiles">
      ${tile(num(t.turns), 'mensagens')}
      ${tile(`${(errRate * 100).toFixed(1)}%`, 'com erro', errRate > 0.1 ? 'bad' : errRate > 0.02 ? 'warn' : '')}
      ${tile(ms(t.p50TurnMs), tr('tempo p50'))}
      ${tile(ms(t.p95TurnMs), tr('tempo p95'), t.p95TurnMs > 20000 ? 'warn' : '')}
      ${tile(num(t.llmCalls), `chamadas ao modelo${t.llmErrors ? ` · ${num(t.llmErrors)} falhas` : ''}`, t.llmErrors ? 'warn' : '')}
      ${tile(num(t.toolCalls), `ferramentas${t.toolErrors ? ` · ${num(t.toolErrors)} falhas` : ''}`, t.toolErrors ? 'warn' : '')}
      ${tile(money(t.costUsd), 'custo de modelo')}
      ${tile(`${(cacheRate * 100).toFixed(0)}%`, 'entrada vinda do cache')}
    </div>
    <div class="cols-2">
      <div class="card stack"><h2>Mensagens por período</h2>${barChart(m.buckets, [['ok', 'var(--accent)'], ['errors', 'var(--bad)'], ['refused', 'var(--warn)']], { esc, label: b => `${when(new Date(b.t).toISOString())}: ${b.ok} ok, ${b.errors} erro, ${b.refused} recusadas` })}
        <div class="sub legend"><i style="background:var(--accent)"></i>respondidas <i style="background:var(--bad)"></i>erro <i style="background:var(--warn)"></i>recusadas</div></div>
      <div class="card stack"><h2>Latência (p50 e p95)</h2>${lineChart(m.buckets, [['p50Ms', 'var(--accent)'], ['p95Ms', 'var(--warn)']], { fmt: ms })}
        <div class="sub legend"><i style="background:var(--accent)"></i>p50 <i style="background:var(--warn)"></i>p95 · 1º token p50: ${ms(t.ttftP50Ms)}</div></div>
      <div class="card stack"><h2>Tokens</h2>${barChart(m.buckets, [['outputTokens', 'var(--accent)'], ['inputTokens', '#8aa4f5'], ['cachedTokens', '#c9d5fb']], { esc, label: b => `entrada ${b.inputTokens}, cache ${b.cachedTokens}, saída ${b.outputTokens}` })}
        <div class="sub legend"><i style="background:#8aa4f5"></i>entrada <i style="background:#c9d5fb"></i>cache <i style="background:var(--accent)"></i>saída</div></div>
      <div class="card stack"><h2>Custo</h2>${barChart(m.buckets, [['costUsd', 'var(--ok)']], { esc, label: b => money(b.costUsd) })}</div>
    </div>
    ${m.alerts.length ? `<div class="card stack" style="margin-top:16px"><h2>Alertas recentes</h2><table><tr><th>quando</th>${scope.global ? '<th>cliente</th>' : ''}<th>alerta</th><th></th></tr>
      ${m.alerts.map(a => `<tr><td>${when(new Date(a.ts).toISOString())}</td>${scope.global ? `<td>${esc(tenantName(a.tenantId))}</td>` : ''}<td translate="no">${esc(a.message)}</td><td>${a.name === 'monitor.triggered' ? '<span class="pill bad">disparou</span>' : '<span class="pill ok">resolvido</span>'}</td></tr>`).join('')}</table></div>` : ''}
    <div class="cols-2" style="margin-top:16px">
      <div class="card stack" style="padding:0"><h2 style="padding:16px 16px 0">Ferramentas</h2><table><tr><th>ferramenta</th><th class="num">chamadas</th><th class="num">falhas</th><th class="num">média</th><th class="num">p95</th></tr>
        ${m.byTool.map(r => `<tr><td><a href="#" data-obs="facet" data-k="tool" data-v="${esc(r.tool)}"><code>${esc(r.tool)}</code></a></td><td class="num">${num(r.calls)}</td><td class="num">${r.errors ? `<span class="pill bad">${num(r.errors)}</span>` : '0'}</td><td class="num">${ms(r.avgMs)}</td><td class="num">${ms(r.p95Ms)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Nenhuma ferramenta chamada no período.</td></tr>'}</table></div>
      <div class="card stack" style="padding:0"><h2 style="padding:16px 16px 0">Modelos</h2><table><tr><th>modelo</th><th class="num">chamadas</th><th class="num">falhas</th><th class="num">tokens</th><th class="num">média</th><th class="num">custo</th></tr>
        ${m.byModel.map(r => `<tr><td><a href="#" data-obs="facet" data-k="model" data-v="${esc(r.model)}">${esc(r.model)}</a></td><td class="num">${num(r.calls)}</td><td class="num">${r.errors ? `<span class="pill bad">${num(r.errors)}</span>` : '0'}</td><td class="num">${num(r.inputTokens + r.cachedTokens + r.outputTokens)}</td><td class="num">${ms(r.avgMs)}</td><td class="num">${money(r.costUsd)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nenhuma chamada ao modelo no período.</td></tr>'}</table></div>
      <div class="card stack" style="padding:0"><h2 style="padding:16px 16px 0">Agentes</h2><table><tr><th>agente</th><th class="num">mensagens</th><th class="num">erros</th><th class="num">média</th><th class="num">custo</th></tr>
        ${m.byAgent.map(r => `<tr><td><a href="#" data-obs="facet" data-k="agent" data-v="${esc(r.agent)}">${esc(r.agent)}</a></td><td class="num">${num(r.turns)}</td><td class="num">${r.errors ? `<span class="pill bad">${num(r.errors)}</span>` : '0'}</td><td class="num">${ms(r.avgMs)}</td><td class="num">${money(r.costUsd)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Sem mensagens no período.</td></tr>'}</table></div>
      <div class="card stack" style="padding:0"><h2 style="padding:16px 16px 0">Erros mais frequentes</h2><table><tr><th>onde</th><th>mensagem</th><th class="num">vezes</th><th></th></tr>
        ${m.topErrors.map(r => `<tr><td><code>${esc(r.name)}</code>${r.tool ? `<div class="sub">${esc(r.tool)}</div>` : ''}</td><td class="sub" translate="no">${esc((r.message ?? '').slice(0, 140))}</td><td class="num">${num(r.count)}</td><td>${r.traceId ? `<a href="${scope.hash}/trace:${esc(r.traceId)}">trace</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nenhum erro no período. 🎉</td></tr>'}</table></div>
    </div>`
}

function barChart(buckets, series, { esc, label }) {
  const W = 600, H = 130, pad = 2
  const totals = buckets.map(b => series.reduce((a, [k]) => a + (Number(b[k]) || 0), 0))
  const max = Math.max(1, ...totals)
  const w = W / Math.max(1, buckets.length)
  const bars = buckets.map((b, i) => {
    let y = H
    const parts = series.map(([k, color]) => {
      const h = ((Number(b[k]) || 0) / max) * (H - 10)
      y -= h
      return h > 0 ? `<rect x="${(i * w + pad).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, w - pad * 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" rx="1.5"/>` : ''
    }).join('')
    return `<g><title>${esc(label(b))}</title><rect x="${(i * w).toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${H}" fill="transparent"/>${parts}</g>`
  }).join('')
  return `<svg class="obs-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">${bars}<line x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}" stroke="var(--line)"/></svg>${axis(buckets)}`
}

function lineChart(buckets, series, { fmt }) {
  const W = 600, H = 130
  const max = Math.max(1, ...buckets.flatMap(b => series.map(([k]) => Number(b[k]) || 0)))
  const x = i => (buckets.length <= 1 ? W / 2 : (i / (buckets.length - 1)) * W)
  const lines = series.map(([k, color]) => {
    const pts = buckets.map((b, i) => (b[k] == null ? null : `${x(i).toFixed(1)},${(H - 6 - ((Number(b[k]) || 0) / max) * (H - 14)).toFixed(1)}`)).filter(Boolean)
    return pts.length ? `<polyline fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts.join(' ')}"/>` : ''
  }).join('')
  return `<svg class="obs-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"><title>máximo ${fmt(max)}</title>${lines}<line x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}" stroke="var(--line)"/></svg>
    <div class="obs-axis"><span>0</span><span>máx. ${fmt(max)}</span></div>`
}

function axis(buckets) {
  if (!buckets.length) return ''
  const f = t => new Date(t).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  return `<div class="obs-axis"><span>${f(buckets[0].t)}</span><span>${f(buckets[buckets.length - 1].t)}</span></div>`
}

// ── explorer ────────────────────────────────────────────────────────────────
async function explorerView(deps) {
  const { api, esc, num, scope } = deps
  const [ev, facets] = await Promise.all([api('GET', `${scope.base}/events?${qs({ limit: 200 })}`), api('GET', `${scope.base}/facets?${qs()}`)])
  const active = Object.entries(filters).filter(([k, v]) => !['range', 'tenant'].includes(k) && v)
  return `<div class="obs-explorer">
    <aside class="card obs-facets">
      ${FACETS.map(([k, label]) => facets[k]?.length ? `<div class="facet"><div class="label">${label}</div>${facets[k].map(f => `<a href="#" data-obs="facet" data-k="${k}" data-v="${esc(f.value)}" class="${filters[k] === f.value ? 'on' : ''}"><span>${esc(NAME_LABEL[f.value] && k === 'name' ? `${f.value}` : f.value)}</span><b>${num(f.count)}</b></a>`).join('')}</div>` : '').join('')}
    </aside>
    <section class="stack">
      <form class="row" data-obs="search"><input name="q" placeholder="Buscar em mensagens, nomes e atributos (ex.: timeout, agendar, HTTP 500)" value="${esc(filters.q ?? '')}"><button>Buscar</button>
        <label class="check"><input type="checkbox" data-obs="live"> ao vivo</label>
        <a class="btn" href="/press/api${scope.base}/export?${qs()}" data-obs="export">Exportar NDJSON</a></form>
      ${active.length ? `<div class="row">${active.map(([k, v]) => `<span class="pill accent">${esc(k)}: ${esc(String(v).slice(0, 40))} <a href="#" data-obs="unfilter" data-k="${esc(k)}">×</a></span>`).join('')}<a href="#" data-obs="clear" class="sub">limpar filtros</a></div>` : ''}
      <div class="card" style="padding:0;overflow:auto"><table class="obs-events"><thead><tr><th>quando</th><th>nível</th><th>evento</th>${scope.global ? '<th>cliente</th>' : ''}<th>agente</th><th>ferramenta / modelo</th><th class="num">duração</th><th>detalhe</th></tr></thead>
        <tbody data-obs="rows">${ev.rows.map(r => eventRow(r, deps)).join('') || `<tr><td colspan="8" class="empty">Nada encontrado com estes filtros.</td></tr>`}</tbody></table></div>
      ${ev.rows.length >= 200 ? `<button data-obs="more" data-before="${ev.rows[ev.rows.length - 1].seq}">Carregar mais antigos</button>` : ''}
    </section></div>`
}

function eventRow(r, { esc, ms, scope }) {
  const time = new Date(r.ts)
  const tenant = scope.global ? `<td class="sub">${esc((scope.tenants ?? []).find(t => t.id === r.tenantId)?.name ?? '')}</td>` : ''
  const status = r.status && r.status !== 'ok' ? ` <span class="pill ${r.level === 'error' ? 'bad' : 'warn'}">${esc(r.status)}</span>` : ''
  const summary = r.message ?? summarize(r)
  return `<tr class="obs-row" data-obs="row" data-seq="${r.seq}">
    <td class="mono sub" title="${esc(time.toISOString())}">${time.toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
    <td><span class="pill ${LEVEL_PILL[r.level] ?? ''}">${esc(r.level)}</span></td>
    <td><code>${esc(r.name)}</code>${status}</td>${tenant}
    <td>${esc(r.agentSlug ?? '')}</td><td class="sub">${esc(r.tool ?? r.model ?? r.pluginId ?? '')}</td>
    <td class="num">${r.durationMs != null ? ms(r.durationMs) : ''}</td>
    <td class="sub obs-msg" translate="no">${esc(String(summary ?? '').slice(0, 160))}</td></tr>
    <tr class="obs-detail" data-detail="${r.seq}" hidden><td colspan="8">${detail(r, { esc, scope })}</td></tr>`
}

function summarize(r) {
  const a = r.attrs ?? {}
  if (r.name === 'http.request') return `${a.method ?? ''} ${a.path ?? ''} → ${a.statusCode ?? ''}`
  if (r.name === 'llm.call') return `${a.inputTokens ?? 0}+${a.cachedTokens ?? 0} → ${a.outputTokens ?? 0} tokens · ${a.finishReason ?? ''}`
  if (r.name === 'tool.call') return a.error ?? a.args ?? ''
  if (r.name === 'turn') return a.input ?? `${a.route ?? ''}`
  if (r.name === 'turn.route') return `${a.route} → ${a.agent}`
  if (r.name === 'egress.request') return `${a.method ?? 'GET'} ${a.host ?? ''}${a.path ?? ''} → ${a.statusCode ?? a.blocked ?? ''}`
  return a.reason ?? a.error ?? ''
}

function detail(r, { esc, scope }) {
  const ids = [['trace', r.traceId], ['span', r.spanId], ['pai', r.parentId], ['sessão', r.sessionId], ['conversa', r.conversationId]].filter(([, v]) => v)
  return `<div class="obs-kv">${ids.map(([k, v]) => `<span><b>${k}</b> <code>${esc(v)}</code></span>`).join('')}
    ${r.traceId ? `<a href="${scope.hash}/trace:${esc(r.traceId)}">abrir trace →</a>` : ''}
    ${r.conversationId && !scope.global ? `<a href="${scope.hash}/conv:${esc(r.conversationId)}">tudo desta conversa →</a>` : ''}
    ${r.erased ? '<span class="pill warn">conteúdo apagado (LGPD)</span>' : ''}</div>
    <pre class="obs-json">${esc(JSON.stringify(readable(r.attrs ?? {}), null, 2))}</pre>`
}

/** Content attributes are stored as (redacted) text; show JSON ones as objects again. */
function readable(attrs) {
  const out = {}
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'string' && /^[[{]/.test(v)) {
      try { out[k] = JSON.parse(v); continue } catch { /* truncated or plain text */ }
    }
    out[k] = v
  }
  return out
}

// ── trace waterfall ─────────────────────────────────────────────────────────
async function traceView(deps, traceId) {
  const { api, esc, ms, money, num, when, scope } = deps
  const { rows } = await api('GET', `${scope.base}/traces/${encodeURIComponent(traceId)}`)
  if (!rows.length) return '<div class="empty">Trace não encontrado (pode ter saído da janela de retenção).</div>'
  const t0 = Math.min(...rows.map(r => r.ts))
  const t1 = Math.max(...rows.map(r => r.ts + (r.durationMs ?? 0)))
  const total = Math.max(1, t1 - t0)
  // Depth-first, children in time order. Logs/events hang under the span they were written in.
  const kids = new Map()
  const ids = new Set(rows.filter(r => r.spanId).map(r => r.spanId))
  for (const r of rows) {
    const p = r.parentId && ids.has(r.parentId) ? r.parentId : ''
    if (!kids.has(p)) kids.set(p, [])
    kids.get(p).push(r)
  }
  for (const list of kids.values()) list.sort((a, b) => a.ts - b.ts || (a.kind === 'span' ? -1 : 1))
  const ordered = []
  const walk = (p, depth) => { for (const r of kids.get(p) ?? []) { ordered.push({ r, depth }); if (r.kind === 'span' && r.spanId) walk(r.spanId, depth + 1) } }
  walk('', 0)
  wfData = ordered.map(o => o.r)
  const sum = k => rows.filter(r => r.name === 'llm.call').reduce((a, r) => a + (Number(r.attrs?.[k]) || 0), 0)
  const turn = rows.find(r => r.name === 'turn')
  const errors = rows.filter(r => r.level === 'error').length
  const color = r => (r.level === 'error' ? 'var(--bad)' : r.level === 'warn' ? 'var(--warn)' : r.name === 'llm.call' ? 'var(--accent)' : r.name === 'tool.call' ? 'var(--ok)' : '#9aa5b8')
  return `<div class="card stack">
    <div class="row"><h2${turn?.attrs?.input ? ' translate="no"' : ''}>${esc(turn?.attrs?.input ? `“${String(turn.attrs.input).slice(0, 90)}”` : 'Trace')}</h2><span class="spacer"></span><code class="sub">${esc(traceId)}</code></div>
    <div class="row sub">${when(new Date(t0).toISOString())} · total ${ms(total)} · ${num(rows.filter(r => r.name === 'llm.call').length)} chamadas ao modelo · ${num(rows.filter(r => r.name === 'tool.call').length)} ferramentas ·
      tokens ${num(sum('inputTokens'))} + ${num(sum('cachedTokens'))} cache → ${num(sum('outputTokens'))} · ${money(sum('costUsd'))}
      ${errors ? `<span class="pill bad">${errors} erro(s)</span>` : '<span class="pill ok">sem erros</span>'}
      ${turn?.conversationId && !scope.global ? `<a href="${scope.hash}/conv:${esc(turn.conversationId)}">conversa inteira →</a>` : ''}</div>
    ${turn?.attrs?.output ? `<div class="obs-answer"><b>Resposta:</b> <span translate="no">${esc(String(turn.attrs.output).slice(0, 600))}</span></div>` : ''}
    <div class="obs-waterfall">${ordered.map(({ r, depth }, i) => {
      const left = ((r.ts - t0) / total) * 100
      const width = r.kind === 'span' ? Math.max(0.4, ((r.durationMs ?? 0) / total) * 100) : 0
      const label = r.kind === 'span' ? (NAME_LABEL[r.name] ?? r.name) : `${r.kind === 'log' ? '✎' : '◆'} ${r.message ?? r.name}`
      const facet = r.tool ?? (r.name === 'llm.call' ? `${r.model ?? ''} · passo ${r.attrs?.step ?? ''}` : r.name === 'agent.run' ? r.agentSlug : r.pluginId) ?? ''
      return `<div class="wf-row ${r.kind}" data-obs="wf" data-i="${i}">
        <div class="wf-label" style="padding-left:${depth * 14 + 6}px" title="${esc(r.name)}"><span>${esc(String(label).slice(0, 70))}</span> <span class="sub">${esc(String(facet))}</span></div>
        <div class="wf-track">${r.kind === 'span' ? `<i style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;background:${color(r)}"></i><em style="left:${Math.min(92, left + width).toFixed(2)}%">${ms(r.durationMs)}</em>` : `<b style="left:${left.toFixed(2)}%;background:${color(r)}"></b>`}</div>
      </div>`
    }).join('')}</div>
    <div data-obs="wf-detail" class="sub">Clique numa linha para ver os atributos (prompt, argumentos, resultado, tokens).</div>
  </div>`
}

// ── global config ───────────────────────────────────────────────────────────
async function configView({ api, esc, num, scope }) {
  const c = await api('GET', '/global/telemetry/config')
  const dis = scope.canConfig ? '' : 'disabled'
  return `<div class="cols-2">
    <form class="card stack" data-obs="config"><h2>Captura e retenção</h2>
      <label class="field">Conteúdo das conversas na telemetria<span class="help">“redigido” guarda o texto sem CPF, CNPJ, cartão, e-mail e telefone. Segredos (tokens, chaves, senhas) são mascarados em qualquer modo.</span>
        <select name="captureContent" ${dis}>${[['redacted', 'redigido (padrão)'], ['none', 'não guardar texto (só metadados)'], ['full', 'completo (depuração)']].map(([v, l]) => `<option value="${v}" ${c.captureContent === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Retenção (dias)<input name="retentionDays" type="number" min="1" max="400" value="${esc(c.retentionDays)}" ${dis}></label>
      <label class="field">Nível mínimo registrado<select name="minLevel" ${dis}>${['debug', 'info', 'warn', 'error'].map(v => `<option ${c.minLevel === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <div class="sub">Linhas guardadas: ${num(c.rows)} · mais antiga: ${c.oldestTs ? new Date(c.oldestTs).toLocaleString(locale) : '—'} · saída JSON no stdout: ${c.stdout ? 'ligada' : 'desligada'} (<code>PRESS_LOG_FORMAT=json</code>)</div>
      ${scope.canConfig ? '<button class="primary" style="align-self:flex-start">Salvar</button>' : ''}</form>
    <div class="card stack"><h2>Integridade</h2>
      <p class="sub">Cada linha de telemetria é encadeada por hash, como a auditoria: alterar, inserir ou remover uma linha quebra a cadeia. Apagar o conteúdo de um cliente (LGPD) mantém a cadeia verificável.</p>
      <button data-obs="verify" style="align-self:flex-start">Verificar cadeia agora</button><div data-obs="verify-out"></div>
      <p class="sub">Para enviar a telemetria ao Datadog, a um coletor OpenTelemetry ou a um webhook, e para configurar alertas, use o plugin <b>Observabilidade: exportação e alertas</b> em Plataforma → Plugins.</p></div>
  </div>`
}

// ── listeners ───────────────────────────────────────────────────────────────
function mount(root, deps, mode) {
  if (!root) return
  const { api, esc } = deps
  const body = root.querySelector('[data-obs-body]')
  const rerender = async () => {
    const out = await observabilityView({ ...deps, sub: mode === 'painel' ? '' : mode === 'explorar' ? 'explorar' : deps.sub })
    root.outerHTML = out.html
    out.mount(document.getElementById('main'))
  }

  root.addEventListener('change', async e => {
    const el = e.target
    if (el.dataset.obs === 'range') { filters.range = el.value; await rerender() }
    if (el.dataset.obs === 'tenant') { filters.tenant = el.value || undefined; await rerender() }
    if (el.dataset.obs === 'live') {
      clearInterval(liveTimer)
      if (!el.checked) return
      liveTimer = setInterval(async () => {
        if (!document.body.contains(root)) return clearInterval(liveTimer)
        const tbody = root.querySelector('[data-obs="rows"]')
        const top = tbody?.querySelector('[data-seq]')?.dataset.seq ?? 0
        try {
          const ev = await api('GET', `${deps.scope.base}/events?${qs({ after: top, limit: 100 })}`)
          if (ev.rows.length) { tbody.querySelector('.empty')?.closest('tr')?.remove(); tbody.insertAdjacentHTML('afterbegin', ev.rows.map(r => eventRow(r, deps)).join('')) }
        } catch { clearInterval(liveTimer) }
      }, 3000)
    }
  })

  root.addEventListener('submit', async e => {
    const f = e.target
    if (f.dataset.obs === 'search') {
      e.preventDefault()
      filters.q = new FormData(f).get('q')?.trim() || undefined
      await rerender()
    }
    if (f.dataset.obs === 'config') {
      e.preventDefault()
      const fd = new FormData(f)
      try {
        await api('PUT', '/global/telemetry/config', { captureContent: fd.get('captureContent'), retentionDays: Number(fd.get('retentionDays')), minLevel: fd.get('minLevel') })
        flash(root, 'Configuração salva.')
      } catch (err) { flash(root, err.message, true) }
    }
  })

  root.addEventListener('click', async e => {
    const el = e.target.closest('[data-obs]')
    if (!el) return
    const act = el.dataset.obs
    if (act === 'facet') {
      e.preventDefault()
      filters[el.dataset.k] = filters[el.dataset.k] === el.dataset.v ? undefined : el.dataset.v
      if (mode !== 'explorar') { location.hash = `${deps.scope.hash}/explorar`; return }
      await rerender()
    } else if (act === 'unfilter') {
      e.preventDefault(); filters[el.dataset.k] = undefined; await rerender()
    } else if (act === 'clear') {
      e.preventDefault(); for (const k of Object.keys(filters)) if (!['range', 'tenant'].includes(k)) filters[k] = undefined; await rerender()
    } else if (act === 'row') {
      const d = root.querySelector(`[data-detail="${el.dataset.seq}"]`)
      if (d) d.hidden = !d.hidden
    } else if (act === 'more') {
      const ev = await api('GET', `${deps.scope.base}/events?${qs({ before: el.dataset.before, limit: 200 })}`)
      root.querySelector('[data-obs="rows"]').insertAdjacentHTML('beforeend', ev.rows.map(r => eventRow(r, deps)).join(''))
      if (ev.rows.length < 200) el.remove(); else el.dataset.before = ev.rows[ev.rows.length - 1].seq
    } else if (act === 'export') {
      // The API needs the bearer token, so download through fetch instead of a plain link.
      e.preventDefault()
      const res = await fetch(el.getAttribute('href'), { headers: { authorization: `Bearer ${localStorage.getItem('press.token')}` } })
      if (!res.ok) return flash(root, `exportação falhou (${res.status})`, true)
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a'); a.href = url; a.download = `telemetria-${new Date().toISOString().slice(0, 16)}.ndjson`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } else if (act === 'wf') {
      const r = wfData[Number(el.dataset.i)]
      root.querySelectorAll('.wf-row.on').forEach(x => x.classList.remove('on'))
      el.classList.add('on')
      root.querySelector('[data-obs="wf-detail"]').innerHTML = detail(r, deps).replace(/<a href="[^"]*\/trace:[^"]*">abrir trace →<\/a>/, '')
    } else if (act === 'verify') {
      el.disabled = true
      try {
        const v = await api('GET', '/global/telemetry/verify')
        root.querySelector('[data-obs="verify-out"]').innerHTML = v.ok
          ? `<span class="pill ok">cadeia íntegra</span> <span class="sub">${v.rows} linhas verificadas${v.erased ? `, ${v.erased} com conteúdo apagado` : ''}</span>`
          : `<span class="pill bad">cadeia quebrada na linha ${esc(v.brokenAt)}</span> <span class="sub">${esc(VERIFY_REASON[v.reason] ?? v.reason)}</span>`
      } finally { el.disabled = false }
    }
  })
  void body
}

function flash(root, msg, bad = false) {
  const el = document.createElement('div')
  el.className = `toast${bad ? ' bad' : ''}`
  el.textContent = msg
  document.body.append(el)
  setTimeout(() => el.remove(), bad ? 6000 : 2600)
  void root
}
