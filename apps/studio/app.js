// Studio — one admin for every client, no build step.
// Views are functions that return HTML; actions are delegated through data-act.
// A view may instead return { html, mount } when it owns listeners of its own (Observabilidade).
import { observabilityView } from './observability.js'
import { track } from '/analytics.js'
import { decodeCsv, leadsFromCsv } from './csv.js'
import { known, locale, localeSelect, t as tr } from './i18n.js'

const $ = (sel, el = document) => el.querySelector(sel)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
/** Data written by people or models: the DOM translator leaves it as written. */
const nt = v => `<span translate="no">${esc(v)}</span>`
const money = v => `US$ ${Number(v ?? 0).toFixed(Number(v) < 1 ? 4 : 2)}`
const num = v => Number(v ?? 0).toLocaleString(locale)
const ms = v => (v == null ? '—' : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`)
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,!?])/g, '$1<b>$2</b>')
const when = v => (v ? new Date(v.replace(' ', 'T') + (v.includes('Z') || v.includes('+') ? '' : 'Z')).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '')
/** "há 5 min", with the exact date on hover: recency is what people scan for in a history. */
const ago = v => {
  if (!v) return ''
  const d = new Date(v.replace(' ', 'T') + (v.includes('Z') || v.includes('+') ? '' : 'Z'))
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000)
  const txt = s < 60 ? 'agora' : s < 3600 ? `há ${Math.floor(s / 60)} min` : s < 86400 ? `há ${Math.floor(s / 3600)} h` : s < 86400 * 30 ? `há ${Math.floor(s / 86400)} d` : when(v)
  return `<time datetime="${esc(d.toISOString())}" title="${esc(when(v))}">${txt}</time>`
}

const state = { token: localStorage.getItem('press.token'), me: null, meta: null, tenants: [], tenant: null, cache: {}, noAuth: false }
/** No Authorization header at all without a token: the server may run with PRESS_AUTH_DISABLED=1 (local dev). */
const authHeader = () => (state.token ? { authorization: `Bearer ${state.token}` } : {})

// ── api ─────────────────────────────────────────────────────────────────────
async function api(method, path, body) {
  const res = await fetch(`/press/api${path}`, {
    method, headers: { ...authHeader(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) { logout(); throw new Error('sessão expirada') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(res.status === 402 ? `${data.error ?? 'Limite da edição atingido.'}${' — veja Licença e edição.'}` : data.error ?? `erro ${res.status}`)
    err.status = res.status
    throw err
  }
  return data
}

async function stream(path, body, onEvent) {
  const res = await fetch(`/press/api${path}`, { method: 'POST', headers: { ...authHeader(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `erro ${res.status}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2)
      const data = chunk.split('\n').find(l => l.startsWith('data: '))
      if (data) onEvent(JSON.parse(data.slice(6)))
    }
  }
}

function toast(msg, bad = false) {
  const el = document.createElement('div')
  el.className = `toast${bad ? ' bad' : ''}`
  el.textContent = msg
  document.body.append(el)
  setTimeout(() => el.remove(), bad ? 6000 : 2600)
}

/** The product's name (config/product.yaml): from the page the server rendered, then from /meta. */
const productName = () => [document.documentElement.dataset.product, state.meta?.product?.name].find(v => v && !v.startsWith('__')) ?? 'Studio'

/** Providers with a key set (from config/providers.yaml). */
const onProviders = () => (state.meta?.providers?.providers ?? []).filter(p => p.available)
const availableModels = () => onProviders().flatMap(p => p.models.filter(m => m.available).map(m => ({ ...m, provider: p.label })))

/** What a brand import found, as a compact preview. */
function brandPreview(b) {
  const th = b.theme
  const sw = c => (c ? `<span title="${esc(c)}" style="display:inline-block;width:22px;height:22px;border-radius:6px;border:1px solid var(--line);background:${esc(c)}"></span>` : '')
  return `<div class="card stack" style="gap:8px">
    <div class="row">${th.logo_url ? `<img src="${esc(th.logo_url)}" alt="" style="width:40px;height:40px;border-radius:10px;object-fit:cover;border:1px solid var(--line)">` : ''}
      <div><b>${nt(b.name)}</b><div class="sub">${esc(th.tagline || b.url)}</div></div></div>
    <div class="row" style="gap:6px">${sw(th.accent)}${sw(th.accent_2)}${sw(th.background)}${sw(th.text)}
      <span class="sub">${esc(th.font_family || th.font)} · modo ${esc(th.mode)}</span></div>
    ${th.starters?.length ? `<div class="sub">Sugestões: ${th.starters.map(esc).join(' · ')}</div>` : ''}
    ${b.knowledge ? `<div class="sub">+ documento "${nt(b.knowledge.title)}" (${num(b.knowledge.text.length)} caracteres) na base de conhecimento</div>` : ''}
    ${b.notes?.length ? `<div class="sub">${b.notes.map(esc).join(' · ')}</div>` : ''}
  </div>`
}

function modal(html, onMount) {
  const back = document.createElement('div')
  back.className = 'modal-back'
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`
  // A review comment or a release note must not vanish on a stray click outside.
  let dirty = false
  back.addEventListener('input', () => { dirty = true })
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey) }
  const leave = () => { if (!dirty || confirm('Descartar o que você digitou?')) close() }
  const onKey = e => { if (e.key === 'Escape' && document.body.contains(back)) leave() }
  document.addEventListener('keydown', onKey)
  back.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); else if (e.target === back) leave() })
  document.body.append(back)
  onMount?.(back.firstElementChild, close)
}

/** Run one request from a button: disabled while in flight, so a double click never sends it twice. */
async function busy(btn, fn) {
  if (btn.disabled) return
  const label = btn.textContent
  btn.disabled = true
  btn.setAttribute('aria-busy', 'true')
  btn.textContent = `${label}…`
  try { await fn() } finally { if (btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); btn.textContent = label } }
}

const can = (perm, tenant = state.tenant) => (tenant?.permissions ?? []).includes(perm)
const canGlobal = perm => (state.me?.globalPermissions ?? []).includes(perm)

/** Roles of the platform and the custom ones (Enterprise). Null when the person cannot read them: the selects then offer the built-in roles only. */
const rolesCatalog = () => api('GET', '/global/roles').catch(() => null)
const customRolesOf = (catalog, scope) => (catalog?.custom ?? []).filter(r => r.scope === scope)

/** Downloads an audit export with the session's header: the token never goes in the URL. */
async function downloadAudit(path, format, note, filename = 'auditoria.' + format) {
  note.innerHTML = ''
  const res = await fetch('/press/api' + path + (format ? '?' + new URLSearchParams({ format }) : ''), { headers: authHeader() })
  if (res.status === 401) { logout(); return }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    note.innerHTML = `<div class="notice ${res.status === 402 ? 'warn' : 'bad'}">${esc(data.error ?? `erro ${res.status}`)}${res.status === 402 ? ' <a href="#/g/licenca">Licença e edição</a>' : ''}</div>`
    return
  }
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
/** The new version the check-in learned about, for people who administer the network; otherwise null. */
const checkinUpdate = () => (canGlobal('policy.global.edit') ? api('GET', '/global/license').then(l => (l.checkin?.updateAvailable ? l.checkin : null)).catch(() => null) : Promise.resolve(null))
const updateLine = u => `Versão nova disponível: ${esc(u.latest)}${u.url ? ` <a href="${esc(u.url)}" target="_blank" rel="noopener">ver</a>` : ''}`
const exportButtons = path => `<div data-export><div class="row" style="gap:6px"><button class="sm" data-act="audit-export" data-path="${esc(path)}" data-format="csv">Exportar CSV</button><button class="sm" data-act="audit-export" data-path="${esc(path)}" data-format="jsonl">Exportar JSONL</button></div><div data-export-note></div></div>`

// ── single sign-on ─────────────────────────────────────────────────────────
const SSO_KEY = 'press.sso.browser'
const randomSecret = () => { const b = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }

async function renderSso(root) {
  const q = new URLSearchParams(location.hash.slice('#/sso?'.length))
  const code = q.get('code'), st = q.get('state'), browser = sessionStorage.getItem(SSO_KEY)
  // The code works once: take it out of the address bar and the history first.
  history.replaceState(null, '', location.pathname + '#/sso')
  const fail = msg => { root.innerHTML = `<div class="login"><div class="card stack"><div class="brand"><span class="dot"></span>${esc(productName())} Studio</div>
    <div class="notice bad">${esc(msg)}</div><a href="#/">Voltar ao login</a></div></div>` }
  root.innerHTML = `<div class="login"><div class="card stack"><div class="brand"><span class="dot"></span>${esc(productName())} Studio</div><p class="sub">Entrando…</p></div></div>`
  try {
    if (!code || !st) throw new Error(q.get('error') ? `O login único não foi concluído: ${q.get('error')}` : 'O login único não foi concluído.')
    if (!browser) throw new Error('Este login foi iniciado em outro navegador. Comece de novo pela página de entrada.')
    const res = await fetch('/press/v1/auth/sso/finish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, state: st, browser }) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `erro ${res.status}`)
    sessionStorage.removeItem(SSO_KEY)
    state.token = data.token; localStorage.setItem('press.token', state.token); state.me = null
    track('signed_in')
    history.replaceState(null, '', location.pathname + '#/')
    await render()
  } catch (e) { sessionStorage.removeItem(SSO_KEY); fail(e.message) }
}

// ── releases ───────────────────────────────────────────────────────────────
const STAGE = { stable: 'estável', beta: 'beta', alpha: 'alfa' }
const TRACK_KEYS = ['beta', 'alpha']
const RELEASE_STATUS = { pending: ['aguardando aprovação', 'warn'], approved: ['aprovada', 'ok'], rejected: ['recusada', 'bad'], withdrawn: ['retirada', ''] }
const statusPill = s => `<span class="pill ${RELEASE_STATUS[s]?.[1] ?? ''}">${esc(RELEASE_STATUS[s]?.[0] ?? s)}</span>`
const stagePill = (stage, r) => `<span class="pill stage-${stage}">${STAGE[stage]}${r && stage !== 'stable' ? ` ${r.percent}%` : ''}</span>`
/** stage of each live version: { 5: 'stable', 7: 'alpha' } */
const liveStages = ro => Object.fromEntries(['stable', 'beta', 'alpha'].filter(k => ro[k]).map(k => [ro[k].version, k]))
const delivery = (track, percent) => (track === 'stable' || !track ? 'estável (100%)' : `${STAGE[track]} ${percent}%`)

function rolloutBar(ro) {
  const seg = k => (ro[k] && ro[k].percent > 0 ? `<span class="${k}" style="width:${ro[k].percent}%" title="${STAGE[k]}: v${ro[k].version}, ${ro[k].percent}% dos clientes">${STAGE[k]} v${ro[k].version} · ${ro[k].percent}%</span>` : '')
  return `<div class="rollout-bar">${seg('alpha')}${seg('stable')}${seg('beta')}</div>`
}

/** Keep changed lines plus two lines of context around them. */
function collapse(lines) {
  const keep = lines.map((l, i) => l.op !== ' ' || lines.slice(Math.max(0, i - 2), i + 3).some(x => x.op !== ' '))
  const out = []
  lines.forEach((l, i) => { if (keep[i]) out.push(l); else if (out.at(-1)?.op !== '…') out.push({ op: '…' }) })
  return out
}

function diffHtml(changes, label, empty = 'Nenhuma diferença em relação à versão estável.') {
  if (!changes.length) return `<div class="sub">${esc(empty)}</div>`
  const KIND = { added: ['adicionado', 'ok'], removed: ['removido', 'bad'], changed: ['alterado', ''], reordered: ['ordem alterada', ''] }
  const val = v => esc(typeof v === 'string' ? v : JSON.stringify(v, null, 2))
  return `<div class="diff">${changes.map(c => {
    const head = `<div class="diff-head">${label ? `<b>${esc(label(c.path))}</b>` : `<code>${esc(c.path || 'spec')}</code>`}<span class="pill ${KIND[c.kind][1]}">${KIND[c.kind][0]}</span></div>`
    const body = c.lines
      ? `<pre class="diff-lines">${collapse(c.lines).map(l => (l.op === '…' ? '<span class="ctx">…</span>' : `<span class="${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'ctx'}">${l.op} ${esc(l.text)}</span>`)).join('')}</pre>`
      : c.added || c.removed
        ? `<div class="diff-lines" translate="no">${c.removed.map(x => `<span class="del">− ${esc(x)}</span>`).join('')}${c.added.map(x => `<span class="add">+ ${esc(x)}</span>`).join('')}${!c.added.length && !c.removed.length ? '<span class="ctx">mesma lista, outra ordem</span>' : ''}</div>`
        : `<div class="diff-vals" translate="no">${c.before !== undefined ? `<div class="del">− ${val(c.before)}</div>` : ''}${c.after !== undefined ? `<div class="add">+ ${val(c.after)}</div>` : ''}</div>`
    return `<div class="diff-item">${head}${body}</div>`
  }).join('')}</div>`
}

/** Track + percentage picker shared by submit, review and canary modals. */
function deliveryFields(prefix, { track = 'stable', percent = 10, allowNone = false, stableOnly = false } = {}) {
  const opts = [...(allowNone ? [['', 'só aprovar (entregar depois)']] : []), ['alpha', 'alfa: uma fatia pequena primeiro'], ['beta', 'beta: uma fatia maior'], ['stable', 'estável: 100% dos clientes']]
  return `<div class="row" style="align-items:flex-end">
    <label class="field" style="flex:1">Entrega<select id="${prefix}-track" ${stableOnly ? 'disabled' : ''}>${opts.map(([v, l]) => `<option value="${v}" ${v === (stableOnly ? 'stable' : track ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field" style="width:140px" id="${prefix}-pct-wrap">% dos clientes<input id="${prefix}-pct" type="number" min="1" max="100" value="${esc(percent ?? 10)}"></label></div>`
}
function wireDelivery(m, prefix) {
  const sel = m.querySelector(`#${prefix}-track`)
  const sync = () => { m.querySelector(`#${prefix}-pct-wrap`).style.visibility = ['alpha', 'beta'].includes(sel.value) ? 'visible' : 'hidden' }
  sel.onchange = sync
  sync()
  return () => ({ track: sel.value || null, percent: Number(m.querySelector(`#${prefix}-pct`).value) })
}

const SECTION_LABEL = { agents: 'Agentes', rules: 'Regras', theme: 'Aparência', channels: 'Canais' }
const SECTION_PAGE = { agents: 'agentes', rules: 'regras', theme: 'tema', channels: 'tema' }
const SECTION_PERM_UI = { agents: 'agents.edit', rules: 'agents.edit', theme: 'theme.edit', channels: 'channels.edit' }

/** Who gets a publication, in words: "todos os clientes" or "10% dos clientes (alfa)". */
const audienceText = (track, percent) => (!track || track === 'stable' ? tr('todos os clientes') : tr(`${percent}% dos clientes (${tr(STAGE[track])})`))
/** Where publishing lands for this client, in plain words. */
const publishTarget = t => (!t.publishedVersion ? tr('todos os clientes') : audienceText(t.release.track, t.release.percent))
/** What "Publicar" does here: one sentence, shown next to every publish action. */
const strategyText = t => (t.release.requireReview
  ? tr(`Ao publicar: um aprovador revisa, depois vai para ${publishTarget(t)}`)
  : tr(`Ao publicar: vai na hora para ${publishTarget(t)}`))

const ICON = {
  live: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  draft: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-7.5 7.5H3v-3z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  review: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8 5v3.3l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  empty: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-dasharray="2.5 2.2"/></svg>',
}

/**
 * The state of one construct part, in plain language. One vocabulary for every page:
 *   live    everything here is what customers get
 *   draft   changes saved, not published (customers still get the live version)
 *   review  waiting for an approver; editing is locked
 *   first   nothing live yet
 */
function sectionState(t, section) {
  const s = t.sections?.[section] ?? { changes: 0, branch: null, live: null }
  const n = s.changes
  const mud = n === 1 ? '1 mudança' : `${n} mudanças`
  const liveText = s.live?.stage && s.live.stage !== 'stable'
    ? `v${s.live.version} para ${audienceText(s.live.stage, t.release.rollout?.[s.live.stage]?.percent)}`
    : `v${s.live?.version ?? t.publishedVersion} para todos os clientes`
  if (s.branch?.status === 'review') return { tone: 'review', n, version: s.branch.releaseVersion, headline: 'Aguardando aprovação', detail: 'Um aprovador precisa revisar. A edição volta quando a revisão terminar.' }
  if (!t.publishedVersion) return n || s.branch
    ? { tone: 'draft', n, headline: 'Pronto para a primeira publicação', detail: 'Nada no ar ainda. A primeira publicação leva o cliente inteiro.' }
    : { tone: 'empty', n, headline: 'Nada no ar ainda', detail: 'Edite e publique para os clientes verem.' }
  if (n) return { tone: 'draft', n, headline: `Rascunho com ${mud}`, detail: `Os clientes ainda veem a v${t.publishedVersion}.` }
  return { tone: 'live', n, headline: 'Tudo publicado', detail: `No ar: ${liveText}.` }
}

/**
 * Two separate rows, never one progress line: what customers get NOW, and what
 * is waiting. A progress line next to "v2 no ar" read as "nothing is live".
 */
function releaseFacts(t, section, st) {
  const canaries = TRACK_KEYS.filter(k => t.release.rollout?.[k])
  const liveVal = !t.publishedVersion ? '<span class="sub">nada ainda</span>'
    : st.tone === 'live' && t.sections?.[section]?.live?.stage && t.sections[section].live.stage !== 'stable'
      ? `<b>v${t.sections[section].live.version}</b> para ${esc(audienceText(t.sections[section].live.stage, t.release.rollout[t.sections[section].live.stage]?.percent))}`
      : `<b>v${t.publishedVersion}</b> para todos${canaries.length ? ` <span class="sub">(${canaries.map(k => `${STAGE[k]} v${t.release.rollout[k].version} em ${t.release.rollout[k].percent}%`).join(', ')})</span>` : ''}`
  const draftVal = st.tone === 'review' ? `<b>v${st.version}</b> aguardando aprovação`
    : st.n ? `<b>${st.n === 1 ? '1 mudança' : `${st.n} mudanças`}</b> ainda não publicada${st.n === 1 ? '' : 's'}`
      : '<span class="sub">nenhuma mudança</span>'
  return `<dl class="release-facts"><div class="${t.publishedVersion ? 'on' : ''}"><dt>No ar</dt><dd>${liveVal}</dd></div><div class="${st.tone === 'review' ? 'wait' : st.n ? 'pending' : ''}"><dt>${st.tone === 'review' ? 'Em aprovação' : 'Rascunho'}</dt><dd>${draftVal}</dd></div></dl>`
}

/** Release mode: `simple` = everything saved goes out together; `advanced` = pick the parts of each version. */
const isAdvanced = t => t.release?.mode === 'advanced'
/** Parts a version carries: `agents,theme` → ['agents', 'theme']. */
const sectionsOfVersion = v => String(v?.section ?? '').split(',').filter(Boolean)
const partsLabel = list => list.map(k => SECTION_LABEL[k] ?? k).join(' + ')
const partChips = list => list.map(k => `<span class="part-chip">${esc(SECTION_LABEL[k] ?? k)}</span>`).join('')

/**
 * Montar versão: one dialog for both modes.
 *   simple    every part with saved changes goes in; nothing to choose
 *   advanced  each part with changes is a checkbox: in this version, or held
 *             for a later one (it stays saved in its rascunho, nothing is lost)
 * The right column is the version line: what is live, this cut, what waits.
 */
async function openCut(t, { only } = {}) {
  const advanced = isAdvanced(t)
  let p = await api('GET', `/tenants/${t.id}/cut/preview`)
  const keys = Object.keys(SECTION_LABEL)
  const ready = keys.filter(k => p.parts[k].ready)
  if (!ready.length) { toast('Nada para publicar: tudo já está no ar ou em aprovação.'); return }
  const locked = !advanced || p.firstRelease
  const picked = new Set(locked ? ready : only && ready.includes(only) ? [only] : ready)
  const review = p.policy.requireReview
  const target = p.firstRelease ? 'todos os clientes' : audienceText(p.policy.track, p.policy.percent)
  const next = p.nextVersion
  const mud = n => (n === 1 ? '1 mudança' : `${n} mudanças`)
  let summaryTouched = false
  let seq = 0

  const row = k => {
    const part = p.parts[k]
    const n = part.changes.length
    if (part.review) return `<div class="cut-part off"><span class="cut-box" aria-hidden="true"></span><div><b>${esc(part.label)}</b><span class="sub">em aprovação na v${esc(part.review)} · não entra em outra versão até a revisão terminar</span></div><span class="pill warn">v${esc(part.review)}</span></div>`
    if (!part.ready) return `<div class="cut-part off"><span class="cut-box" aria-hidden="true"></span><div><b>${esc(part.label)}</b><span class="sub">sem mudanças · igual ao que está no ar</span></div><span class="pill">no ar</span></div>`
    const on = picked.has(k)
    const box = locked
      ? `<span class="cut-box on" aria-hidden="true">${ICON.live}</span>`
      : `<input type="checkbox" class="cut-check" data-part="${k}" id="cut-${k}" ${on ? 'checked' : ''} aria-describedby="cut-${k}-st">`
    return `<div class="cut-part ${on ? 'in' : 'held'}">${box}
      <div style="min-width:0"><label for="cut-${k}"><b>${esc(part.label)}</b></label>
        <span class="sub" id="cut-${k}-st">${on ? `${mud(n)} · entra na v${next}` : `${mud(n)} · fica para uma próxima versão, continua salvo`}${part.by ? ` · rascunho de ${esc(part.by)}${part.since ? ` ${ago(part.since)}` : ''}` : ''}</span>
        <details class="cut-diff"><summary>ver ${mud(n)}</summary>${diffHtml(part.changes, specPathLabel)}</details></div>
      <span class="pill ${on ? 'accent' : ''}">${on ? `v${next}` : 'depois'}</span></div>`
  }

  const line = () => {
    const inCut = keys.filter(k => picked.has(k))
    const held = ready.filter(k => !picked.has(k))
    const waiting = keys.filter(k => p.parts[k].review)
    const ro = t.release.rollout
    const step = (cls, kicker, title, body) => `<li class="cut-step ${cls}"><span class="cut-dot"></span><div><span class="release-kicker">${kicker}</span><b>${title}</b>${body ? `<span class="sub">${body}</span>` : ''}</div></li>`
    return `<ol class="cut-line">
      ${p.firstRelease ? step('live', 'No ar', 'nada ainda', 'os clientes ainda não conversam com os agentes')
        : step('live', 'No ar', `v${esc(ro.stable.version)} estável`, TRACK_KEYS.filter(k => ro[k]).map(k => `v${ro[k].version} em ${ro[k].percent}% (${STAGE[k]})`).join(' · ') || 'para todos os clientes')}
      ${waiting.length ? step('wait', 'Em aprovação', [...new Set(waiting.map(k => `v${p.parts[k].review}`))].join(', '), esc(partsLabel(waiting))) : ''}
      ${step('cut', 'Esta versão', inCut.length ? `v${next} · ${esc(partsLabel(inCut))}` : `v${next} · escolha pelo menos uma parte`, inCut.length ? (review ? `vai para aprovação, depois para ${esc(target)}` : `vai agora para ${esc(target)}`) : '')}
      ${held.length ? step('held', 'Próxima versão', esc(partsLabel(held)), 'guardado no rascunho: aparece aqui de novo no próximo corte') : ''}
    </ol>`
  }

  const outcome = () => {
    const n = keys.filter(k => picked.has(k)).length
    if (!n) return 'Nenhuma parte escolhida.'
    const what = locked ? (p.firstRelease ? 'A primeira versão leva o cliente inteiro.' : 'Tudo o que foi salvo vai junto, numa única publicação.') : `Só ${n === 1 ? 'a parte marcada vai' : `as ${n} partes marcadas vão`} nesta versão. As outras continuam no rascunho.`
    return `${what} ${review ? `Vai para <b>aprovação</b>; depois de aprovada, entra para <b>${esc(target)}</b>.` : `Entra <b>agora</b> para <b>${esc(target)}</b>.${p.firstRelease ? '' : ' Dá para parar ou voltar em Versões.'}`}`
  }

  const goLabel = () => {
    const n = keys.filter(k => picked.has(k)).length
    if (review) return `Enviar v${next} para aprovação`
    return locked ? `Publicar v${next}` : `Publicar v${next} com ${n === 1 ? '1 parte' : `${n} partes`}`
  }

  modal(`<div class="row"><h2>${locked ? `Publicar v${next}` : `Montar a v${next}`}</h2><span class="pill ${advanced ? 'accent' : ''}" title="Muda em Política">${advanced ? 'versionamento avançado' : 'versionamento simples'}</span></div>
    <div class="cut-grid">
      <div class="stack" style="gap:10px">
        <div class="row"><span class="release-kicker">${locked ? 'O que vai nesta versão' : 'Escolha o que entra nesta versão'}</span><span class="spacer"></span>
          ${locked ? '' : '<button class="sm ghost" id="cut-all">Todas</button><button class="sm ghost" id="cut-none">Nenhuma</button>'}</div>
        <div class="cut-parts" id="cut-parts">${keys.map(row).join('')}</div>
        ${!advanced && can('policy.local.edit') && ready.length > 1 && !p.firstRelease ? `<div class="help">Quer soltar ${esc(partsLabel(ready.slice(0, 2)))} agora e deixar o resto para depois? Ative o <a href="#/t/${esc(t.slug)}/politica" data-close>versionamento avançado</a>.</div>` : ''}
      </div>
      <aside class="cut-aside"><span class="release-kicker">Linha de versões</span><div id="cut-line">${line()}</div></aside>
    </div>
    <div class="what-happens" role="note"><span class="release-kicker">O que acontece</span><span id="cut-outcome">${outcome()}</span></div>
    <label class="field">O que mudou<span class="help">${review ? 'O aprovador lê isto primeiro.' : 'Fica no histórico.'} Preenchido a partir das partes escolhidas: ajuste com suas palavras.</span><textarea id="cut-summary" maxlength="4000" rows="4">${esc(p.suggestedSummary ?? '')}</textarea></label>
    <label class="field">O que você testou<span class="help">${review ? 'Ajuda o aprovador a decidir.' : 'Opcional.'}</span><textarea id="cut-testing" maxlength="4000" rows="2" placeholder="Ex.: 5 conversas no Testar, perguntas de preço e prazo"></textarea></label>
    <div class="row"><span class="spacer"></span><button data-close>Cancelar</button><button class="primary" id="cut-go">${esc(goLabel())}</button></div>`, (m, close) => {
    m.classList.add('wide')
    const go = m.querySelector('#cut-go')
    const summary = m.querySelector('#cut-summary')
    summary.addEventListener('input', () => { summaryTouched = true })
    const paint = () => {
      m.querySelector('#cut-parts').innerHTML = keys.map(row).join('')
      m.querySelector('#cut-line').innerHTML = line()
      m.querySelector('#cut-outcome').innerHTML = outcome()
      go.textContent = goLabel()
      go.disabled = !picked.size
    }
    const reload = async () => {
      const mine = ++seq
      if (!picked.size) { if (!summaryTouched) summary.value = ''; return }
      const fresh = await api('GET', `/tenants/${t.id}/cut/preview?sections=${[...picked].join(',')}`)
      if (mine !== seq) return
      if (!summaryTouched) summary.value = fresh.suggestedSummary ?? ''
    }
    const change = () => { paint(); reload().catch(err => toast(err.message, true)) }
    m.addEventListener('change', e => {
      const box = e.target.closest('.cut-check')
      if (!box) return
      if (box.checked) picked.add(box.dataset.part); else picked.delete(box.dataset.part)
      change()
      m.querySelector(`#cut-${box.dataset.part}`)?.focus()
    })
    m.querySelector('#cut-all')?.addEventListener('click', () => { ready.forEach(k => picked.add(k)); change() })
    m.querySelector('#cut-none')?.addEventListener('click', () => { picked.clear(); change() })
    if (!locked && picked.size !== ready.length) reload().catch(() => {})
    go.onclick = () => busy(go, async () => {
      try {
        const r = await api('POST', `/tenants/${t.id}/cut`, { sections: locked ? 'all' : [...picked], summary: summary.value, testing: m.querySelector('#cut-testing').value })
        track('version_published', { status: r.status === 'pending' ? 'review' : 'live', parts: Array.isArray(r.sections) ? r.sections.length : 0, first: Boolean(p.firstRelease) })
        close()
        const held = (r.held ?? []).length ? ` ${partsLabel(r.held)} ${r.held.length === 1 ? 'continua guardado' : 'continuam guardados'} para a próxima versão.` : ''
        toast(`${r.status === 'pending' ? `v${r.version} (${partsLabel(r.sections)}) enviada para aprovação.` : `v${r.version} (${partsLabel(r.sections)}) no ar para ${target}.`}${held}`)
        refresh()
      } catch (err) { toast(err.message, true) }
    })
  })
}

async function openRelease(t, v) {
  const r = await api('GET', `/tenants/${t.id}/releases/${v}`)
  const policy = t.release
  const mayReview = r.status === 'pending' && can('tenant.release.approve')
  const blockedSelf = mayReview && r.selfReview && !policy.allowSelfApproval
  const ev = r.evidence?.playground
  const mayDeliver = can('tenant.publish')
  // A part on a canary is compared with what that canary serves (see GET /releases/:v), not with stable.
  const canary = sectionsOfVersion(r).length && (r.track === 'alpha' || r.track === 'beta') && t.release.rollout?.[r.track]
  const baseLabel = canary ? `ao que a fatia ${STAGE[r.track]} serve hoje (v${t.release.rollout[r.track].version})` : `à estável v${r.against}`
  modal(`<div class="row"><h2>v${r.version}${sectionsOfVersion(r).length ? ` · ${esc(partsLabel(sectionsOfVersion(r)))}` : ''}${r.note ? ` · ${esc(r.note)}` : ''}</h2>${statusPill(r.status)}<span class="spacer"></span><button class="sm" data-act="release-try" data-v="${r.version}">Testar esta versão</button></div>
    <div class="sub">Enviada por <b>${esc(r.published_by ?? '—')}</b> ${ago(r.created_at)} · pediu entrega para ${esc(audienceText(r.track, r.percent))}${r.reviewed_by ? ` · ${r.status === 'withdrawn' ? 'retirada' : 'revisada'} por <b>${esc(r.reviewed_by)}</b> ${ago(r.reviewed_at)}` : ''}</div>
    ${r.status === 'pending' ? `<div class="what-happens"><span class="release-kicker">Aguardando aprovação</span><span>${mayReview && !blockedSelf ? 'Leia o que mudou e as diferenças, teste se quiser, e decida. Aprovar já pode entregar aos clientes; recusar devolve a parte para edição com o seu comentário.' : 'Esperando um aprovador. Os clientes continuam na versão atual.'}</span></div>` : ''}
    ${r.review_note && r.status !== 'pending' ? `<div class="notice ${r.status === 'rejected' ? 'bad' : 'ok'}">${esc(r.review_note)}</div>` : ''}
    ${r.baseMoved && r.status === 'pending' ? `<div class="notice warn">A estável mudou desde o envio (era v${esc(r.base_version)}, agora é v${r.against}). As diferenças abaixo já são contra a estável atual.</div>` : ''}
    <div class="cols-2"><div class="field">O que mudou<div class="release-text">${esc(r.summary || '—')}</div></div>
      <div class="field">O que foi testado<div class="release-text">${esc(r.testing || '—')}</div>${ev?.runs ? `<span class="help">Registrado automaticamente: ${ev.runs} mensagem(ns) no playground com este rascunho, ${ev.errors} com erro.</span>` : ''}</div></div>
    <div class="field">Diferenças em relação ${baseLabel} (${r.changes.length})${diffHtml(r.changes, specPathLabel)}</div>
    ${blockedSelf ? '<div class="notice warn">Você enviou esta versão: outro aprovador precisa revisar.</div>' : ''}
    ${mayReview && !blockedSelf ? `<div class="card stack" style="background:var(--panel-2)"><h2>Revisão</h2>
      ${deliveryFields('rv', { track: mayDeliver ? r.track : '', percent: r.percent ?? 10, allowNone: true, stableOnly: !t.publishedVersion && mayDeliver })}
      ${mayDeliver ? '' : '<span class="help">Você pode aprovar, mas entregar aos clientes exige permissão de publicar.</span>'}
      <label class="field">Comentário<span class="help">Obrigatório para recusar (5 caracteres ou mais): o autor lê isto.</span><textarea id="rv-note" maxlength="2000"></textarea></label>
      <div class="row"><span class="spacer"></span><button class="danger" id="rv-reject">Recusar</button><button class="primary" id="rv-approve">Aprovar</button></div></div>` : ''}
    <div class="row">${r.status === 'pending' && (r.selfReview || can('tenant.release.approve')) && can('tenant.publish') ? `<button class="ghost danger" id="rv-withdraw">Retirar versão</button>` : ''}<span class="spacer"></span><button data-close>Fechar</button></div>`, (m, close) => {
    m.classList.add('wide')
    const done = msg => { close(); toast(msg); refresh() }
    const go = (btn, body, msg) => busy(btn, async () => { try { await api('POST', `/tenants/${t.id}/releases/${r.version}/review`, body); track('release_reviewed', { decision: body.decision, lane: body.rollout?.track || 'none' }); done(msg) } catch (err) { toast(err.message, true) } })
    const approve = m.querySelector('#rv-approve')
    if (approve) {
      const pick = wireDelivery(m, 'rv')
      const noteEl = m.querySelector('#rv-note')
      approve.onclick = () => {
        const d = pick()
        if (d.track && d.track !== 'stable' && !(Number.isInteger(d.percent) && d.percent >= 1 && d.percent <= 100)) { toast('Porcentagem inteira entre 1 e 100.', true); return }
        if (d.track === 'stable' && !confirm(`Aprovar e entregar v${r.version} para todos os clientes fora das fatias?`)) return
        go(approve, { decision: 'approve', note: noteEl.value, rollout: d.track ? d : null }, d.track ? `v${r.version} aprovada e no ar: ${delivery(d.track, d.percent)}.` : `v${r.version} aprovada. Entregue em Versões quando quiser.`)
      }
      const reject = m.querySelector('#rv-reject')
      reject.onclick = () => {
        if (noteEl.value.trim().length < 5) { noteEl.focus(); noteEl.setAttribute('aria-invalid', 'true'); toast('Diga ao autor por que a versão foi recusada.', true); return }
        go(reject, { decision: 'reject', note: noteEl.value }, `v${r.version} recusada.`)
      }
      noteEl.oninput = () => noteEl.removeAttribute('aria-invalid')
    }
    const w = m.querySelector('#rv-withdraw')
    if (w) w.onclick = () => { if (confirm(`Retirar a v${r.version} da revisão? A parte volta a ficar aberta para edição.`)) busy(w, async () => { try { await api('POST', `/tenants/${t.id}/releases/${r.version}/withdraw`); track('release_reviewed', { decision: 'withdraw', lane: 'none' }); done(`v${r.version} retirada.`) } catch (err) { toast(err.message, true) } }) }
  })
}

function openCanary(t, v) {
  modal(`<h2>Entregar v${v}</h2><p class="sub">Cada cliente cai sempre na mesma fatia; aumentar a porcentagem só acrescenta clientes. Aumentar o público de uma versão que nunca foi estável exige um aprovador quando o cliente exige revisão.</p>
    ${deliveryFields('cn', { track: 'alpha', percent: 5 })}
    <div class="row"><span class="spacer"></span><button data-close>Cancelar</button><button class="primary" id="cn-go">Aplicar</button></div>`, (m, close) => {
    const pick = wireDelivery(m, 'cn')
    const btn = m.querySelector('#cn-go')
    btn.onclick = () => {
      const d = pick()
      if (d.track !== 'stable' && !(Number.isInteger(d.percent) && d.percent >= 1 && d.percent <= 100)) { toast('Porcentagem inteira entre 1 e 100.', true); return }
      if (d.track === 'stable' && !confirm(`Tornar v${v} a estável? Todos os clientes fora das fatias passam a usá-la.`)) return
      busy(btn, async () => {
        try {
          await api('PUT', `/tenants/${t.id}/rollout`, d.track === 'stable' ? { stable: v } : { [d.track]: { version: v, percent: d.percent } })
          track('rollout_changed', { action: 'deliver', lane: d.track })
          close(); toast(`v${v}: ${delivery(d.track, d.percent)}.`); refresh()
        } catch (err) { toast(err.message, true) }
      })
    }
  })
}

function logout({ remote = false } = {}) {
  // Ending the session on the server too, so a copied token stops working.
  if (remote && state.token) fetch('/press/api/auth/logout', { method: 'POST', headers: authHeader() }).catch(() => {})
  localStorage.removeItem('press.token'); state.token = null; state.noAuth = false; state.me = null; render()
}

// ── routing ────────────────────────────────────────────────────────────────
// #/            overview          #/t/<slug>/<tab>   a client          #/g/<page>  global
const route = () => {
  const [, kind, a, b, ...rest] = location.hash.split('/')
  return { kind: kind || 'home', a, b, c: rest.join('/') }
}
// Leaving an edit with unsaved changes asks first; saying no puts the URL back.
window.addEventListener('hashchange', e => {
  if (state.edit?.dirty() && !confirm('Você tem alterações não salvas. Sair e descartar?')) { history.replaceState(null, '', e.oldURL); return }
  state.edit = null
  render()
})
window.addEventListener('beforeunload', e => { if (state.edit?.dirty()) e.preventDefault() })

// ── shell ──────────────────────────────────────────────────────────────────
function shell(content) {
  const r = route()
  const tenantLinks = state.tenants.map(t => `<a href="#/t/${esc(t.slug)}/resumo" class="${r.kind === 't' && r.a === t.slug ? 'on' : ''}">
    <span class="swatch" style="background:${esc(t.theme?.accent ?? '#888')}"></span>${nt(t.name)}${t.status !== 'active' ? ' <span class="pill warn">pausado</span>' : ''}</a>`).join('')
  // The network (rede) has its own area: settings that span every client never
  // share a menu with the client list. Groups answer "what kind of thing is this".
  const NET = [
    ['Configuração global', [['plugins', 'Plugins', 'tenant.read'], ['regras', 'Regras', 'tenant.read'], ['politica', 'Limites', 'tenant.read'], ['modelos', 'Modelos e provedores', 'tenant.read'], ['licenca', 'Licença e edição', 'tenant.read']]],
    ['Acessos', [['usuarios', 'Usuários', 'users.global.manage'], ['papeis', 'Papéis', 'users.global.manage'], ['auditoria', 'Auditoria', 'audit.read']]],
    ['Monitoramento', [['uso', 'Uso e custo', 'runs.read'], ['observabilidade', 'Observabilidade', 'runs.read']]],
  ].map(([label, items]) => [label, items.filter(([, , p]) => state.me?.user?.globalRole && (p === 'tenant.read' || canGlobal(p) || state.me.user.globalRole === 'platform_admin'))])
    .filter(([, items]) => items.length)
  const inNetwork = r.kind === 'g'
  const nav = inNetwork
    ? `<div class="group"><a href="#/">← Clientes</a></div>
      <div class="scope-title">Configuração da rede<span>vale para todos os clientes</span></div>
      ${NET.map(([label, items]) => `<div class="group"><div class="label">${label}</div>${items.map(([k, l]) => `<a href="#/g/${k}" class="${r.a === k ? 'on' : ''}">${l}</a>`).join('')}</div>`).join('')}`
    : `<div class="group"><a href="#/" class="${r.kind === 'home' ? 'on' : ''}">Visão geral</a></div>
      <div class="group"><div class="label">Clientes</div>${tenantLinks || '<span class="sub" style="padding:0 10px">nenhum cliente</span>'}</div>
      ${NET.length ? `<div class="group net-link"><a href="#/g/plugins">⚙ Configuração da rede</a></div>` : ''}`
  return `<div class="app">
    <nav class="side">
      <div class="brand"><span class="dot"></span>${esc(productName())}</div>
      ${nav}
      <div class="foot"><div style="color:#d6dae3;font-weight:600">${esc(state.me?.user?.name)}</div><div>${esc(state.me?.globalRoleLabel ?? 'acesso por cliente')}</div>
        <div style="margin-top:6px"><span class="pill dot ${state.meta?.llmMode === 'offline' ? 'warn' : 'ok'}" style="background:transparent;padding:0">${state.meta?.llmMode === 'offline' ? 'offline (sem chave)' : esc(onProviders().map(p => p.label).join(', ') || '—')}</span></div>
        ${state.noAuth ? '<span class="pill warn" title="PRESS_AUTH_DISABLED=1">sem token (dev local)</span>' : '<div class="row" style="gap:6px"><button data-act="my-password">Minha senha</button><button data-act="logout">Sair</button></div>'}
        ${state.update ? `<div style="margin-top:6px" class="sub">${updateLine(state.update)}</div>` : ''}
        <div style="margin-top:6px">${localeSelect()}</div></div>
    </nav>
    <main class="main" id="main">${content}</main>
  </div>`
}

// ── views: overview ────────────────────────────────────────────────────────
function budgetBar(spent, budget) {
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : 0
  return `<div class="bar ${pct > 90 ? 'bad' : pct > 70 ? 'warn' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>`
}

async function viewHome() {
  const tenants = state.tenants
  const ed = await api('GET', '/global/license').catch(() => null)
  const full = ed?.limits?.projects != null && ed.usage.projects >= ed.limits.projects
  const total = tenants.reduce((a, t) => ({ runs: a.runs + t.usage.runs, cost: a.cost + t.usage.cost_usd }), { runs: 0, cost: 0 })
  return `<div class="head"><div><h1>Visão geral</h1><div class="sub">${tenants.length} clientes neste mês</div></div>
    <div class="row">${canGlobal('tenant.create') ? '<button data-act="import">Importar blueprint</button><button class="primary" data-act="new-tenant">Novo cliente</button>' : ''}</div></div>
    ${full && canGlobal('tenant.create') ? `<div class="notice warn">${esc(`Limite de projetos da edição ${ed.label} atingido (${ed.usage.projects} de ${ed.limits.projects}).`)} ${canGlobal('policy.global.edit') ? '<a href="#/g/licenca">Licença e edição</a>' : ''}</div>` : ''}
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr));margin-bottom:20px">
      <div class="card stat"><span class="v">${num(total.runs)}</span><span class="k">mensagens respondidas no mês</span></div>
      <div class="card stat"><span class="v">${money(total.cost)}</span><span class="k">custo de modelo no mês</span></div>
      <div class="card stat"><span class="v">${total.runs ? money(total.cost / total.runs) : '—'}</span><span class="k">custo médio por mensagem</span></div>
    </div>
    <div class="grid">${tenants.map(t => `<div class="card click" data-go="#/t/${esc(t.slug)}/resumo">
      <div class="row"><span style="width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:#fff;font-weight:700;font-size:12px;background:${esc(t.theme?.accent ?? '#888')}">${esc((t.name ?? '?').trim().slice(0, 1).toUpperCase())}</span><h3>${nt(t.name)}</h3><span class="spacer"></span>
        ${t.status === 'active' ? '<span class="pill ok">ativo</span>' : '<span class="pill warn">pausado</span>'}</div>
      <div class="sub row" style="margin:8px 0 14px;gap:6px">${t.agents} agentes · v${t.publishedVersion}${t.role ? ` · você é ${esc(state.meta.tenantRoles[t.role]?.label ?? t.role)}` : ''}
        ${['beta', 'alpha'].filter(k => t.rollout?.[k]).map(k => `<span class="pill stage-${k}">${STAGE[k]} v${t.rollout[k].version} · ${t.rollout[k].percent}%</span>`).join('')}
        ${t.pendingReviews ? `<span class="pill warn">${t.pendingReviews} aguardando aprovação</span>` : ''}</div>
      <div class="row" style="justify-content:space-between;font-size:13px"><span>${num(t.usage.runs)} msgs · ${ms(t.usage.avg_latency_ms)}</span><span>${money(t.usage.cost_usd)} / ${money(t.budget)}</span></div>
      ${budgetBar(t.usage.cost_usd, t.budget)}
    </div>`).join('') || '<div class="empty">Nenhum cliente visível para você.</div>'}</div>`
}

// ── views: one client ──────────────────────────────────────────────────────
// Client tabs in groups: build what customers talk to, run it, measure it, set it up.
const TAB_GROUPS = [
  ['', [['resumo', 'Resumo', 'tenant.read'], ['testar', 'Testar', 'playground.use']]],
  // Versioned: edits wait in the rascunho until published.
  ['Construir', [['agentes', 'Agentes', 'tenant.read'], ['regras', 'Regras', 'tenant.read'], ['tema', 'Aparência e canais', 'tenant.read']]],
  // Not versioned: changes apply as soon as they are saved (see docs/studio.md).
  ['Dados', [['conhecimento', 'Conhecimento', 'tenant.read'], ['plugins', 'Plugins', 'tenant.read']]],
  ['Operar', [['conversas', 'Conversas', 'inbox.read'], ['leads', 'Leads', 'leads.read'], ['quadro', 'Quadro', 'kanban.read']]],
  ['Medir', [['execucoes', 'Execuções', 'runs.read'], ['observabilidade', 'Observabilidade', 'runs.read']]],
  ['Configurar', [['pessoas', 'Pessoas', 'tenant.read'], ['politica', 'Limites', 'tenant.read'], ['versoes', 'Versões', 'tenant.read'], ['auditoria', 'Auditoria', 'audit.read']]],
]
const TABS = TAB_GROUPS.flatMap(([, items]) => items)

async function loadTenant(slug) {
  const t = await api('GET', `/tenants/${encodeURIComponent(slug)}`)
  state.tenant = t
  return t
}

function tenantHeader(t, tab) {
  return `<div class="head"><div class="title"><span style="display:grid;place-items:center;color:#fff;font-weight:700;font-size:15px;background:${esc(t.draft.theme?.accent ?? '#888')}">${esc((t.name ?? '?').trim().slice(0, 1).toUpperCase())}</span>
      <div><h1>${nt(t.name)}</h1><div class="sub row" style="gap:6px">${esc(t.slug)}
        ${t.publishedVersion ? `<a href="#/t/${esc(t.slug)}/versoes" class="pill dot ok" title="Versão que todos os clientes fora das fatias recebem">v${t.publishedVersion} no ar</a>` : '<span class="pill">nada no ar</span>'}
        ${['beta', 'alpha'].filter(k => t.release.rollout[k]).map(k => `<a href="#/t/${esc(t.slug)}/versoes" class="pill stage-${k}" title="Teste com parte dos clientes">${STAGE[k]} v${t.release.rollout[k].version} · ${t.release.rollout[k].percent}%</a>`).join('')}
        ${t.release.pending ? `<a href="#/t/${esc(t.slug)}/versoes" class="pill dot warn">${t.release.pending === 1 ? '1 aguardando aprovação' : `${t.release.pending} aguardando aprovação`}</a>` : ''}
        ${(() => { const n = Object.keys(SECTION_LABEL).filter(k => sectionState(t, k).tone === 'draft').length; return n ? `<a href="#/t/${esc(t.slug)}/resumo" class="pill dot accent">${n === 1 ? '1 parte não publicada' : `${n} partes não publicadas`}</a>` : '' })()}</div></div></div>
    <div class="row">
      <a class="btn" href="/c/${esc(t.slug)}" target="_blank">Abrir chat ↗</a>
      ${can('tenant.read') ? '<button data-act="export">Exportar YAML</button>' : ''}
      ${can('tenant.edit') ? `<button data-act="toggle-status">${t.status === 'active' ? 'Pausar' : 'Reativar'}</button>` : ''}
    </div></div>
    <nav class="tabs grouped">${TAB_GROUPS.map(([label, items]) => [label, items.filter(([, , p]) => can(p))]).filter(([, items]) => items.length).map(([label, items]) => `<div class="tab-group">${label ? `<span class="tab-label" ${label === 'Dados' ? 'title="Conhecimento e plugins não têm versão: salvar já muda o que os clientes recebem"' : ''}>${label}</span>` : ''}<div class="tab-row">${items.map(([k, l]) => `<a href="#/t/${esc(t.slug)}/${k}" class="${tab === k ? 'on' : ''}">${l}${tabDot(t, k)}</a>`).join('')}</div></div>`).join('')}</nav>`
}

/** A view named in the address bar: only the table's own keys, never `constructor` or `__proto__`. */
const ownView = (table, key, fallback) => (Object.hasOwn(table, key) ? table[key] : fallback)

const obsDeps = scope => ({ api, esc, when, money, num, ms, scope })

async function viewTenant(slug, tab = 'resumo', sub = '') {
  const t = await loadTenant(slug)
  if (tab === 'observabilidade' && can('runs.read')) {
    const out = await observabilityView({ ...obsDeps({ base: `/tenants/${t.id}/telemetry`, hash: `#/t/${t.slug}/observabilidade`, tenantName: t.name }), sub })
    return { html: tenantHeader(t, tab) + out.html, mount: out.mount }
  }
  const body = await ownView(TENANT_VIEWS, tab, TENANT_VIEWS.resumo)(t, sub)
  return typeof body === 'string' ? tenantHeader(t, tab) + body : { html: tenantHeader(t, tab) + body.html, mount: body.mount }
}

const TENANT_VIEWS = {
  async resumo(t) {
    const u = t.usage
    const b = t.effectivePolicy.monthlyBudgetUsd
    const runs = can('runs.read') ? (await api('GET', `/tenants/${t.id}/runs`)).slice(0, 8) : []
    return `${publicationHub(t)}<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin-bottom:16px">
      <div class="card stat"><span class="v">${num(u.runs)}</span><span class="k">mensagens no mês</span></div>
      <div class="card stat"><span class="v">${money(u.cost_usd)}</span><span class="k">de ${money(b)} de orçamento</span>${budgetBar(u.cost_usd, b)}</div>
      <div class="card stat"><span class="v">${ms(u.avg_latency_ms)}</span><span class="k">tempo médio de resposta</span></div>
      <div class="card stat"><span class="v">${u.input_tokens + u.cached_tokens ? Math.round((u.cached_tokens / (u.input_tokens + u.cached_tokens)) * 100) : 0}%</span><span class="k">da entrada servida do cache</span></div>
    </div>
    <div class="cols-2">
      <div class="card stack"><div class="row"><h2>Equipe de agentes</h2><span class="spacer"></span><a class="sub" href="#/t/${esc(t.slug)}/agentes">ver todos →</a></div>${(t.draft.agents ?? []).map(a => `<a class="team-row" href="${agentPath(t, a.slug)}">${avatarHtml(a)}<div style="min-width:0"><b>${nt(a.name)}</b> <span class="pill">${esc(tierLabel(a))}</span><div class="sub ellipsis">${esc(a.description ?? '')}</div></div></a>`).join('') || '<div class="sub">Nenhum agente.</div>'}</div>
      <div class="card stack"><h2>Últimas respostas</h2>${runs.length ? `<table class="compact"><tr><th>quando</th><th>agente</th><th class="num">custo</th><th class="num">tempo</th></tr>${runs.map(r => `<tr><td>${when(r.created_at)}</td><td>${esc(r.agent_slug ?? r.route ?? '—')}</td><td class="num">${money(r.cost_usd)}</td><td class="num">${ms(r.latency_ms)}</td></tr>`).join('')}</table>` : '<div class="sub">Ainda sem conversas. Use a aba Testar.</div>'}</div>
    </div>`
  },

  // #/t/<c>/agentes                 the team, read only
  // #/t/<c>/agentes/<slug>          one agent, read only
  // #/t/<c>/agentes/<slug>/editar   opens the agents branch, then the editor
  async agentes(t, sub = '') {
    const [slug, mode] = sub.split('/')
    const editing = slug === '~personalidade' || slug === '~novo' || mode === 'editar'
    if (editing) {
      t = await openSection(t, 'agents')
      if (t.sections.agents.branch?.status === 'review') return sectionLock(t, 'agents')
    }
    if (slug === '~personalidade') return personaEditor(t)
    if (slug === '~novo') return agentEditor(t, null)
    if (slug && mode === 'editar') return agentEditor(t, decodeURIComponent(slug))
    if (slug) return agentDetail(t, decodeURIComponent(slug))
    return agentsOverview(t)
  },

  async conhecimento(t) {
    const st = await api('GET', `/tenants/${t.id}/knowledge/status`)
    const cols = st.collections
    const cur = cols.find(c => c.slug === state.kbCollection) ?? null
    if (!cur) state.kbCollection = null
    const docs = await api('GET', `/tenants/${t.id}/knowledge${cur ? `?collection=${encodeURIComponent(cur.slug)}` : ''}`)
    const edit = can('knowledge.edit')
    const slugOf = Object.fromEntries(cols.map(c => [c.id, c.slug]))
    const conns = st.connectors
    const sourceBoxes = [...cols.map(c => [c.slug, c.name]), ...conns.filter(c => c.enabled).map(c => [`plugin:${c.id}`, c.label ?? c.name])]
    state.kbStatus = st
    const assistant = st.assistant && edit
    const pct = st.stats.chunks ? Math.round((st.stats.embedded / st.stats.chunks) * 100) : 0
    const status = `<div class="kb-status">
      <span class="pill ok dot">Postgres + pgvector</span>
      <span>${!st.embeddings ? 'Busca só por palavras (busca semântica desligada pelo administrador)'
        : st.embeddings.state === 'loading' ? 'Preparando a busca inteligente (download único do modelo, ~1 min)… já pode adicionar documentos.'
        : st.embeddings.state === 'error' ? `Busca inteligente indisponível agora (${esc(st.embeddings.error ?? 'erro')}); buscando por palavras.`
        : st.embeddings.builtIn ? 'Busca inteligente ligada: entende o sentido das perguntas, não só as palavras. Automática, sem configurar nada.'
        : `Busca híbrida (semântica + palavras) com <code>${esc(st.embeddings.model)}</code>`}</span>
      <span class="spacer"></span>
      <span class="metric"><b>${num(cols.length)}</b> coleções</span>
      <span class="metric"><b>${num(cols.reduce((n, c) => n + c.docs, 0))}</b> documentos</span>
      <span class="metric"><b>${num(st.stats.chunks)}</b> trechos${st.embeddings ? ` · ${pct}% vetorizados` : ''}</span>
      ${st.embeddings && edit && st.stats.embedded < st.stats.chunks ? '<button class="sm" data-act="kb-reindex">Vetorizar o que falta</button>' : ''}
    </div>`
    const colItem = (slug, name, docs, extra = '') => `<div class="list-item ${(cur?.slug ?? '') === slug ? 'on' : ''}" data-act="kb-col" data-slug="${esc(slug)}">
        <div style="flex:1;min-width:0"><div class="kb-col-name"><b class="ellipsis">${nt(name)}</b>${slug ? `<code>${esc(slug)}</code>` : ''}</div>${extra}</div><span class="kb-count">${num(docs)}</span></div>`
    return `${status}
    <div class="kb-layout${assistant ? '' : ' no-assistant'}">
      <div class="stack">
        <div class="card flush"><div class="card-head"><h2>Coleções</h2>${edit ? '<button class="sm" data-act="kb-new-col">+ Nova</button>' : ''}</div>
          ${colItem('', 'Todas', cols.reduce((n, c) => n + c.docs, 0))}
          ${cols.map(c => colItem(c.slug, c.name, c.docs, c.description ? `<div class="sub ellipsis">${nt(c.description)}</div>` : '')).join('')}
          ${cols.length ? '' : '<div class="empty">Nenhuma coleção ainda.</div>'}
        </div>
        <div class="card stack"><div class="row"><h2>Fontes externas</h2><span class="spacer"></span><a href="#/t/${esc(t.slug)}/plugins" class="sub">Plugins →</a></div>
          <div>${conns.map(c => `<div class="kb-source ${c.enabled ? 'on' : ''}"><span class="icon">${esc((c.label ?? c.name).slice(0, 2).toUpperCase())}</span><span class="ellipsis" style="flex:1">${esc(c.label ?? c.name)}</span>${c.enabled ? '<span class="pill ok">ligado</span>' : '<span class="pill">desligado</span>'}</div>`).join('') || '<div class="sub">Nenhum conector instalado.</div>'}</div>
          <div class="sub">Credenciais ficam em Plugins, nunca no chat. Cada agente escolhe as fontes em Agentes.</div></div>
      </div>
      <div class="stack">
        <div class="card flush"><div class="card-head"><h2>${cur ? esc(cur.name) : 'Todos os documentos'}</h2>
            ${cur && edit ? `<button class="ghost sm" data-act="kb-edit-col" data-slug="${esc(cur.slug)}">Editar coleção</button><button class="ghost danger sm" data-act="kb-del-col" data-slug="${esc(cur.slug)}">Excluir</button>` : ''}</div>
          ${edit ? `<div class="kb-toolbar"><button class="sm" data-act="new-doc">+ Texto</button><button class="sm" data-act="kb-url">Importar URL</button><button class="sm" data-act="kb-file" title="${esc(st.uploadTypes.join(' '))}">Enviar arquivo</button><input type="file" id="kb-file" hidden accept="${esc(st.uploadTypes.join(','))}" multiple></div>
          <div class="kb-drop" id="kb-drop" data-act="kb-file"><b>Arraste arquivos aqui</b> ou clique para escolher<div class="sub">PDF, Word, planilha CSV, texto, markdown, HTML — até 10 MB cada. Vira conhecimento do agente na hora.</div></div>` : ''}
          <div class="kb-docs">${docs.map(d => `<div class="list-item" data-act="open-doc" data-id="${esc(d.id)}"><div style="min-width:0;flex:1"><b class="ellipsis" style="display:block">${nt(d.title)}</b><div class="sub">${cur ? '' : `<span class="pill" style="margin-right:6px">${esc(slugOf[d.collectionId] ?? '')}</span>`}${num(d.size)} caracteres · ${esc(d.source ?? 'manual')} · ${when(d.updated_at)}</div></div></div>`).join('') || '<div class="empty">Sem documentos nesta coleção.</div>'}</div></div>
        <div class="card stack" id="doc-editor"><div class="kb-placeholder"><span class="glyph">✎</span><div><b style="color:var(--ink)">Escolha um documento para editar</b><div class="sub">ou crie um texto, importe uma página ou envie um arquivo${assistant ? ' — ou peça ao assistente' : ''}.</div></div></div></div>
        <div class="card stack"><div><h2>Testar busca</h2><div class="sub">Exatamente o que o agente recebe quando chama <code>knowledge_search</code>.</div></div>
          <form class="row" data-form="kb-search"><input id="kb-q" placeholder="Pergunte como um cliente: qual o horário de sábado?"><button class="primary">Buscar</button></form>
          ${sourceBoxes.length > 1 ? `<div class="checks">${sourceBoxes.map(([v, l]) => `<label class="check"><input type="checkbox" data-kbsrc="${esc(v)}" checked> ${esc(l)}</label>`).join('')}</div>` : ''}
          <div id="kb-results"></div></div>
      </div>
      ${assistant ? `<div class="card kb-assistant"><div class="card-head"><span class="avatar">✦</span><div style="margin-right:auto"><h2>Assistente de conhecimento</h2><div class="sub">monta o RAG com você</div></div><button class="ghost sm" data-act="as-reset">Recomeçar</button></div>
        <div class="log" id="as-log">${state.asLog ?? `<div class="msg system">Eu organizo coleções, importo páginas e textos, testo perguntas reais e conecto fontes como Vertex AI Search, Azure AI Search, Bedrock, Elasticsearch ou Pinecone.<br><br><b>Nunca cole chaves aqui</b> — credenciais vão em Plugins.</div>`}</div>
        <div class="chips">${['O que já existe na base?', 'Importe o site https://', 'Teste: qual o horário de sábado?', 'Quero conectar o Vertex AI Search'].map(x => `<button class="chip" data-act="as-starter" data-text="${esc(x)}">${esc(x)}</button>`).join('')}</div>
        <form class="row" data-form="assistant"><input id="as-text" placeholder="Ex.: monte uma base com o FAQ do site…" autocomplete="off"><button class="primary">Enviar</button></form></div>` : ''}
    </div>`
  },

  async plugins(t) {
    const active = t.plugins.filter(p => p.enabled && !p.required)
    const available = t.plugins.filter(p => !p.enabled && !p.required)
    const required = t.plugins.filter(p => p.required)
    const section = (title, list, empty) => `<div class="plugin-section"><h3>${title} · ${list.length}</h3>${list.map(p => pluginCard(t, p)).join('') || `<div class="sub">${empty}</div>`}</div>`
    return `<div class="stack"><div class="notice">Ligar, desligar ou configurar um plugin vale <b>na hora</b> e só para <b>${nt(t.name)}</b>, sem versão.${t.release.requireReview ? ' Como este cliente exige aprovação, <b>ligar</b> um plugin com ferramentas precisa de um aprovador; desligar não precisa.' : ''} A rede decide quais plugins existem e quais são obrigatórios.</div>
      ${section('Ativos neste cliente', active, 'Nenhum plugin ligado.')}
      ${section('Disponíveis', available, 'Todos os plugins disponíveis já estão ligados.')}
      ${required.length ? `<details class="plugin-section"><summary><h3 style="display:inline">Exigidos pela rede · ${required.length}</h3></summary><div class="stack" style="margin-top:10px">${required.map(p => pluginCard(t, p)).join('')}</div></details>` : ''}</div>`
  },

  async regras(t, sub = '') {
    if (sub === 'editar') {
      t = await openSection(t, 'rules')
      if (t.sections.rules.branch?.status === 'review') return sectionLock(t, 'rules')
      const own = t.draft.rules ?? []
      return `<div class="stack">${editBar(t, 'rules', { title: 'Regras deste cliente', cancelHref: `#/t/${t.slug}/regras`, save: { form: 'rules-form' } })}
        <form class="card stack" data-form="client-rules" id="rules-form"><h2>Regras deste cliente</h2>
          <div class="sub">Uma por linha. Salvar guarda como rascunho; os clientes só veem depois de publicar.</div>
          <textarea name="rules" class="tall" placeholder="Nunca peça CPF pelo chat.\nValores sempre em reais (R$ 1.234,00).">${esc(own.join('\n'))}</textarea>
          </form></div>`
    }
    const net = t.networkRules ?? []
    const own = t.draft.rules ?? []
    return `<div class="stack">${partCard(t, 'rules', { editHref: can('agents.edit') ? `#/t/${t.slug}/regras/editar` : '' }, `<div class="row"><h2>Regras deste cliente</h2><span class="scope-tag">${nt(t.name)}</span></div>
        ${own.length ? `<ul class="rules-list">${own.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<div class="sub">Nenhuma regra deste cliente.</div>'}`)}
      <div class="card stack"><div class="row"><h2>Regras da rede</h2><span class="scope-tag">🔒 rede</span><span class="spacer"></span><span class="sub">valem para todos os clientes e vêm antes destas; não entram nas versões deste cliente</span></div>
        ${net.length ? `<ul class="rules-list">${net.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<div class="sub">A rede não definiu regras.</div>'}</div>
    </div>`
  },

  async tema(t, sub = '') {
    if (sub === 'aparencia' || sub === 'emails' || sub === 'canais') {
      const section = sub === 'canais' ? 'channels' : 'theme'
      t = await openSection(t, section)
      if (t.sections[section].branch?.status === 'review') return sectionLock(t, section)
      return sub === 'aparencia' ? themeEditor(t) : sub === 'emails' ? emailEditor(t) : channelsEditor(t)
    }
    const th = t.draft.theme ?? {}
    const ch = t.draft.channels ?? {}
    const dot = c => `<i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(c || '#ccc')};margin-right:4px"></i>`
    return `<div class="stack">
      ${partCard(t, 'theme', { editHref: can('theme.edit') ? `#/t/${t.slug}/tema/aparencia` : '' }, `<h2>${esc(th.title || 'Sem título')}</h2>
        <div class="sub">${esc(th.tagline || 'Sem subtítulo')}</div>
        <div class="row">${dot(th.accent)} ${dot(th.accent_2)} ${dot(th.background)} ${dot(th.text)} <span class="pill">${th.mode === 'dark' ? 'escuro' : 'claro'}</span></div>
        <div>${th.welcome ? esc(th.welcome) : '<span class="sub">Sem boas-vindas.</span>'}</div>
        <div class="row"><b>E-mails</b><span class="pill ${th.email?.enabled !== false ? 'ok' : ''}">${th.email?.enabled !== false ? 'com a marca do tema' : 'só texto'}</span><span class="spacer"></span>${can('theme.edit') ? `<a class="btn sm" href="#/t/${esc(t.slug)}/tema/emails">Editar e-mails</a>` : ''}</div>`)}
      ${partCard(t, 'channels', { editHref: can('channels.edit') ? `#/t/${t.slug}/tema/canais` : '' }, `<div class="row"><span class="pill ${ch.web?.enabled !== false ? 'ok' : ''}">site ${ch.web?.enabled !== false ? 'ligado' : 'desligado'}</span><span class="pill ${ch.whatsapp?.enabled ? 'ok' : ''}">WhatsApp ${ch.whatsapp?.enabled ? 'ligado' : 'desligado'}</span></div>
        <label class="field">Código para pôr o chat no site<textarea class="code" readonly>&lt;iframe src="${esc(location.origin)}/c/${esc(t.slug)}" style="width:380px;height:620px;border:0;border-radius:12px"&gt;&lt;/iframe&gt;</textarea></label>`)}
    </div>`
  },

  async testar(t) {
    const { versions, rollout } = await api('GET', `/tenants/${t.id}/releases`)
    const live = liveStages(rollout)
    const picked = state.pgVersion ?? ''
    const agent = state.pgAgent ?? ''
    state.pgVersion = state.pgAgent = undefined
    const compare = !!state.pgCompare
    state.pgVersions = versions
    state.pgLive = live
    // Every version can be tried, past ones included: rejected, withdrawn, rolled back.
    const options = sel => `<option value="" ${sel === '' ? 'selected' : ''}>rascunho atual${t.hasUnpublished ? ' (não publicado)' : ''}</option>${versions.map(v => `<option value="${v.version}" ${String(v.version) === String(sel) ? 'selected' : ''}>v${v.version} · ${live[v.version] ? `no ar (${STAGE[live[v.version]]})` : esc(RELEASE_STATUS[v.status]?.[0] ?? v.status)}${v.note ? ` · ${esc(v.note.slice(0, 40))}` : ''}</option>`).join('')}`
    const pane = (id, sel) => `<div class="card chat pg-pane" data-pane="${id}">
      <div class="row"><select class="pg-version" style="width:auto;flex:1" aria-label="versão">${options(sel)}</select><button class="sm ghost" data-act="pg-reset" data-pane="${id}">Recomeçar</button></div>
      <div class="log pg-log">${pgIntro(sel)}</div></div>`
    const second = t.publishedVersion && String(picked) !== String(t.publishedVersion) ? t.publishedVersion : ''
    return `<div class="stack">
      <div class="card row pg-toolbar"><h2>Testar</h2><span class="sub">${compare ? 'A mesma mensagem vai para as duas versões ao mesmo tempo.' : 'Converse com o rascunho ou com qualquer versão, inclusive as passadas.'}</span><span class="spacer"></span>
        <select id="pg-channel" style="width:auto"><option value="web">como site</option><option value="whatsapp">como WhatsApp</option></select>
        <select id="pg-agent" style="width:auto"><option value="">roteamento automático</option>${(t.draft.agents ?? []).map(a => `<option value="${esc(a.slug)}" ${a.slug === agent ? 'selected' : ''}>só ${esc(a.name)}</option>`).join('')}</select>
        <button class="${compare ? 'primary' : ''}" data-act="pg-compare">${compare ? '✓ Comparando lado a lado' : 'Comparar versões'}</button></div>
      <div class="pg-layout">
        <div class="stack"><div class="pg-panes ${compare ? 'two' : ''}">${pane('a', picked)}${compare ? pane('b', second) : ''}</div>
          <form class="row" data-form="pg"><input id="pg-text" placeholder="Escreva como se fosse o cliente…" autocomplete="off"><button class="primary">Enviar${compare ? ' para as duas' : ''}</button></form></div>
        <div class="card stack"><h2>Sugestões</h2><div class="checks">${(t.draft.theme?.starters ?? []).map(s => `<button class="chip" data-act="pg-starter" data-text="${esc(s)}">${esc(s)}</button>`).join('') || '<span class="sub">Cadastre sugestões em Aparência e canais.</span>'}</div>
          <div class="sub">Cada resposta mostra o agente que respondeu, as ferramentas usadas, as chamadas de modelo e o custo. Mensagens com o rascunho viram evidência de teste da próxima versão.</div></div>
      </div></div>`
  },

  async conversas(t) {
    const list = await api('GET', `/tenants/${t.id}/conversations`)
    const shown = [...new Set(list.map(c => c.channel))].sort()
    if (!shown.includes(state.convChannel)) state.convChannel = ''
    const filtered = list.filter(c => !state.convChannel || c.channel === state.convChannel)
    return `${shown.length > 1 ? `<div class="chips" role="group" aria-label="Filtrar por canal" style="margin-bottom:12px">${[['', 'Todas'], ...shown.map(c => [c, channelName(c)])].map(([id, label]) => `<button class="sm${state.convChannel === id ? ' primary' : ''}" data-act="conv-filter" data-channel="${esc(id)}" aria-pressed="${state.convChannel === id}">${esc(label)} · ${list.filter(c => !id || c.channel === id).length}</button>`).join('')}</div>` : ''}<div class="cols-2" style="grid-template-columns:340px 1fr">
      <div class="card" style="padding:0;max-height:640px;overflow:auto">${filtered.map(c => `<div class="list-item" data-act="open-conv" data-id="${esc(c.id)}">
        <div style="min-width:0;flex:1"><div class="row"><b>${nt(c.contact_name ?? c.external_id.slice(0, 18))}</b><span class="spacer"></span>${c.status === 'human' ? '<span class="pill warn">humano</span>' : ''}<span class="pill${c.channel === 'email' ? ' accent' : ''}">${esc(channelName(c.channel))}</span></div>
        <div class="sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.last_text ?? '')}</div></div></div>`).join('') || '<div class="empty">Sem conversas ainda.</div>'}</div>
      <div class="card" id="conv-view"><div class="sub">Escolha uma conversa.</div></div></div>`
  },

  async execucoes(t) {
    const runs = await api('GET', `/tenants/${t.id}/runs`)
    return `<div class="card" style="padding:0;overflow:auto"><table><tr><th>quando</th><th>canal</th><th>versão</th><th>agente</th><th>rota</th><th>ferramentas</th><th class="num">chamadas</th><th class="num">tokens (cache)</th><th class="num">custo</th><th class="num">1º token</th><th class="num">total</th><th>status</th><th></th></tr>
      ${runs.map(r => `<tr><td>${when(r.created_at)}</td><td>${esc(r.channel)}</td><td class="mono" title="${r.spec_version?.startsWith('draft:') ? 'rascunho (playground)' : ''}">${esc(r.spec_version?.startsWith('draft:') ? 'rascunho' : r.spec_version ?? '—')}</td><td>${esc(r.agent_slug ?? '—')}</td><td><span class="pill">${esc(r.route ?? '—')}</span></td>
        <td class="mono">${esc((r.tools ?? []).join(', ') || '—')}</td><td class="num">${r.llm_calls}</td>
        <td class="num">${num(r.input_tokens + r.cached_tokens + r.output_tokens)} <span class="sub">(${num(r.cached_tokens)})</span></td>
        <td class="num">${money(r.cost_usd)}</td><td class="num">${ms(r.first_token_ms)}</td><td class="num">${ms(r.latency_ms)}</td>
        <td>${r.status === 'completed' ? '<span class="pill ok">ok</span>' : `<span class="pill ${r.status === 'error' ? 'bad' : 'warn'}" title="${esc(r.error ?? '')}">${esc(r.status)}</span>`}</td>
        <td><a href="#/t/${esc(t.slug)}/observabilidade/trace:${esc(r.id)}" title="ver cada passo: modelo, ferramentas, tempos">trace</a></td></tr>`).join('') || '<tr><td colspan="13" class="empty">Sem execuções.</td></tr>'}</table></div>`
  },

  async quadro(t) {
    const cards = await api('GET', `/tenants/${t.id}/cards`)
    const meetings = (t.plugins ?? []).find(p => p.id === 'meetings')
    const calendar = (t.plugins ?? []).find(p => p.id === 'google_calendar' && p.enabled)
    const connected = !!calendar?.connection?.connected
    const ms = meetings?.settings ?? {}
    const resendGap = meetings?.enabled && ms.resend_api_key && !(ms.resend_from && ms.resend_reply_domain && ms.resend_webhook_secret)
    const lanes = [['backlog', 'A fazer'], ['doing', 'Em andamento'], ['waiting', 'Aguardando'], ['done', 'Feito'], ['failed', 'Falhou']]
    const write = can('kanban.write')
    const due = v => {
      if (!v) return ''
      const d = new Date(String(v).replace(' ', 'T') + (String(v).includes('Z') || String(v).includes('+') ? '' : 'Z'))
      return d.getTime() > Date.now() + 5000 ? when(v) : ago(v)
    }
    const cardHtml = c => `<article class="board-card${c.lane === 'doing' ? ' live' : ''}" draggable="${write ? 'true' : 'false'}" data-card="${esc(c.id)}" data-act="card-open" data-id="${esc(c.id)}" tabindex="0" title="Ver o que o agente fez">
      ${c.lane === 'doing' ? '<div class="live-tag"><span class="dot" aria-hidden="true"></span>trabalhando agora</div>' : ''}
      <h3>${nt(c.title)}</h3>
      ${c.thread?.score !== undefined ? `<div class="row" style="gap:6px;flex-wrap:wrap">${scorePill(c.thread)}${c.thread.profile?.company ? `<span class="sub">${nt(c.thread.profile.company)}${c.thread.profile.niche ? ` · ${esc(c.thread.profile.niche)}` : ''}</span>` : ''}</div>` : ''}
      <div class="sub">${esc(c.assignee_slug ?? 'sem agente')} · ${c.thread?.standing ? 'sempre ativo, mova para Feito para pausar' : `${esc(c.emails_sent ?? 0)}/${esc(c.max_attempts ?? 0)} e-mails sem resposta`}</div>
      ${c.report ? `<p>${nt(known(c.report))}</p>` : ''}
      <div class="sub">${c.next_run_at && (c.lane === 'backlog' || c.lane === 'waiting') ? `próxima tentativa ${due(c.next_run_at)}` : esc(c.source === 'lead' ? 'veio de um lead' : '')}${c.thread?.hold ? ` · aguardando ${{ resend: 'Resend', gmail: 'Gmail', approval: 'sua liberação' }[c.thread.hold] ?? 'Google'}` : ''}</div>
      <div class="sub">atualizado ${ago(c.updated_at)}</div>
    </article>`
    return {
      html: `<div class="row" style="margin-bottom:12px"><div class="sub">Atribua um agente e solte o card em A fazer. Ele começa sozinho, relata aqui e move a coluna.</div><span class="spacer"></span>
        ${meetings?.enabled && calendar ? connectionHtml(calendar, can('plugins.configure')) : ''}
        ${write ? '<button class="primary" data-act="card-new">Novo card</button>' : ''}</div>
        ${meetings?.enabled && !connected ? '<div class="notice warn" style="margin-bottom:12px">Agenda não conectada. Com o Resend completo e um e-mail em “encaminhar para”, o agente marca por convite de e-mail, sem consultar a sua agenda. Sem isso, o card fica em A fazer.</div>' : ''}
        ${resendGap ? `<div class="notice warn" style="margin-bottom:12px">Resend incompleto: preencha remetente, domínio das respostas e segredo do webhook no plugin Reuniões. Webhook: <code>${esc(location.origin)}/press/channels/resend/${esc(t.slug)}</code></div>` : ''}
        <div class="board">${lanes.map(([id, label]) => `<section class="board-col" data-lane="${id}"><h2>${label}</h2>${cards.filter(c => c.lane === id).sort((a, b) => (b.thread?.score ?? -1) - (a.thread?.score ?? -1)).map(cardHtml).join('') || '<div class="empty">Nenhum card.</div>'}</section>`).join('')}</div>`,
      mount(root) {
        const board = root.querySelector('.board')
        if (!board) return
        // The board follows the agents on its own: nothing they do stays hidden until a reload.
        const sig = list => list.map(c => `${c.id}:${c.lane}:${c.updated_at}`).join('|')
        let last = sig(cards)
        let dragging = false
        const timer = setInterval(async () => {
          if (!document.body.contains(board)) return clearInterval(timer)
          if (dragging || document.querySelector('.modal-back') || document.hidden) return
          try {
            const next = await api('GET', `/tenants/${t.id}/cards`)
            if (sig(next) !== last) { last = sig(next); refresh() }
          } catch { /* offline for a moment: try again on the next tick */ }
        }, 8000)
        board.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-card]')) e.target.click() })
        if (!write) return
        board.addEventListener('dragend', () => { dragging = false })
        let dragId = ''
        board.addEventListener('dragstart', e => {
          const card = e.target.closest('[data-card]')
          if (!card) return
          dragId = card.dataset.card
          dragging = true
          e.dataTransfer?.setData('text/plain', dragId)
        })
        board.addEventListener('dragover', e => { if (e.target.closest('[data-lane]')) e.preventDefault() })
        board.addEventListener('drop', async e => {
          const col = e.target.closest('[data-lane]')
          dragging = false
          if (!col || !dragId || col.dataset.lane === 'doing') return
          e.preventDefault()
          try { await api('PUT', `/tenants/${t.id}/cards/${dragId}`, { lane: col.dataset.lane }); refresh() } catch (err) { toast(err.message, true) }
        })
      },
    }
  },

  async leads(t) {
    const [leads, removed] = await Promise.all([api('GET', `/tenants/${t.id}/leads`), api('GET', `/tenants/${t.id}/leads/removed`)])
    const write = can('leads.write')
    const contact = canContactLeads(t)
    const lanes = { backlog: 'na fila', doing: 'trabalhando agora', waiting: 'em contato', done: 'feito', failed: 'encerrado' }
    const who = l => `<b>${nt(l.name || l.email || l.phone)}</b>${l.company ? `<div class="sub">${nt(l.company)}</div>` : ''}`
    const reach = l => [l.email, l.phone].filter(Boolean).map(v => `<div>${nt(v)}</div>`).join('')
    const row = l => `<tr data-find="${esc([l.name, l.company, l.email, l.phone, l.interest].join(' ').toLowerCase())}">
      ${contact ? `<td>${l.email && !l.card_id ? `<input type="checkbox" data-lead="${esc(l.id)}" aria-label="Selecionar ${esc(l.name || l.email)}">` : ''}</td>` : ''}
      <td>${who(l)}</td><td>${reach(l)}</td><td>${nt(l.interest)}</td><td>${{ import: 'lista CSV', manual: 'adicionado à mão', prospect: 'prospecção' }[l.source] ?? 'conversa'}<div class="sub">${when(l.created_at)}</div></td>
      <td>${l.card_lane ? `<span class="pill">${esc(lanes[l.card_lane] ?? l.card_lane)}</span>` : '<span class="sub">sem contato do agente</span>'}</td>
      <td>${write ? `<button class="ghost danger" data-act="lead-remove" data-id="${esc(l.id)}" data-name="${esc(l.name || l.email || l.phone)}">remover</button>` : ''}</td></tr>`
    return {
      html: `<div class="row" style="margin-bottom:12px"><input type="search" id="lead-find" placeholder="Buscar por nome, empresa ou e-mail" aria-label="Buscar leads" style="max-width:320px">
          <span class="sub">${num(leads.length)} ${leads.length === 1 ? 'lead' : 'leads'}${leads.length >= 2000 ? ' (os 2.000 mais recentes)' : ''}</span><span class="spacer"></span>
          ${contact ? '<button data-act="leads-contact" id="leads-contact" style="display:none"></button>' : ''}
          ${write ? '<button data-act="lead-import">Importar CSV</button><button class="primary" data-act="lead-new">Adicionar contato</button>' : ''}</div>
        <div class="card" style="padding:0;overflow:auto"><table><tr>${contact ? '<th><input type="checkbox" id="lead-all" aria-label="Selecionar todos os leads visíveis sem contato do agente"></th>' : ''}<th>nome</th><th>contato</th><th>interesse</th><th>origem</th><th>agente</th><th></th></tr>
          ${leads.map(row).join('') || `<tr><td colspan="7" class="empty">Sem leads.${write ? ' Importe um CSV ou adicione um contato.' : ''}</td></tr>`}</table></div>
        ${removed.length ? `<details style="margin-top:16px"><summary>Removidos (${num(removed.length)})</summary><p class="sub">O agente não escreve para estes contatos, mesmo que voltem em outra lista ou conversa.</p>
          <div class="card" style="padding:0;overflow:auto"><table><tr><th>nome</th><th>contato</th><th>motivo</th><th>removido</th><th></th></tr>
          ${removed.map(l => `<tr><td>${who(l)}</td><td>${reach(l)}</td><td>${esc(l.removed_reason ?? '')}</td><td>${when(l.removed_at)}<div class="sub">${esc(l.removed_by ?? '')}</div></td>
            <td>${write ? `<button class="ghost" data-act="lead-restore" data-id="${esc(l.id)}">restaurar</button>` : ''}</td></tr>`).join('')}</table></div></details>` : ''}`,
      mount(root) {
        const boxes = () => [...root.querySelectorAll('[data-lead]')]
        const sync = () => {
          const n = boxes().filter(b => b.checked).length
          const btn = root.querySelector('#leads-contact')
          if (btn) { btn.style.display = n ? '' : 'none'; btn.textContent = `Acionar agente (${n})` }
        }
        root.querySelector('#lead-find').addEventListener('input', e => {
          const q = e.target.value.trim().toLowerCase()
          for (const tr of root.querySelectorAll('[data-find]')) {
            tr.hidden = !tr.dataset.find.includes(q)
            // What is not on screen is never in a bulk action.
            if (tr.hidden) { const b = tr.querySelector('[data-lead]'); if (b) b.checked = false }
          }
          sync()
        })
        root.addEventListener('change', e => {
          if (e.target.id === 'lead-all') for (const b of boxes()) b.checked = e.target.checked && !b.closest('tr').hidden
          sync()
        })
      },
    }
  },

  async pessoas(t) {
    const members = await api('GET', `/tenants/${t.id}/members`)
    const catalog = await rolesCatalog()
    const roles = { ...state.meta.tenantRoles, ...Object.fromEntries(customRolesOf(catalog, 'tenant').map(r => [r.id, { label: r.label, grants: r.grants }])) }
    const manage = can('users.tenant.manage')
    return `<div class="cols-2" style="grid-template-columns:1fr 340px">
      <div class="card" style="padding:0"><table><tr><th>pessoa</th><th>papel neste cliente</th><th></th></tr>
        ${members.map(m => `<tr><td><b>${nt(m.name)}</b><div class="sub">${nt(m.email)}</div></td>
          <td>${manage ? `<select data-act="member-role" data-email="${esc(m.email)}" data-name="${esc(m.name)}">${Object.entries(roles).map(([k, v]) => `<option value="${k}" ${m.role === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>` : esc(roles[m.role]?.label ?? m.role)}</td>
          <td>${manage ? `<button class="ghost danger" data-act="member-remove" data-id="${esc(m.id)}">remover</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Só administradores globais têm acesso a este cliente.</td></tr>'}</table></div>
      <div class="stack">${manage ? `<form class="card stack" data-form="invite"><h2>Convidar pessoa</h2>
          <label class="field">E-mail<input name="email" type="email" required></label><label class="field">Nome<input name="name"></label>
          <label class="field">Papel<select name="role">${Object.entries(roles).map(([k, v]) => `<option value="${k}" ${k === 'editor' ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
          <button class="primary">Convidar e gerar link</button></form>` : ''}
        <div class="card stack"><h2>O que cada papel pode</h2>${Object.entries(roles).map(([, v]) => `<div><b>${esc(v.label)}</b><div class="sub">${esc(describeGrants(v.grants))}</div></div>`).join('')}</div></div>
    </div>`
  },

  async auditoria(t) {
    const a = await api('GET', `/tenants/${t.id}/audit`)
    const entries = Array.isArray(a) ? a : a.entries ?? []
    return `<div class="head"><div><h1>Auditoria</h1><div class="sub">Quem mudou o quê neste cliente.</div></div>${exportButtons(`/tenants/${t.id}/audit/export`)}</div>
      <div class="card" style="padding:0"><table><tr><th>quando</th><th>quem</th><th>ação</th><th>detalhe</th></tr>
      ${entries.map(e => `<tr><td>${when(e.at)}</td><td>${esc(e.actor)}</td><td><code>${esc(e.action)}</code></td><td class="mono sub" translate="no">${esc(JSON.stringify(e.detail)).slice(0, 160)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nada registrado ainda.</td></tr>'}</table></div>`
  },

  async politica(t) {
    const g = await api('GET', '/global/policy').catch(() => null)
    const p = t.policy ?? {}
    const e = t.effectivePolicy
    const edit = can('policy.local.edit')
    const dis = edit ? '' : 'disabled'
    const models = g?.allowedModels ?? e.allowedModels
    const allTools = [...new Set(t.plugins.flatMap(x => x.tools))]
    return `<div class="cols-2">
      <form class="card stack" data-form="policy"><h2>Limites deste cliente</h2>
        <div class="sub">Só pode <b>restringir</b> os limites da rede: nunca liberar o que a rede bloqueou.</div>
        <label class="field">Orçamento mensal (US$)<span class="help">Teto global: US$ ${esc(g?.maxMonthlyBudgetUsd ?? '—')}. Ao atingir, o bot responde uma mensagem fixa e para de chamar o modelo.</span>
          <input name="monthlyBudgetUsd" type="number" step="0.5" min="0" value="${esc(p.monthlyBudgetUsd ?? '')}" placeholder="${esc(g?.defaultMonthlyBudgetUsd ?? '')} (padrão)" ${dis}></label>
        <label class="field">Passos por mensagem<span class="help">Máximo de chamadas de modelo por resposta. Teto global: ${esc(g?.maxStepsPerTurn ?? '—')}.</span>
          <input name="maxStepsPerTurn" type="number" min="1" value="${esc(p.maxStepsPerTurn ?? '')}" placeholder="${esc(g?.maxStepsPerTurn ?? '')}" ${dis}></label>
        <div class="field">Modelos permitidos${models.map(m => `<label class="check"><input type="checkbox" name="model" value="${esc(m)}" ${!p.allowedModels || p.allowedModels.includes(m) ? 'checked' : ''} ${dis}> ${esc(m)}</label>`).join('')}</div>
        <label class="field">Esforço de raciocínio<select name="reasoningEffort" ${dis}>${['', 'off', 'low', 'high'].map(v => `<option value="${v}" ${(p.reasoningEffort ?? '') === v ? 'selected' : ''}>${v || `padrão global (${g?.reasoningEffort ?? 'low'})`}</option>`).join('')}</select></label>
        <div class="field">Ferramentas bloqueadas<div class="row">${allTools.map(n => `<label class="check"><input type="checkbox" name="deny" value="${esc(n)}" ${(p.deniedTools ?? []).includes(n) ? 'checked' : ''} ${dis}> <code>${esc(n)}</code></label>`).join('')}</div></div>
        <div class="field">Plugins travados<span class="help">Só o dono deste cliente (ou um admin global) pode ligar/desligar.</span><div class="row">${t.plugins.map(x => `<label class="check"><input type="checkbox" name="lock" value="${esc(x.id)}" ${(p.lockedPlugins ?? []).includes(x.id) ? 'checked' : ''} ${dis}> ${nt(x.name)}</label>`).join('')}</div></div>
        <fieldset class="field mode-pick" ${dis}><legend>Como publicar</legend>
          <label class="mode-opt"><input type="radio" name="releaseMode" value="simple" ${e.releaseMode !== 'advanced' ? 'checked' : ''}><span><b>Simples</b><span class="help">Um botão “Publicar tudo”: cada publicação vira uma nova versão com tudo o que foi salvo. Bom para quem não quer pensar em versões.</span></span></label>
          <label class="mode-opt"><input type="radio" name="releaseMode" value="advanced" ${e.releaseMode === 'advanced' ? 'checked' : ''}><span><b>Avançado</b><span class="help">Você monta cada versão escolhendo as partes (Agentes, Regras, Aparência, Canais). O que fica de fora continua salvo para uma próxima versão. Bom para times que soltam mudanças em cortes.</span></span></label>
        </fieldset>
        <div class="field">Versões<span class="help">Publicar em cada aba segue isto. Com revisão, a parte espera um aprovador. A entrega entra sozinha no trilho abaixo.</span>
          <label class="check"><input type="checkbox" name="requireReleaseReview" ${e.requireReleaseReview ? 'checked' : ''} ${g?.requireReleaseReview ? 'disabled title="exigido pela rede"' : dis}> Exigir revisão antes de entregar${g?.requireReleaseReview ? ' <span class="pill">exigido pela rede</span>' : ''}</label>
          <label class="check"><input type="checkbox" name="allowSelfApproval" ${p.allowSelfApproval === true ? 'checked' : ''} ${g?.allowSelfApproval === false ? 'disabled' : dis}> Quem envia pode aprovar a própria versão${g?.allowSelfApproval === false ? ' <span class="pill">proibido pela rede</span>' : ''}</label>
          <label class="field">Entrega automática<select name="releaseTrack" ${dis}>${[['stable', 'Estável — todos'], ['beta', 'Beta — uma fatia'], ['alpha', 'Alfa — uma fatia menor']].map(([v, l]) => `<option value="${v}" ${e.releaseTrack === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Fatia (%)<span class="help">Usada em alfa e beta. Estável ignora e entrega para todos.</span><input name="releasePercent" type="number" min="1" max="100" value="${esc(e.releasePercent ?? 100)}" ${dis}></label></div>
        ${edit ? '<button class="primary">Salvar política</button>' : ''}</form>
      <div class="card stack"><h2>O que vale agora</h2><div class="sub">Rede + este cliente, o mais restrito de cada campo.</div>
        <dl class="kv"><dt>Orçamento</dt><dd>${money(e.monthlyBudgetUsd)} / mês</dd><dt>Passos</dt><dd>${e.maxStepsPerTurn} por mensagem</dd>
          <dt>Modelos</dt><dd>${esc(e.allowedModels.join(', '))}</dd><dt>Econômico → Avançado</dt><dd>${esc(e.tiers.small)} → ${esc(e.tiers.large)}</dd>
          <dt>Raciocínio</dt><dd>${esc(e.reasoningEffort)}</dd><dt>Ferramentas bloqueadas</dt><dd>${esc(e.deniedTools.join(', ') || tr('nenhuma'))}</dd>
          <dt>Plugins bloqueados</dt><dd>${esc(e.deniedPlugins.join(', ') || tr('nenhum'))}</dd><dt>URLs privadas</dt><dd>${e.allowPrivateUrls ? 'permitidas (demo)' : 'bloqueadas'}</dd>
          <dt>Versões</dt><dd>${e.releaseMode === 'advanced' ? 'avançado (cortes)' : 'simples (tudo junto)'} · ${e.requireReleaseReview ? 'revisão' : 'direto'} · ${e.releaseTrack === 'stable' ? 'estável' : `${esc(e.releaseTrack)} ${esc(e.releasePercent)}%`}</dd></dl></div>
    </div>`
  },

  async versoes(t) {
    const { versions, rollout: ro, stats, policy } = await api('GET', `/tenants/${t.id}/releases`)
    const live = liveStages(ro)
    const pub = can('tenant.publish')
    const stat = v => {
      const s = stats[`v${v}`]
      if (!s?.runs) return '<span class="sub">sem mensagens nos últimos 30 dias</span>'
      const err = (s.errors / s.runs) * 100
      return `<span>${num(s.runs)} msgs · ${num(s.conversations)} conversas · <b style="color:var(--${err >= 5 ? 'bad' : err > 0 ? 'warn' : 'ink-2'})">${err.toFixed(1)}% erro</b> · ${ms(s.avg_latency_ms)} · ${money(s.cost_usd / s.runs)}/msg</span>`
    }
    const pending = versions.filter(v => v.status === 'pending')
    const drafts = Object.keys(SECTION_LABEL).filter(k => sectionState(t, k).tone === 'draft')
    const canaries = TRACK_KEYS.filter(k => ro[k])
    const trackRow = k => {
      const r = ro[k]
      if (!r) return ''
      const label = k === 'stable' ? `${r.percent}% dos clientes` : `${r.percent}% dos clientes · teste`
      const controls = k === 'stable' || !pub ? '' : `<div class="row" style="gap:6px;flex-wrap:nowrap"><label class="sr-only" for="pct-${k}">Porcentagem de clientes na fatia ${STAGE[k]}</label><input type="number" min="1" max="100" value="${r.percent}" id="pct-${k}"><button class="sm" data-act="rollout-pct" data-track="${k}" data-v="${r.version}">Ajustar %</button>
        <button class="sm ghost danger" data-act="rollout-halt" data-track="${k}" title="Todos dessa fatia voltam para a estável na próxima mensagem">Parar</button><button class="sm primary" data-act="rollout-promote" data-v="${r.version}">Promover a estável</button></div>`
      return `<div class="track-row">${stagePill(k)}<b>v${r.version}</b><div class="stack" style="gap:2px"><span>${label}</span>${stat(r.version)}</div>${controls}</div>`
    }
    const pipe = (cls, n, k, sub, href) => `<a class="pipe ${cls} ${n && n !== '—' ? '' : 'zero'}" ${href === 'review' ? 'href="javascript:void 0" data-act="scroll-review"' : href === 'cut' ? 'href="javascript:void 0" data-act="cut-open"' : href ? `href="${esc(href)}"` : ''}><span class="k">${k}</span><span class="n">${esc(String(n))}</span><span class="sub">${esc(sub)}</span></a>`
    return `<div class="stack">
      <div class="pipeline">
        ${pipe('draft', drafts.length, 'Não publicado', drafts.length ? drafts.map(k => tr(SECTION_LABEL[k])).join(', ') : tr('nada esperando'), drafts.length ? (pub ? 'cut' : `#/t/${t.slug}/resumo`) : '')}
        ${pipe('review', pending.length, 'Aguardando aprovação', pending.length ? pending.map(v => `v${v.version}`).join(', ') : tr('nenhuma versão'), pending.length ? 'review' : '')}
        ${pipe('live', t.publishedVersion ? `v${ro.stable.version}` : '—', 'No ar', t.publishedVersion ? [`estável para ${ro.stable.percent}% dos clientes`, ...canaries.map(k => `v${ro[k].version} em ${ro[k].percent}% (${STAGE[k]})`)].join(' · ') : 'nada ainda', '')}
      </div>
      <div class="release-bar ${policy.requireReview ? 'review' : 'live'}" style="background:var(--panel)"><span class="release-icon">${policy.requireReview ? ICON.review : ICON.live}</span>
        <div class="release-text-col"><span class="release-kicker">Como este cliente publica</span><b>${policy.requireReview ? 'Com aprovação' : 'Direto, sem aprovação'} · vai para ${esc(audienceText(policy.track, policy.percent))}</b>
        <span class="release-hint">${tr(policy.mode === 'advanced' ? 'Versionamento avançado: cada versão leva só as partes escolhidas; o resto fica guardado.' : 'Versionamento simples: tudo o que foi salvo vai junto.')} ${tr(!policy.requireReview ? 'Publicar já entrega aos clientes.' : policy.allowSelfApproval ? 'Cada versão espera um aprovador (quem envia pode aprovar a própria).' : 'Cada versão espera um aprovador, que não pode ser quem enviou.')}</span></div>
        ${can('policy.local.edit') ? `<div class="release-actions"><a class="btn sm" href="#/t/${esc(t.slug)}/politica">Mudar</a></div>` : ''}</div>
      ${pending.length ? `<div class="card flush" id="review-queue"><div class="card-head"><h2>Aguardando aprovação</h2><span class="pill warn">${pending.length}</span></div>
        ${pending.map(v => `<div class="list-item" data-act="release-open" data-v="${v.version}"><span class="release-icon" style="--tone:var(--warn);--tone-soft:var(--warn-soft);width:26px;height:26px">${ICON.review}</span><b>v${v.version}</b>${partChips(sectionsOfVersion(v))}<span class="ellipsis" style="flex:1">${esc(v.note || (v.summary ?? '').split('\n')[0])}</span>
          <span class="sub">${esc(v.published_by)} · ${ago(v.created_at)} · pediu ${esc(audienceText(v.track, v.percent))}</span><button class="sm ${can('tenant.release.approve') ? 'primary' : ''}">${can('tenant.release.approve') ? 'Revisar' : 'Ver'}</button></div>`).join('')}</div>` : ''}
      <div class="card stack"><div class="row"><h2>Quem recebe o quê agora</h2><span class="spacer"></span><span class="sub">cada cliente fica sempre na mesma fatia; aumentar a % só acrescenta clientes</span></div>
        ${t.publishedVersion ? `${rolloutBar(ro)}<div>${trackRow('stable')}${trackRow('beta')}${trackRow('alpha')}</div>` : '<div class="empty">Nada no ar ainda. Publique em Agentes, Regras ou Aparência.</div>'}</div>
      <div class="card flush"><div class="card-head"><h2>Histórico</h2><span class="sub">${versions.length} ${versions.length === 1 ? 'versão' : 'versões'}</span></div><table><tr><th>versão</th><th>situação</th><th>enviada</th><th>aprovação</th><th>o que mudou</th><th class="num">msgs (30d)</th><th><span class="sr-only">ações</span></th></tr>
        ${versions.map(v => `<tr class="${live[v.version] ? 'live-row' : ''}"><td><b>v${v.version}</b>${sectionsOfVersion(v).length ? `<div class="part-chips">${partChips(sectionsOfVersion(v))}</div>` : ''}</td><td><div class="row" style="gap:4px">${live[v.version] ? stagePill(live[v.version], ro[live[v.version]]) : statusPill(v.status)}${live[v.version] ? '<span class="sub">no ar</span>' : ''}</div></td>
          <td>${ago(v.created_at)}<div class="sub">${esc(v.published_by)}</div></td>
          <td>${v.reviewed_by && v.status !== 'withdrawn' ? `${esc(v.reviewed_by)}<div class="sub">${ago(v.reviewed_at)}</div>` : v.status === 'approved' ? '<span class="sub">não exigida</span>' : v.status === 'pending' ? '<span class="pill warn">aguardando</span>' : ''}</td>
          <td style="max-width:360px"><div class="ellipsis">${esc(v.note || (v.summary ?? '').split('\n')[0])}</div>${v.status === 'rejected' && v.review_note ? `<div class="sub ellipsis" style="color:var(--bad)">recusada: ${esc(v.review_note)}</div>` : ''}</td>
          <td class="num">${num(stats[`v${v.version}`]?.runs ?? 0)}</td>
          <td><div class="row history-actions"><button class="sm ghost" data-act="release-open" data-v="${v.version}">Detalhes</button>
            ${can('playground.use') ? `<button class="sm ghost" data-act="release-try" data-v="${v.version}" title="Conversar com esta versão exatamente como os clientes a receberiam">Testar</button>` : ''}
            ${can('agents.edit') && !live[v.version] ? `<button class="sm ghost" data-act="version-restore" data-v="${v.version}" title="Trazer esta versão de volta para o rascunho, parte por parte">Restaurar</button>` : ''}
            ${pub && v.status === 'approved' && !live[v.version] ? `<button class="sm" data-act="release-canary" data-v="${v.version}">Entregar…</button>` : ''}
            ${pub && v.status === 'approved' && v.promoted_at && !live[v.version] ? `<button class="sm" data-act="rollback" data-v="${v.version}" title="Já foi a estável antes: voltar não precisa de aprovação">Voltar para esta</button>` : ''}</div></td></tr>`).join('')}
      </table>${versions.length ? '' : '<div class="empty">Nenhuma versão ainda.</div>'}</div></div>`
  },
}

// ── leads ──────────────────────────────────────────────────────────────────
const canContactLeads = t => can('leads.write') && can('kanban.write') && ['kanban', 'meetings'].every(id => (t.plugins ?? []).some(p => p.id === id && p.enabled))
const LEAD_BATCH = 100

/** Shown wherever the agent may be told to write to people. */
const contactFields = t => (canContactLeads(t)
  ? `<label class="row"><input type="checkbox" name="contact"> O agente entra em contato por e-mail</label>
     <label class="field" style="max-width:220px">Novos contatos por dia<input name="perDay" type="number" min="1" max="200" value="20"></label>`
  : '<div class="sub">Para o agente entrar em contato, ligue os plugins Quadro e Reuniões.</div>')

async function contactLeads(t, ids, perDay) {
  let started = 0
  for (let i = 0; i < ids.length; i += LEAD_BATCH) started += (await api('POST', `/tenants/${t.id}/leads/contact`, { ids: ids.slice(i, i + LEAD_BATCH), perDay: Number(perDay) || 20 })).started
  return started
}

/** Store the leads and, when asked, put the new ones on the agent's queue. @returns {Promise<string>} what happened */
async function saveLeads(t, leads, source, fd) {
  const sum = { ids: [], duplicates: 0, removed: 0, invalid: 0 }
  for (let i = 0; i < leads.length; i += LEAD_BATCH) {
    const r = await api('POST', `/tenants/${t.id}/leads`, { source, leads: leads.slice(i, i + LEAD_BATCH) })
    sum.ids.push(...r.ids)
    for (const k of ['duplicates', 'removed', 'invalid']) sum[k] += r[k]
  }
  const started = fd.get('contact') && sum.ids.length ? await contactLeads(t, sum.ids, fd.get('perDay')) : 0
  return [
    `${num(sum.ids.length)} ${sum.ids.length === 1 ? 'lead adicionado' : 'leads adicionados'}`,
    sum.duplicates && `${num(sum.duplicates)} já na lista`, sum.removed && `${num(sum.removed)} removidos antes, mantidos fora`,
    sum.invalid && `${num(sum.invalid)} sem e-mail ou telefone válido`, started && `${num(started)} na fila do agente`,
  ].filter(Boolean).join(' · ') + '.'
}

function importLeadsModal(t) {
  modal(`<h2>Importar leads</h2><form class="stack" data-form="lead-import">
    <label class="field">Arquivo CSV<input type="file" name="file" accept=".csv,.txt,.tsv,text/csv" required></label>
    <div class="sub">A primeira linha traz os nomes das colunas: nome, email, telefone, empresa, interesse. Cada linha precisa de e-mail ou telefone.</div>
    <div id="lead-preview" aria-live="polite"></div>
    ${contactFields(t)}
    <div class="sub">Importe só pessoas que a empresa pode abordar (LGPD).</div>
    <div class="row"><span class="spacer"></span><button data-close type="button">Cancelar</button><button class="primary" disabled>Importar</button></div></form>`, el => {
    const form = el.querySelector('form')
    const btn = form.querySelector('.primary')
    form.elements.file.addEventListener('change', async e => {
      const box = el.querySelector('#lead-preview')
      btn.disabled = true
      form.leads = null
      const file = e.target.files[0]
      if (!file) { box.innerHTML = ''; return }
      try {
        if (file.size > 5_000_000) throw new Error('o arquivo passa de 5 MB')
        const { leads, columns } = leadsFromCsv(decodeCsv(await file.arrayBuffer()))
        if (!leads.length) throw new Error('o arquivo não tem linhas depois do cabeçalho')
        if (leads.length > 2000) throw new Error(`o arquivo tem ${num(leads.length)} linhas; importe até 2.000 por vez`)
        form.leads = leads
        btn.disabled = false
        box.innerHTML = `<div class="sub">${num(leads.length)} linhas. Colunas usadas: ${Object.values(columns).map(esc).join(', ')}.</div>
          <div style="overflow:auto"><table><tr><th>nome</th><th>e-mail</th><th>telefone</th><th>empresa</th></tr>${leads.slice(0, 3).map(l => `<tr><td>${nt(l.name)}</td><td>${nt(l.email)}</td><td>${esc(l.phone)}</td><td>${nt(l.company)}</td></tr>`).join('')}</table></div>`
      } catch (err) { box.innerHTML = `<div class="notice bad">Não importei: ${esc(err.message)}.</div>` }
    })
  })
}

const GRANT_LABEL = { 'tenant.edit': 'editar', 'tenant.publish': 'publicar', 'tenant.release.approve': 'aprovar versões', 'agents.*': 'agentes', 'knowledge.*': 'conhecimento', 'theme.*': 'tema', 'plugins.toggle': 'ligar plugins', 'plugins.configure': 'configurar plugins', 'policy.local.edit': 'política', 'inbox.*': 'responder conversas', 'inbox.read': 'ler conversas', 'users.tenant.manage': 'gerenciar pessoas', 'runs.*': 'custos', 'runs.read': 'custos', 'leads.*': 'leads', 'leads.read': 'ler leads', 'kanban.read': 'ver o quadro', 'kanban.write': 'mover cards', 'playground.use': 'testar', 'channels.*': 'canais' }

function describeGrants(grants) {
  return [...new Set(grants.map(g => GRANT_LABEL[g]).filter(Boolean))].map(tr).join(', ') || tr('somente leitura')
}

function availableTools(t) {
  const tools = t.plugins.filter(p => p.enabled).flatMap(p => p.tools.map(n => ({ name: n, plugin: p.name })))
  for (const st of t.draft.tools ?? []) tools.push({ name: st.name, plugin: 'Ferramentas HTTP' })
  return tools
}

// ── views: agents ──────────────────────────────────────────────────────────
// Reading and editing are separate screens. Only /editar can change the draft,
// and it writes nothing until "Revisar e salvar" shows the diff and is confirmed.
const AGENT_FIELDS = {
  name: 'Nome', slug: 'Identificador', tier: 'Nível', model: 'Modelo', description: 'Quando usar', instructions: 'Instruções', tools: 'Ferramentas', internal: 'Só no quadro',
  sources: 'Fontes de conhecimento', max_steps: 'Passos máximos', failover: 'Troca de modelo', theme: 'Aparência no chat', 'theme.display_name': 'Nome no chat', 'theme.avatar': 'Avatar',
  'theme.color': 'Cor', persona: 'Personalidade geral', '': 'Agente',
}
const fieldLabel = p => AGENT_FIELDS[p] ?? p
/** A whole-spec diff path in words: "theme.welcome" → "Aparência › boas-vindas", "agents[vendas].instructions" → "Agente vendas › instruções". */
const SPEC_PART = { theme: 'Aparência', channels: 'Canais', rules: 'Regras', persona: 'Personalidade geral', agents: 'Agente', skills: 'Atalho', tools: 'Ferramenta HTTP', name: 'Nome', language: 'Idioma' }
const SPEC_FIELD = { welcome: 'boas-vindas', title: 'título', tagline: 'subtítulo', accent: 'cor principal', accent_2: 'cor secundária', background: 'fundo', text: 'cor do texto', mode: 'modo claro/escuro', logo: 'logo', font: 'fonte', suggestions: 'sugestões', avatar: 'avatar', web: 'site', whatsapp: 'WhatsApp', enabled: 'ligado', ...AGENT_FIELDS }
const specPathLabel = path => {
  const m = /^([a-z_]+)(?:\[([^\]]+)\])?(?:\.(.+))?$/.exec(path ?? '')
  if (!m) return path || 'cliente'
  const [, part, item, rest] = m
  const head = `${SPEC_PART[part] ?? part}${item ? ` ${item}` : ''}`
  return rest ? `${head} › ${rest.split('.').map(f => SPEC_FIELD[f] ?? f).join(' › ')}` : head
}
const fieldsOf = changes => [...new Set(changes.map(c => fieldLabel(c.path)))].join(', ')
const AGENT_KIND = { same: ['ok', 'igual ao que está no ar'], changed: ['warn', 'por publicar'], new: ['accent', 'novo, por publicar'], removed: ['bad', 'sai ao publicar'] }
/** While Agentes waits for an approver, a changed agent is "em aprovação", not "por publicar": nobody needs to publish it. */
const kindPill = (kind, v) => {
  const inReview = kind !== 'same' && state.tenant?.sections?.agents?.branch?.status === 'review'
  if (inReview) return `<span class="pill dot warn">${kind === 'removed' ? 'sai se aprovado' : kind === 'new' ? 'novo, em aprovação' : 'em aprovação'}</span>`
  return `<span class="pill dot ${AGENT_KIND[kind][0]}">${kind === 'same' && v ? `igual à v${v} no ar` : AGENT_KIND[kind][1]}</span>`
}
const agentPath = (t, slug, mode) => `#/t/${t.slug}/agentes${slug ? `/${encodeURIComponent(slug)}` : ''}${mode ? `/${mode}` : ''}`
const tierLabel = a => (a.tier === 'large' ? 'avançado' : 'econômico')

function avatarHtml(a, size = '') {
  const av = a.theme?.avatar ?? ''
  return `<span class="avatar ${size}" style="${a.theme?.color ? `background:${esc(a.theme.color)};color:#fff` : ''}">${/^https:/.test(av) ? `<img src="${esc(av)}" alt="">` : esc(av || (a.name || '?').slice(0, 1).toUpperCase())}</span>`
}

function healthHtml(s) {
  if (!s?.runs) return '<span class="sub">sem mensagens de clientes nos últimos 30 dias</span>'
  const e = (s.errors / s.runs) * 100
  return `<div class="metrics"><span><b>${num(s.runs)}</b> msgs</span><span><b style="color:var(--${e >= 5 ? 'bad' : e > 0 ? 'warn' : 'ink'})">${e.toFixed(1)}%</b> erro</span><span><b>${ms(s.avg_latency_ms)}</b> resposta</span><span><b>${money(s.cost_usd / s.runs)}</b>/msg</span></div>`
}

async function loadKbSources(t) {
  const st = await api('GET', `/tenants/${t.id}/knowledge/status`).catch(() => null)
  state.kbSources = st ? [...st.collections.map(c => ({ id: c.slug, label: c.name })), ...st.connectors.filter(c => c.enabled).map(c => ({ id: `plugin:${c.id}`, label: `${c.label ?? c.name} (externo)` }))] : []
}

function tabDot(t, key) {
  const ids = { agentes: ['agents'], regras: ['rules'], tema: ['theme', 'channels'] }[key]
  if (!ids) return ''
  const secs = ids.map(id => t.sections?.[id]).filter(Boolean)
  if (secs.some(s => s.branch?.status === 'review')) return '<i class="tab-dot review" title="Aguardando aprovação"></i><span class="sr-only"> (aguardando aprovação)</span>'
  if (secs.some(s => s.changes > 0)) return '<i class="tab-dot" title="Mudanças não publicadas"></i><span class="sr-only"> (mudanças não publicadas)</span>'
  return ''
}

/**
 * The status strip at the top of every page that builds a part: what customers
 * get now, what is waiting, and the ONE next action. Same words, colours and
 * button order everywhere, so the eye learns it once.
 */
function releaseBar(t, section, { editing = false, editHref = '', embedded = false } = {}) {
  const st = sectionState(t, section)
  const b = t.sections?.[section]?.branch
  const perm = SECTION_PERM_UI[section]
  const secondary = []
  let primary = ''
  let discard = ''
  if (st.tone === 'review') {
    primary = `<button class="sm primary" data-act="release-open" data-v="${st.version}">${can('tenant.release.approve') ? 'Revisar' : 'Ver revisão'}</button>`
  } else {
    if (can(perm) && b?.status === 'open' && st.n && t.publishedVersion && !editing) discard = `<button class="sm ghost danger release-discard" data-act="branch-discard" data-section="${section}" title="Apaga o rascunho desta parte e volta ao que está no ar">Descartar rascunho</button>`
    if (st.n && can('playground.use')) secondary.push(`<a class="btn sm" href="#/t/${esc(t.slug)}/testar" title="Conversar com o rascunho antes de publicar">Testar rascunho</a>`)
    if (can(perm) && editHref && !editing && st.n) secondary.push(`<a class="btn sm" href="${esc(editHref)}">Editar</a>`)
    if (st.n && can('tenant.publish')) primary = isAdvanced(t)
      ? `<button class="sm primary" data-act="branch-publish" data-section="${section}" title="Monta uma versão com esta parte; dá para incluir outras">Publicar ${st.n === 1 ? 'mudança' : `${st.n} mudanças`}</button>`
      : `<button class="sm primary" data-act="cut-open" title="Tudo o que foi salvo vai junto na próxima versão">Publicar tudo</button>`
    else if (!st.n && can(perm) && editHref && !editing) primary = `<a class="btn sm" href="${esc(editHref)}">Editar</a>`
  }
  const hint = st.tone === 'review' ? 'A edição desta parte volta quando a revisão terminar.'
    : st.tone === 'draft' && !can('tenant.publish') ? 'Peça a quem pode publicar para enviar.'
      : st.tone === 'draft' ? `${strategyText(t)}.` : st.tone === 'empty' ? 'Edite e publique para os clientes verem.' : 'Os clientes recebem exatamente o que está nesta página.'
  return `<${embedded ? 'header' : 'section'} class="release-bar ${st.tone}${embedded ? ' embedded' : ''}" aria-label="Publicação: ${esc(SECTION_LABEL[section])}">
    <span class="release-icon">${ICON[st.tone] ?? ICON.live}</span>
    <div class="release-text-col"><span class="release-kicker">${esc(SECTION_LABEL[section])}</span><b>${esc(st.headline)}</b><span class="release-hint">${esc(hint)}</span></div>
    ${releaseFacts(t, section, st)}
    <div class="release-actions">${discard}${secondary.join('')}${primary}</div></${embedded ? 'header' : 'section'}>`
}

/** One part = one card: its publication state is the card's header, its content the body. Never two bars for one thing. */
const partCard = (t, section, opts, body) => `<article class="card flush part-card">${releaseBar(t, section, { ...opts, embedded: true })}<div class="part-body stack">${body}</div></article>`

/**
 * Resumo's first card: every part's state and next action, and who gets what
 * right now. The one place to answer "is anything waiting on me?".
 */
function publicationHub(t) {
  const advanced = isAdvanced(t)
  const parts = Object.keys(SECTION_LABEL).map(k => [k, sectionState(t, k)])
  const waiting = parts.filter(([, st]) => st.tone === 'draft' || st.tone === 'review')
  const drafts = parts.filter(([, st]) => st.tone === 'draft')
  const title = waiting.length ? `${waiting.length === 1 ? '1 parte espera' : `${waiting.length} partes esperam`} por você` : t.publishedVersion ? 'Tudo publicado' : 'Nada no ar ainda'
  const action = (k, st) => {
    if (st.tone === 'review') return `<button class="sm ${can('tenant.release.approve') ? 'primary' : ''}" data-act="release-open" data-v="${st.version}">${can('tenant.release.approve') ? 'Revisar' : 'Ver'}</button>`
    if (st.tone === 'draft' && can('tenant.publish') && advanced && t.publishedVersion) return `<button class="sm" data-act="branch-publish" data-section="${k}" title="Uma versão só com ${esc(SECTION_LABEL[k])}">Só esta</button>`
    return `<a class="btn sm ghost" href="#/t/${esc(t.slug)}/${SECTION_PAGE[k]}">Abrir</a>`
  }
  // Where each waiting part is headed: simple → "vai na v6"; advanced → "pronto para entrar numa versão".
  const nextLabel = st => (st.tone === 'draft' ? (advanced && t.publishedVersion ? ' · pronto para uma versão' : ' · vai na próxima versão') : st.tone === 'review' ? ` · v${st.version}` : '')
  const cutBtn = drafts.length && can('tenant.publish')
    ? advanced && t.publishedVersion
      ? `<button class="sm primary" data-act="cut-open">Montar versão…</button>`
      : `<button class="sm primary" data-act="cut-open">${t.publishedVersion ? `Publicar tudo (${drafts.length === 1 ? '1 parte' : `${drafts.length} partes`})` : 'Publicar a primeira versão'}</button>`
    : ''
  const mode = `<a class="pill ${advanced ? 'accent' : ''}" href="#/t/${esc(t.slug)}/politica" title="${advanced ? 'Cada versão leva só as partes que você escolher' : 'Tudo o que foi salvo vai junto na próxima versão'}">${advanced ? 'versões: avançado' : 'versões: simples'}</a>`
  const ro = t.release.rollout
  return `<section class="card stack" style="margin-bottom:16px" aria-label="Publicação">
    <div class="row"><h2>${esc(title)}</h2>${mode}<span class="spacer"></span>${cutBtn}<a class="sub" href="#/t/${esc(t.slug)}/versoes">histórico e entrega →</a></div>
    <div class="pub-hub">
      <div class="pub-parts">${parts.map(([k, st]) => `<div class="pub-part ${st.tone}"><span class="release-icon">${ICON[st.tone]}</span>
        <div style="min-width:0"><b>${esc(SECTION_LABEL[k])}</b> <span class="sub">· ${esc(st.headline)}${esc(nextLabel(st))}</span></div>${action(k, st)}</div>`).join('')}</div>
      <div class="pub-live"><span class="release-kicker">Quem recebe o quê agora</span>
        ${t.publishedVersion ? `${rolloutBar(ro)}<span class="sub">${esc(strategyText(t))}.</span>` : '<div class="sub">Ninguém ainda: publique a primeira versão para os clientes conversarem com os agentes.</div>'}
        ${drafts.length && t.publishedVersion ? `<span class="sub">${advanced ? `Em espera: ${esc(drafts.map(([k]) => SECTION_LABEL[k]).join(', '))}. Monte uma versão com o que quiser; o resto continua salvo.` : `A próxima versão leva ${esc(drafts.map(([k]) => SECTION_LABEL[k]).join(', '))}.`}</span>` : ''}</div>
    </div></section>`
}

/**
 * The ONE bar while editing: replaces the status strip, sticks to the top, and
 * says plainly what is being edited, that customers are not affected yet, and
 * how to leave or save. Same blue as "rascunho" everywhere else.
 *   save: { act } (button with data-act) or { form } (submits that form id)
 */
function editBar(t, section, { title, cancelHref, cancelAct, save, isNew = false }) {
  const st = sectionState(t, section)
  const saved = st.n ? ` Já há ${st.n === 1 ? '1 mudança salva' : `${st.n} mudanças salvas`} no rascunho de ${SECTION_LABEL[section]}, ainda não publicada${st.n === 1 ? '' : 's'}.` : ''
  const live = t.publishedVersion ? `Os clientes continuam vendo a v${t.publishedVersion} enquanto você edita.` : 'Nada está no ar ainda.'
  const cancel = cancelAct ? `<button data-act="${cancelAct}">${isNew ? 'Cancelar' : 'Sair'}</button>` : `<a class="btn" href="${esc(cancelHref)}">Sair</a>`
  const saveBtn = save.form
    ? `<button class="primary" type="submit" form="${save.form}" id="edit-save" data-edit-save disabled>Salvar rascunho</button>`
    : `<button class="primary" data-act="${save.act}" id="edit-save" data-edit-save ${save.enabled ? '' : 'disabled'}>${save.label ?? 'Salvar rascunho'}</button>`
  return `<section class="edit-bar" role="region" aria-label="Editando ${esc(title)}" data-edit-bar>
    <span class="release-icon">${ICON.draft}</span>
    <div class="edit-what"><span class="release-kicker">Editando · ${esc(SECTION_LABEL[section])}</span><b>${esc(title)}</b>
      <span>${esc(live)} Salvar guarda no rascunho; os clientes só veem depois de publicar.${esc(saved)}</span></div>
    <span class="edit-count" id="edit-count" aria-live="polite">${isNew ? 'novo' : 'nenhuma alteração'}</span>
    <div class="edit-actions">${cancel}${saveBtn}</div>
  </section>`
}

// Editors without their own change tracking: the first edit enables Save and says so.
document.addEventListener('input', e => {
  const bar = document.querySelector('[data-edit-bar]')
  if (!bar || e.target.id === 'em-template' || bar.dataset.tracked === 'agents' || !e.target.closest('main') || e.target.closest('.modal-back')) return
  const count = bar.querySelector('#edit-count')
  count.textContent = 'alterações não salvas'
  count.classList.add('on')
  const btn = bar.querySelector('[data-edit-save]')
  if (btn) btn.disabled = false
})

function sectionLock(t, section) {
  return `<div class="stack">${releaseBar(t, section)}<div class="card empty-state">${ICON.review}<b>${SECTION_LABEL[section]} está aguardando aprovação</b><span class="sub">Enquanto isso, ninguém edita esta parte, para o aprovador ver exatamente o que vai ao ar. Quem enviou pode retirar a versão para voltar a editar.</span></div></div>`
}

async function openSection(t, section) {
  const r = await api('POST', `/tenants/${t.id}/branches`, { section })
  state.tenant = r
  return r
}

async function saveBranch(section, mutate, okMsg, { note, then, baseRevision } = {}) {
  let tenant = state.tenant
  let branch = tenant.sections?.[section]?.branch
  if (branch?.status === 'review') throw new Error(`${SECTION_LABEL[section]} está aguardando aprovação: a edição volta quando a revisão terminar.`)
  if (!branch || branch.status !== 'open') {
    tenant = await openSection(tenant, section)
    branch = tenant.sections[section].branch
    if (branch?.status === 'review') throw new Error(`${SECTION_LABEL[section]} está aguardando aprovação: a edição volta quando a revisão terminar.`)
  }
  const spec = structuredClone(tenant.draft)
  mutate(spec)
  const r = await api('PUT', `/tenants/${tenant.id}/branches/${branch.id}`, { spec, baseRevision: baseRevision ?? branch.revision, note: note || undefined })
  if (r.changed?.length) track('draft_saved', { section })
  toast(r.changed?.length ? okMsg : 'Nada mudou.')
  if (then && location.hash !== then) location.hash = then
  else await refresh()
  return r
}

function themeEditor(t) {
  const th = t.draft.theme ?? {}
  return `<div class="stack">${editBar(t, 'theme', { title: 'Aparência do chat', cancelHref: `#/t/${t.slug}/tema`, save: { act: 'save-theme' } })}
    <div class="card stack"><div class="row"><h2>Aparência</h2><span class="spacer"></span><button data-act="theme-import">Importar marca do site</button></div>
      ${th.source_url ? `<div class="sub">Marca importada de <a href="${esc(th.source_url)}" target="_blank" rel="noopener">${esc(th.source_url)}</a></div>` : ''}
      <label class="field">Título<input id="th-title" value="${esc(th.title)}"></label>
      <label class="field">Subtítulo<input id="th-tagline" value="${esc(th.tagline)}"></label>
      <div class="row"><label class="field">Cor principal<input type="color" id="th-accent" value="${esc(th.accent ?? '#2f5bea')}"></label>
        <label class="field">Cor de apoio<input type="color" id="th-accent2" value="${esc(th.accent_2 ?? '#f59e0b')}"></label>
        <label class="field">Fundo<input type="color" id="th-bg" value="${esc(th.background ?? '#f7f7f8')}"></label>
        <label class="field">Texto<input type="color" id="th-text" value="${esc(th.text ?? '#16181d')}"></label>
        <label class="field">Modo<select id="th-mode"><option value="light" ${th.mode !== 'dark' ? 'selected' : ''}>claro</option><option value="dark" ${th.mode === 'dark' ? 'selected' : ''}>escuro</option></select></label></div>
      <div class="row"><label class="field" style="flex:1">Logo (imagem https)<input id="th-logo" value="${esc(th.logo_url)}" placeholder="https://…/logo.png"></label>
        <label class="field" style="width:160px">Cantos<select id="th-radius">${[['default', 'padrão'], ['square', 'retos'], ['round', 'arredondados']].map(([v, l]) => `<option value="${v}" ${(th.radius ?? 'default') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div class="row"><label class="field" style="width:160px">Estilo de letra<select id="th-font">${[['system', 'sistema'], ['rounded', 'arredondada'], ['serif', 'serifada']].map(([v, l]) => `<option value="${v}" ${(th.font ?? 'system') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field" style="flex:1">Fonte da marca<input id="th-font-family" value="${esc(th.font_family)}" placeholder="Inter"></label></div>
      <label class="field">Google Fonts (URL do CSS)<input id="th-font-url" value="${esc(th.font_url)}" placeholder="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap"></label>
      <label class="field">Mensagem de boas-vindas<textarea id="th-welcome">${esc(th.welcome)}</textarea></label>
      <label class="field">Sugestões de início<span class="help">Uma por linha.</span><textarea id="th-starters">${esc((th.starters ?? []).join('\n'))}</textarea></label>
      <label class="field">Texto do campo<input id="th-placeholder" value="${esc(th.placeholder)}"></label>
      ${(state.meta?.edition?.features ?? []).includes('white_label')
        ? `<label class="row" style="gap:8px"><input type="checkbox" id="th-hide-branding" ${th.hide_branding ? 'checked' : ''}> Ocultar a marca da plataforma no chat</label>`
        : `<label class="row" style="gap:8px"><input type="checkbox" id="th-hide-branding" disabled> Ocultar a marca da plataforma no chat <span class="pill warn">requer a edição Enterprise</span></label>`}
</div></div>`
}

// The e-mails of the board's agent. Colours, logo and type come from Aparência; here are only the fixed texts.
async function emailEditor(t) {
  const th = t.draft.theme ?? {}
  const mail = th.email ?? {}
  const first = await api('POST', `/tenants/${t.id}/email-preview`, { template: 'first' })
  const { templates, limits } = first
  return `<div class="stack">${editBar(t, 'theme', { title: 'E-mails', cancelHref: `#/t/${t.slug}/tema`, save: { act: 'save-emails' } })}
    <div class="email-grid"><div class="stack">
      <div class="card stack"><h2>Todos os e-mails</h2>
        <label class="check"><input type="checkbox" id="em-enabled" ${mail.enabled !== false ? 'checked' : ''}> Enviar com a marca do cliente</label>
        <div class="sub">Cores, logo, cantos e letra vêm de <a href="#/t/${esc(t.slug)}/tema/aparencia">Aparência</a>.</div>
        <label class="field">Logo para e-mail<span class="help">PNG ou JPG, em https. Só é preciso se o logo da Aparência for SVG ou não existir.</span><input id="em-logo" value="${esc(mail.logo_url)}" placeholder="https://…/logo.png"></label>
        <label class="field">Assinatura<textarea id="em-signature" maxlength="${limits.signature}" placeholder="Equipe ${esc(t.name)}">${esc(mail.signature)}</textarea></label>
        <label class="field">Rodapé<textarea id="em-footer" maxlength="${limits.footer}" placeholder="Você recebeu este e-mail porque deixou seu contato com {empresa}.">${esc(mail.footer)}</textarea></label></div>
      <div class="card stack"><h2>Textos de cada e-mail</h2>
        <div class="sub">O agente escreve a mensagem. Vazio usa o texto padrão. <code>{empresa}</code> e <code>{horario}</code> são preenchidos no envio (o horário, só nos dois últimos).</div>
        ${Object.entries(templates).map(([id, d]) => `<details data-email="${esc(id)}" ${id === 'first' ? 'open' : ''}><summary><b>${esc(d.label)}</b></summary><div class="stack" style="margin-top:10px">
          <label class="field">Título<input data-em="heading" maxlength="${limits.heading}" value="${esc(mail.templates?.[id]?.heading)}" placeholder="${esc(d.heading)}"></label>
          <label class="field">Fechamento<textarea data-em="closing" maxlength="${limits.closing}" placeholder="${esc(d.closing)}">${esc(mail.templates?.[id]?.closing)}</textarea></label></div></details>`).join('')}</div></div>
      <div class="card stack email-preview"><div class="row"><h2>Prévia</h2><span class="spacer"></span><select id="em-template" style="width:auto" aria-label="modelo">${Object.entries(templates).map(([id, d]) => `<option value="${esc(id)}">${esc(d.label)}</option>`).join('')}</select></div>
        <iframe id="em-frame" title="Prévia do e-mail" sandbox="" srcdoc="${esc(emailFrame(first))}"></iframe></div>
</div></div>`
}

const emailFrame = r => r.html ?? `<pre style="white-space:pre-wrap;font:14px/1.6 monospace;padding:16px;margin:0">${esc(r.text)}</pre>`

/** The editor's fields as `theme.email`; empty ones fall back to the defaults. */
function readEmailForm() {
  const templates = {}
  for (const box of document.querySelectorAll('[data-email]')) {
    const own = Object.fromEntries([...box.querySelectorAll('[data-em]')].map(f => [f.dataset.em, f.value.trim()]).filter(([, v]) => v))
    if (Object.keys(own).length) templates[box.dataset.email] = own
  }
  return {
    ...($('#em-enabled').checked ? {} : { enabled: false }),
    ...Object.fromEntries([['logo_url', '#em-logo'], ['signature', '#em-signature'], ['footer', '#em-footer']].map(([k, id]) => [k, $(id).value.trim()]).filter(([, v]) => v)),
    ...(Object.keys(templates).length ? { templates } : {}),
  }
}

let emailTimer
let emailAsk = 0
function emailPreview() {
  clearTimeout(emailTimer)
  emailTimer = setTimeout(async () => {
    if (!$('#em-frame')) return
    const ask = ++emailAsk
    try {
      const r = await api('POST', `/tenants/${state.tenant.id}/email-preview`, { template: $('#em-template').value, theme: { ...state.tenant.draft.theme, email: readEmailForm() } })
      // An older answer must not replace a newer one.
      if (ask === emailAsk && $('#em-frame')) $('#em-frame').srcdoc = emailFrame(r)
    } catch (err) { if (ask === emailAsk) toast(err.message, true) }
  }, 350)
}
document.addEventListener('input', e => {
  if (!$('#em-frame') || !e.target.closest('.email-grid')) return
  const box = e.target.closest('[data-email]')
  if (box) $('#em-template').value = box.dataset.email
  emailPreview()
})

function channelsEditor(t) {
  const ch = t.draft.channels ?? {}
  return `<div class="stack">${editBar(t, 'channels', { title: 'Canais de atendimento', cancelHref: `#/t/${t.slug}/tema`, save: { act: 'save-channels' } })}
    <div class="card stack"><h2>Canais</h2>
      <label class="check"><input type="checkbox" id="ch-web" ${ch.web?.enabled !== false ? 'checked' : ''}> Chat no site <a href="/c/${esc(t.slug)}" target="_blank">/c/${esc(t.slug)}</a></label>
      <label class="check"><input type="checkbox" id="ch-wa" ${ch.whatsapp?.enabled ? 'checked' : ''}> WhatsApp</label>
      <div class="sub">Webhook: <code>${esc(location.origin)}/press/channels/whatsapp/${esc(t.slug)}</code></div>
      <label class="field">Mensagem de erro<textarea id="ch-error">${esc(ch.web?.error_message ?? ch.whatsapp?.error_message ?? '')}</textarea></label>
</div></div>`
}

async function agentsOverview(t) {
  const view = await api('GET', `/tenants/${t.id}/agents`)
  const bySlug = new Map(view.agents.map(v => [v.slug, v]))
  const edit = can('agents.edit')
  const tools = availableTools(t)
  const agents = t.draft.agents ?? []
  const tile = a => {
    const v = bySlug.get(a.slug)
    const toolCount = (a.tools ?? tools.map(x => x.name)).length
    return `<div class="card click agent-tile kind-${v.kind}" data-go="${agentPath(t, a.slug)}">
      <div class="row" style="flex-wrap:nowrap">${avatarHtml(a, 'md')}<div style="min-width:0;flex:1"><h3 class="ellipsis">${nt(a.name)}</h3><div class="sub ellipsis">${esc(a.slug)}</div></div></div>
      <div class="row" style="gap:6px">${kindPill(v.kind, view.againstVersion)}${v.kind !== 'same' ? (v.tested.runs ? `<span class="pill ok">testado ${num(v.tested.runs)}×</span>` : '<span class="pill warn">não testado</span>') : ''}</div>
      ${v.kind === 'changed' ? `<div class="tile-changes">mudou: ${esc(fieldsOf(v.changes))}</div>` : ''}
      <p class="tile-desc">${a.internal ? '<span class="pill">só no quadro</span> ' : ''}${a.description ? esc(a.description) : (a.internal ? '' : '<span style="color:var(--warn)">Sem "quando usar": o roteador não sabe quando escolher este agente.</span>')}</p>
      <div class="tile-caps"><span class="pill">${tierLabel(a)}${a.model ? ` · ${esc(a.model)}` : ''}</span><span class="pill">${toolCount} ferramenta(s)</span><span class="pill">${a.sources && !a.sources.includes('*') ? `${a.sources.length} fonte(s)` : 'todas as fontes'}</span></div>
      <div class="tile-foot">${healthHtml(v.live)}</div>
      <div class="row tile-actions">${can('playground.use') ? `<button class="sm" data-act="agent-test" data-slug="${esc(a.slug)}">Testar</button>` : ''}${edit ? (locked ? '<button class="sm" disabled title="Aguardando aprovação: a edição volta quando a revisão terminar">Em aprovação</button>' : `<a class="btn sm" href="${agentPath(t, a.slug, 'editar')}">Editar</a>`) : ''}<span class="spacer"></span><span class="sub">abrir →</span></div>
    </div>`
  }
  const removed = r => `<div class="card agent-tile kind-removed">
      <div class="row" style="flex-wrap:nowrap">${avatarHtml(r.agent, 'md')}<div style="min-width:0;flex:1"><h3 class="ellipsis">${nt(r.agent.name)}</h3><div class="sub">${esc(r.slug)}</div></div></div>
      <div>${kindPill('removed')}</div>
      <p class="tile-desc">Removido do rascunho. Continua atendendo os clientes até a publicação.</p>
      ${edit ? `<div class="row tile-actions"><button class="sm" data-act="agent-restore" data-slug="${esc(r.slug)}" data-v="${view.againstVersion}">Trazer de volta da v${view.againstVersion}</button></div>` : ''}</div>`
  const personaChanged = view.sharedChanged.includes('persona')
  const locked = t.sections?.agents?.branch?.status === 'review'
  return `<div class="stack">
    ${releaseBar(t, 'agents')}
    <div class="card persona-card"><div class="row"><h2>Personalidade geral</h2><span class="sub">vale para os ${agents.length} agentes</span>${personaChanged ? '<span class="pill dot warn">alterada</span>' : ''}<span class="spacer"></span>
      ${edit ? (locked ? '<button class="sm" disabled title="Aguardando aprovação: a edição volta quando a revisão terminar">Em aprovação</button>' : `<a class="btn sm" href="${agentPath(t, '~personalidade')}">Editar</a>`) : ''}</div>
      <div class="persona-preview">${t.draft.persona ? esc(t.draft.persona) : '<span class="sub">Sem personalidade geral.</span>'}</div></div>
    <div class="row"><h2>Equipe · ${agents.length}</h2></div>
    <div class="agent-grid">${agents.map(tile).join('')}${view.removed.map(removed).join('')}
      ${edit && !locked ? `<a class="card agent-tile add" href="${agentPath(t, '~novo')}"><span class="plus">+</span><b>Novo agente</b></a>` : ''}</div>
  </div>`
}

/** An agent as text, for reading: never a disabled form. */
function agentReadHtml(a, tools) {
  const toolList = a.tools ?? tools.map(x => x.name)
  const src = !a.sources || a.sources.includes('*') ? null : a.sources
  const srcLabel = id => state.kbSources?.find(s => s.id === id)?.label ?? id
  const model = a.model ? (availableModels().find(m => m.id === a.model)?.label ?? a.model) : 'automático'
  return `<dl class="read">
    <dt>Quando usar</dt><dd>${a.description ? `<div class="quote">${nt(a.description)}</div>` : '<span class="sub">Vazio: o roteador não consegue escolher este agente por palavras.</span>'}</dd>
    <dt>Instruções</dt><dd>${a.instructions ? `<pre class="read-text">${esc(a.instructions)}</pre>` : '<span class="sub">Sem instruções próprias.</span>'}</dd>
    <dt>Modelo</dt><dd>${esc(model)} · nível ${tierLabel(a)} · até ${esc(a.max_steps ?? 4)} passos por mensagem${a.failover === false ? ' · sem troca se este modelo falhar' : ''}</dd>
    <dt>Ferramentas</dt><dd><div class="checks">${toolList.map(n => `<span class="pill"><code>${esc(n)}</code></span>`).join('') || '<span class="sub">nenhuma</span>'}</div>${a.tools ? '' : '<div class="sub" style="margin-top:4px">Todas as ligadas, inclusive as que forem ligadas depois.</div>'}</dd>
    <dt>Conhecimento</dt><dd>${src ? `<div class="checks">${src.map(s => `<span class="pill">${esc(srcLabel(s))}</span>`).join('')}</div>` : 'Todas as fontes, inclusive as criadas depois.'}</dd>
    <dt>No chat</dt><dd>${a.internal ? 'Não aparece no chat nem recebe transferência. Só roda quando um card do quadro está atribuído a ele.' : `<div class="chat-preview">${avatarHtml(a)}<div><b>${esc(a.theme?.display_name || a.name)}</b><div class="msg assistant">Olá! Como posso ajudar?</div></div></div>`}</dd>
  </dl>`
}

const VERSION_KIND = { created: 'criado', added: 'adicionado', changed: 'alterado', removed: 'removido', same: 'sem mudanças neste agente' }

function agentTimeline(t, slug, hist, limit = Infinity) {
  const edit = can('agents.edit')
  const d = hist.draft
  const head = d.kind === 'same' ? '' : `<div class="tl-item draft"><span class="tl-dot"></span><div class="tl-body">
      <div class="row" style="gap:6px"><b>${state.tenant?.sections?.agents?.branch?.status === 'review' ? 'Em aprovação' : 'Rascunho'}</b>${kindPill(d.kind)}</div>
      <div class="sub">${d.kind === 'changed' ? `mudou: ${esc(fieldsOf(d.changes))}` : d.kind === 'new' ? 'ainda não foi para nenhuma versão' : 'será removido na próxima versão'}</div></div></div>`
  const items = hist.versions.slice(0, limit).map(v => `<div class="tl-item ${v.kind === 'same' ? 'muted' : ''}"><span class="tl-dot ${v.stage ? `stage-${v.stage}` : ''}"></span><div class="tl-body">
      <div class="row" style="gap:6px"><b>v${v.version}</b>${v.stage ? stagePill(v.stage) : ''}${v.status !== 'approved' || !v.stage ? statusPill(v.status) : ''}<span class="sub">${when(v.at)}${v.by ? ` · ${esc(v.by)}` : ''}</span></div>
      <div class="sub">${VERSION_KIND[v.kind]}${v.changes.length ? `: ${esc(fieldsOf(v.changes))}` : ''}${v.shared.length ? ' · <span title="mudanças que valem para todos os agentes">personalidade/regras gerais mudaram</span>' : ''}</div>
      ${v.note || v.summary ? `<div class="tl-note">${esc(v.note || v.summary.split('\n')[0])}</div>` : ''}
      ${v.agent ? `<div class="row tl-actions"><button class="sm ghost" data-act="agent-version" data-slug="${esc(slug)}" data-v="${v.version}">Ver</button>
        ${can('playground.use') ? `<button class="sm ghost" data-act="agent-test" data-slug="${esc(slug)}" data-v="${v.version}">Testar esta versão</button>` : ''}
        ${edit && v.kind !== 'same' ? `<button class="sm ghost" data-act="agent-restore" data-slug="${esc(slug)}" data-v="${v.version}">Restaurar no rascunho</button>` : ''}</div>` : ''}
    </div></div>`).join('')
  const more = hist.versions.length > limit ? `<a class="sub" href="#" data-act="agent-history" data-slug="${esc(slug)}">ver as ${hist.versions.length} versões →</a>` : ''
  return `<div class="timeline">${head}${items || '<div class="sub">Ainda não está em nenhuma versão.</div>'}</div>${more}`
}

async function agentDetail(t, slug) {
  const [view, hist] = await Promise.all([api('GET', `/tenants/${t.id}/agents`), api('GET', `/tenants/${t.id}/agents/${encodeURIComponent(slug)}/history`), loadKbSources(t)])
  state.agentHist = hist
  const tools = availableTools(t)
  const draft = (t.draft.agents ?? []).find(x => x.slug === slug)
  const a = draft ?? view.removed.find(r => r.slug === slug)?.agent ?? hist.versions.find(v => v.agent)?.agent
  if (!a) return `<div class="empty">Agente <code>${esc(slug)}</code> não existe neste cliente. <a href="${agentPath(t)}">Voltar para Agentes</a></div>`
  const v = view.agents.find(x => x.slug === slug) ?? view.removed.find(r => r.slug === slug) ?? { kind: 'removed', changes: [], live: null, tested: { runs: 0 } }
  const liveIn = hist.versions.filter(x => x.stage && x.agent)
  const locked = t.sections?.agents?.branch?.status === 'review'
  return `<div class="crumbs"><a href="${agentPath(t)}">Agentes</a><span>/</span><b>${nt(a.name)}</b></div>
    ${releaseBar(t, 'agents', { editHref: can('agents.edit') && draft && !locked ? agentPath(t, slug, 'editar') : '' })}
    <div class="card agent-hero">${avatarHtml(a, 'lg')}<div style="min-width:0;flex:1">
        <div class="row" style="gap:8px"><h1>${nt(a.name)}</h1>${kindPill(v.kind, view.againstVersion)}</div>
        <div class="sub row" style="gap:6px"><code>${esc(a.slug)}</code>${liveIn.length ? ` · no ar em ${liveIn.map(x => `${stagePill(x.stage, t.release.rollout[x.stage])} v${x.version}`).join(' ')}` : ''}</div></div>
      <div class="row">${can('playground.use') && draft ? `<button data-act="agent-test" data-slug="${esc(slug)}">Testar</button>` : ''}
        ${can('agents.edit') && !draft && view.againstVersion ? `<button class="primary" data-act="agent-restore" data-slug="${esc(slug)}" data-v="${view.againstVersion}">Trazer de volta</button>` : ''}</div></div>
    <div class="detail-layout">
      <div class="stack">
        ${v.kind === 'changed' ? `<div class="card stack changes-card"><div class="row"><h2>No rascunho</h2><span class="sub">contra a v${view.againstVersion}</span></div>${diffHtml(v.changes, fieldLabel)}</div>` : ''}
        <div class="card stack"><h2>Configuração</h2>${agentReadHtml(a, tools)}</div>
      </div>
      <aside class="stack">
        <div class="card stack"><h2>Saúde · 30 dias</h2>${healthHtml(v.live)}${v.tested?.runs ? `<div class="sub">Teste: ${num(v.tested.runs)} mensagem(ns), ${v.tested.errors} com erro.</div>` : ''}</div>
        <div class="card stack"><div class="row"><h2>Versões</h2><span class="spacer"></span><a class="sub" href="#/t/${esc(t.slug)}/versoes">todas →</a></div>
          <div id="agent-tl">${agentTimeline(t, slug, hist, 6)}</div></div>
      </aside>
    </div>`
}

// ── edit mode ──────────────────────────────────────────────────────────────
// Each [data-field] is remembered as it was when editing began; the result is
// built from the changed fields only, so a field nobody touched is written back
// exactly as it was (no default creeping in, no "random" version).
const FIELD_VALUE = {
  failover: el => el.querySelector('[data-f]').checked,
  internal: el => el.querySelector('[data-f]').checked,
  'theme.color': el => (el.querySelector('[data-th-own-color]').checked ? el.querySelector('[data-th-color]').value : ''),
  tools: el => [...el.querySelectorAll('[data-tool]')].filter(x => x.checked).map(x => x.dataset.tool),
  sources: el => {
    const boxes = [...el.querySelectorAll('[data-src]')]
    const picked = boxes.filter(x => x.checked).map(x => x.dataset.src)
    return picked.length === boxes.length ? null : picked
  },
}
const fieldValue = el => (FIELD_VALUE[el.dataset.field] ?? (x => x.querySelector('[data-f]').value.trim()))(el)

function applyField(a, name, v) {
  if (name.startsWith('theme.')) {
    const k = name.slice(6)
    a.theme = { ...(a.theme ?? {}) }
    if (v) a.theme[k] = v
    else delete a.theme[k]
    if (!Object.keys(a.theme).length) delete a.theme
  } else if (name === 'sources' && v === null) delete a.sources
  else if (name === 'model' && !v) delete a.model
  else if (name === 'failover') { if (v) delete a.failover; else a.failover = false }
  else if (name === 'internal') { if (v) a.internal = true; else delete a.internal }
  else if (name === 'max_steps') a.max_steps = Number(v) || 4
  else a[name] = v
}

function mountEditor(root, onChange) {
  const fields = [...root.querySelectorAll('[data-field]')]
  const snap = new Map(fields.map(el => [el, {
    value: JSON.stringify(fieldValue(el)),
    controls: [...el.querySelectorAll('input, select, textarea')].map(c => [c, c.type === 'checkbox' ? c.checked : c.value]),
  }]))
  const dirty = () => fields.filter(el => JSON.stringify(fieldValue(el)) !== snap.get(el).value)
  const sync = () => {
    const d = new Set(dirty())
    for (const el of fields) el.classList.toggle('dirty', d.has(el))
    onChange([...d].map(el => el.dataset.field))
  }
  root.addEventListener('input', sync)
  root.addEventListener('change', sync)
  root.addEventListener('click', e => {
    const u = e.target.closest('[data-undo]')
    if (!u) return
    for (const [c, v] of snap.get(u.closest('[data-field]')).controls) { if (c.type === 'checkbox') c.checked = v; else c.value = v }
    sync()
  })
  sync()
  return { dirty: () => dirty().map(el => el.dataset.field), value: name => fieldValue(fields.find(el => el.dataset.field === name)) }
}

const efield = (name, label, control, { help = '', style = '' } = {}) => `<div class="field efield" data-field="${name}" style="${style}">
  <div class="efield-head"><span>${label}</span><span class="efield-mark">alterado</span><button type="button" class="ghost sm efield-undo" data-undo title="voltar ao valor de quando a edição começou">desfazer</button></div>
  ${help ? `<span class="help">${help}</span>` : ''}${control}</div>`

function agentForm(a, tools) {
  const selected = new Set(a.tools ?? tools.map(x => x.name))
  // Tools and sources the agent holds but that are not available now stay listed, so saving never drops them silently.
  const extraTools = (a.tools ?? []).filter(n => !tools.some(x => x.name === n))
  const sources = [...(state.kbSources ?? []), ...(a.sources ?? []).filter(s => s !== '*' && !state.kbSources?.some(x => x.id === s)).map(s => ({ id: s, label: `${s} (não encontrada)` }))]
  const models = availableModels()
  const known = models.some(m => m.id === a.model)
  return `<section class="edit-section"><h3>Identidade</h3>
    <div class="row" style="align-items:flex-start">
      ${efield('name', 'Nome', `<input data-f="name" value="${esc(a.name)}" required>`, { style: 'flex:1' })}
      ${efield('slug', 'Identificador', `<input data-f="slug" value="${esc(a.slug)}" required>`, { style: 'width:220px', help: 'minúsculas, números e hífen' })}
    </div>
    <div class="row" style="align-items:flex-start">
      ${efield('theme.display_name', 'Nome no chat', `<input data-f="theme.display_name" maxlength="60" value="${esc(a.theme?.display_name)}" placeholder="${esc(a.name)}">`, { style: 'flex:1', help: 'Como o visitante vê este agente. Vazio usa o nome.' })}
      ${efield('theme.avatar', 'Avatar', `<input data-f="theme.avatar" value="${esc(a.theme?.avatar)}" placeholder="🙂">`, { style: 'width:200px', help: 'emoji, iniciais ou imagem https' })}
      ${efield('theme.color', 'Cor', `<div class="row" style="flex-wrap:nowrap"><input type="color" data-th-color value="${esc(a.theme?.color ?? state.tenant?.draft?.theme?.accent ?? '#2f5bea')}"><label class="check"><input type="checkbox" data-th-own-color ${a.theme?.color ? 'checked' : ''}> cor própria</label></div>`, { style: 'width:220px', help: 'sem cor própria usa a do cliente' })}
    </div></section>
  <section class="edit-section"><h3>Roteamento e comportamento</h3>
    ${efield('description', 'Quando usar este agente', `<textarea data-f="description">${esc(a.description)}</textarea>`, { help: 'O roteador usa estas palavras para escolher o agente sem gastar modelo. Seja específico.' })}
    ${efield('internal', 'Onde trabalha', `<label class="check"><input type="checkbox" data-f="internal" ${a.internal ? 'checked' : ''}> só no quadro, sem atender o chat</label>`, { help: 'Não entra no roteamento, no widget nem na transferência. O quadro chama este agente pelo identificador.' })}
    ${efield('instructions', 'Instruções', `<textarea class="tall" data-f="instructions">${esc(a.instructions)}</textarea>`, { help: 'Passo a passo do que este agente faz e não faz.' })}
  </section>
  <section class="edit-section"><h3>Modelo e capacidades</h3>
    <div class="row" style="align-items:flex-start">
      ${efield('tier', 'Nível', `<select data-f="tier"><option value="small" ${a.tier !== 'large' ? 'selected' : ''}>econômico (rápido)</option><option value="large" ${a.tier === 'large' ? 'selected' : ''}>avançado (mais caro)</option></select>`, { style: 'width:220px' })}
      ${efield('model', 'Modelo', `<select data-f="model"><option value="">automático (pelo nível)</option>${models.map(m => `<option value="${esc(m.id)}" ${m.id === a.model ? 'selected' : ''}>${esc(m.label)} · ${esc(m.provider)}</option>`).join('')}${a.model && !known ? `<option value="${esc(a.model)}" selected>${esc(a.model)} (sem chave)</option>` : ''}</select>`, { style: 'flex:1' })}
      ${efield('max_steps', 'Passos máximos', `<input type="number" min="1" max="10" data-f="max_steps" value="${esc(a.max_steps ?? 4)}">`, { style: 'width:170px' })}
    </div>
    ${efield('failover', 'Troca de modelo', `<label class="check"><input type="checkbox" data-f="failover" ${a.failover === false ? '' : 'checked'}> se este modelo falhar, tentar o próximo da faixa</label>`, { help: 'Desligado, o agente fica no modelo escolhido. Os outros modelos continuam disponíveis para os demais agentes.' })}
    ${efield('tools', 'Ferramentas', `<div class="checks">${tools.map(x => `<label class="check" title="${esc(x.plugin)}"><input type="checkbox" data-tool="${esc(x.name)}" ${selected.has(x.name) ? 'checked' : ''}> <code>${esc(x.name)}</code></label>`).join('')}${extraTools.map(n => `<label class="check" title="plugin desligado"><input type="checkbox" data-tool="${esc(n)}" checked> <code>${esc(n)}</code> <span class="sub">indisponível</span></label>`).join('') || (tools.length ? '' : '<span class="sub">Ligue plugins para dar ferramentas.</span>')}</div>`)}
    ${sources.length ? efield('sources', 'Fontes de conhecimento', `<div class="checks">${sources.map(s => `<label class="check"><input type="checkbox" data-src="${esc(s.id)}" ${!a.sources || a.sources.includes('*') || a.sources.includes(s.id) ? 'checked' : ''}> ${esc(s.label)}</label>`).join('')}</div>`, { help: 'Onde <code>knowledge_search</code> busca para este agente. Tudo marcado = todas, inclusive as criadas depois.' }) : ''}
  </section>`
}

/**
 * The edit screen shared by an agent and the shared persona: a sticky bar that
 * says what is being edited and from which draft, a live list of what changed,
 * and a save that first shows the diff.
 */
function editorView(t, { title, plainTitle, crumbs, formHtml, aside = '', before, build, apply, exit, isNew = false }) {
  const baseRevision = t.sections?.agents?.branch?.revision
  const html = `<div class="crumbs">${crumbs}</div>
    ${editBar(t, 'agents', { title: plainTitle ?? title, cancelAct: 'edit-cancel', save: { act: 'edit-save', label: 'Salvar rascunho…' }, isNew }).replace('data-edit-bar', 'data-edit-bar data-tracked="agents"')}
    <div class="detail-layout">
      <form class="card stack editor" id="editor" onsubmit="return false">${formHtml}</form>
      <aside class="stack">
        <div class="card stack"><h2>Nesta edição</h2><div id="edit-changes"><span class="sub">Nenhum campo alterado ainda.</span></div></div>
        ${aside}
      </aside>
    </div>`
  const mount = root => {
    const form = root.querySelector('#editor')
    const ed = mountEditor(form, names => {
      root.querySelector('#edit-count').textContent = isNew ? 'agente novo' : names.length === 1 ? '1 alteração não salva' : names.length ? `${names.length} alterações não salvas` : 'nenhuma alteração'
      root.querySelector('#edit-count').classList.toggle('on', isNew || names.length > 0)
      root.querySelector('#edit-save').disabled = !isNew && !names.length
      root.querySelector('#edit-changes').innerHTML = names.length ? `<ul class="change-list">${names.map(n => `<li>${esc(fieldLabel(n))}</li>`).join('')}</ul>` : '<span class="sub">Nenhum campo alterado ainda.</span>'
      document.querySelectorAll('[data-act="branch-publish"]').forEach(b => { b.disabled = names.length > 0 || isNew; b.title = names.length || isNew ? 'Salve antes de publicar' : '' })
    })
    state.edit = {
      section: 'agents', dirty: () => isNew || ed.dirty().length > 0, exit, before,
      build: () => build(ed),
      save: async note => {
        const after = build(ed)
        const saved = state.edit
        state.edit = null
        try { await saveBranch('agents', s => apply(s, after), 'Rascunho de Agentes salvo. Os clientes ainda não veem.', { baseRevision, note, then: exit(after) }) } catch (err) { state.edit = saved; throw err }
      },
    }
  }
  return { html, mount }
}

function agentEditor(t, slug) {
  if (!can('agents.edit')) return `<div class="notice warn">Você não tem permissão para editar agentes. <a href="${agentPath(t, slug)}">Ver o agente</a></div>`
  const tools = availableTools(t)
  const draft = t.draft.agents ?? []
  const current = slug ? draft.find(a => a.slug === slug) : null
  if (slug && !current) return `<div class="empty">Agente <code>${esc(slug)}</code> não está no rascunho. <a href="${agentPath(t)}">Voltar</a></div>`
  const base = current ?? { slug: `agente-${draft.length + 1}`, name: 'Novo agente', description: '', instructions: '', tier: 'small', tools: ['knowledge_search'], max_steps: 4 }
  const view = loadKbSources(t).then(() => editorView(t, {
    title: current ? `Editando ${esc(current.name)}` : 'Novo agente',
    plainTitle: current ? `Agente ${current.name}` : 'Novo agente',
    isNew: !current,
    crumbs: `<a href="${agentPath(t)}">Agentes</a><span>/</span>${current ? `<a href="${agentPath(t, slug)}">${nt(current.name)}</a><span>/</span>` : ''}<b>${current ? 'Editar' : 'Novo'}</b>`,
    formHtml: agentForm(base, tools),
    aside: current ? `<div class="card stack danger-zone"><h2>Remover agente</h2><div class="sub">Sai do rascunho de Agentes. Continua atendendo até a publicação, e pode voltar pelo histórico.</div><button class="danger" data-act="agent-remove" data-slug="${esc(slug)}">Remover do rascunho…</button></div>` : '',
    before: current,
    build: ed => {
      const out = structuredClone(base)
      for (const name of current ? ed.dirty() : [...new Set([...ed.dirty(), 'name', 'slug'])]) applyField(out, name, ed.value(name))
      return out
    },
    apply: (s, after) => {
      s.agents = s.agents ?? []
      const i = slug ? s.agents.findIndex(a => a.slug === slug) : -1
      if (i >= 0) s.agents[i] = after
      else s.agents.push(after)
    },
    exit: after => agentPath(t, after?.slug ?? slug),
  }))
  return view
}

function personaEditor(t) {
  if (!can('agents.edit')) return `<div class="notice warn">Você não tem permissão para editar a personalidade. <a href="${agentPath(t)}">Voltar</a></div>`
  const persona = t.draft.persona ?? ''
  return editorView(t, {
    title: 'Editando a personalidade geral',
    plainTitle: 'Personalidade geral (vale para todos os agentes)',
    crumbs: `<a href="${agentPath(t)}">Agentes</a><span>/</span><b>Personalidade geral</b>`,
    formHtml: `<section class="edit-section"><h3>Personalidade geral</h3>${efield('persona', 'Texto', `<textarea class="tall" style="min-height:360px" data-f="persona">${esc(persona)}</textarea>`, { help: 'Tom de voz e regras que nunca mudam. Vale para todos os agentes, antes das instruções de cada um.' })}</section>`,
    aside: `<div class="card stack"><h2>Afeta ${(t.draft.agents ?? []).length} agente(s)</h2><div class="checks">${(t.draft.agents ?? []).map(a => `<span class="pill">${nt(a.name)}</span>`).join('')}</div><div class="sub">Teste mais de um agente depois de mudar a personalidade.</div></div>`,
    before: persona,
    build: ed => ed.value('persona'),
    apply: (s, after) => { if (after) s.persona = after; else delete s.persona },
    exit: () => agentPath(t),
  })
}

/** Field-level diff of two plain objects, in the shape diffHtml reads. */
function objDiff(a, b, path = '', out = []) {
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
  if (JSON.stringify(a) === JSON.stringify(b)) return out
  if (a === undefined || a === null || a === '') return out.push({ path, kind: 'added', after: b }), out
  if (b === undefined || b === null || b === '') return out.push({ path, kind: 'removed', before: a }), out
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) objDiff(a[k], b[k], path ? `${path}.${k}` : k, out)
    return out
  }
  if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(v => !isObj(v) && !Array.isArray(v))) {
    return out.push({ path, kind: 'changed', before: a, after: b, added: b.filter(v => !a.includes(v)), removed: a.filter(v => !b.includes(v)) }), out
  }
  const c = { path, kind: 'changed', before: a, after: b }
  if ([a, b].some(s => typeof s === 'string' && (s.length > 120 || s.includes('\n')))) c.lines = lineDiff(a, b)
  return out.push(c), out
}

function lineDiff(a, b) {
  const x = String(a ?? '').split('\n')
  const y = String(b ?? '').split('\n')
  if (x.length * y.length > 1_000_000) return undefined
  const dp = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out = []
  let i = 0
  let j = 0
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ op: ' ', text: x[i] }); i++; j++ } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: '-', text: x[i++] })
    else out.push({ op: '+', text: y[j++] })
  }
  while (i < x.length) out.push({ op: '-', text: x[i++] })
  while (j < y.length) out.push({ op: '+', text: y[j++] })
  return out
}

function openSaveReview() {
  const e = state.edit
  const after = e.build()
  const t = state.tenant
  const changes = typeof after === 'string' ? objDiff({ persona: e.before }, { persona: after }) : objDiff(e.before ?? {}, after)
  if (typeof after === 'object' && (!after.name || !after.slug)) return toast('Nome e identificador são obrigatórios.', true)
  modal(`<h2>Salvar rascunho</h2>
    <div class="sub">Fica salvo como rascunho de Agentes; os clientes continuam na versão atual até alguém publicar. ${esc(strategyText(t))}.</div>
    <div class="field">O que muda (${changes.length})${diffHtml(changes, fieldLabel, 'Nenhuma diferença.')}</div>
    <label class="field">Nota da alteração<span class="help">Como uma mensagem de commit: por que mudou. Fica no histórico e entra no resumo da próxima versão.</span><input id="save-note" maxlength="300" placeholder="ex.: respostas de preço mais diretas"></label>
    <div class="row"><span class="spacer"></span><button data-close>Continuar editando</button><button class="primary" id="save-go">Salvar rascunho</button></div>`, (m, close) => {
    m.classList.add('wide')
    m.querySelector('#save-note').focus()
    m.querySelector('#save-go').onclick = async () => {
      try { await e.save(m.querySelector('#save-note').value.trim()); close() } catch (err) { toast(err.message, true) }
    }
  })
}

function openAgentVersion(t, slug, v) {
  const entry = state.agentHist?.versions.find(x => x.version === v)
  if (!entry?.agent) return
  modal(`<div class="row"><h2>${nt(entry.agent.name)} na v${v}</h2>${entry.stage ? stagePill(entry.stage) : ''}${statusPill(entry.status)}<span class="spacer"></span>
      ${can('playground.use') ? `<button class="sm" data-act="agent-test" data-slug="${esc(slug)}" data-v="${v}">Testar esta versão</button>` : ''}
      ${can('agents.edit') ? `<button class="sm" data-act="agent-restore" data-slug="${esc(slug)}" data-v="${v}">Restaurar no rascunho</button>` : ''}</div>
    <div class="sub">${when(entry.at)}${entry.by ? ` · ${esc(entry.by)}` : ''}${entry.note ? ` · ${esc(entry.note)}` : ''}</div>
    ${entry.changes.length ? `<details open><summary>O que mudou neste agente em relação à versão anterior (${entry.changes.length})</summary><div style="margin-top:10px">${diffHtml(entry.changes, fieldLabel)}</div></details>` : `<div class="sub">${VERSION_KIND[entry.kind]}.</div>`}
    ${agentReadHtml(entry.agent, availableTools(t))}
    <div class="row"><span class="spacer"></span><button data-close>Fechar</button></div>`, m => m.classList.add('wide'))
}

async function openAgentRestore(t, slug, v) {
  const hist = state.agentHist?.slug === slug ? state.agentHist : await api('GET', `/tenants/${t.id}/agents/${encodeURIComponent(slug)}/history`)
  const old = hist.versions.find(x => x.version === v)?.agent
  if (!old) return toast(`O agente não existe na v${v}.`, true)
  const now = (t.draft.agents ?? []).find(a => a.slug === slug)
  const changes = objDiff(now ?? {}, old)
  document.querySelector('.modal-back')?.remove()
  modal(`<h2>Restaurar ${nt(old.name)} da v${v}</h2>
    <div class="sub">Entra no rascunho de Agentes. Os clientes não mudam até a publicação.</div>
    <div class="field">O que muda (${changes.length})${diffHtml(changes, fieldLabel, 'O rascunho já é igual à v' + v + '.')}</div>
    <div class="row"><span class="spacer"></span><button data-close>Cancelar</button><button class="primary" id="rs-go" ${changes.length ? '' : 'disabled'}>Restaurar no rascunho</button></div>`, (m, close) => {
    m.classList.add('wide')
    m.querySelector('#rs-go').onclick = async () => {
      try {
        await saveBranch('agents', s => {
          s.agents = s.agents ?? []
          const i = s.agents.findIndex(a => a.slug === slug)
          if (i >= 0) s.agents[i] = old
          else s.agents.push(old)
        }, `${old.name} da v${v} no rascunho.`, { then: agentPath(t, slug) })
        close()
      } catch (err) { toast(err.message, true) }
    }
  })
}

/** One click to the tool's own page and back. Every plugin with a connection gets this, nothing to write per plugin. */
function connectionHtml(p, edit) {
  const c = p.connection
  if (c.connected) return `<div class="row"><span class="pill ok">conectado</span><span class="sub">${esc(c.label)}${c.account ? ` · ${esc(c.account)}` : ''}</span>${edit ? `<button class="ghost sm" data-act="plugin-disconnect" data-id="${esc(p.id)}">Desconectar</button>` : ''}</div>`
  if (!edit) return `<div class="sub">${esc(c.label)} não conectado.</div>`
  if (c.ready) return `<div class="row"><button class="primary" data-act="plugin-connect" data-id="${esc(p.id)}">Conectar ${esc(c.label)}</button></div>`
  return `<div class="row"><button disabled>Conectar ${esc(c.label)}</button><span class="sub">Falta cadastrar o aplicativo OAuth, uma vez para todos os clientes${canGlobal('plugins.global.edit') ? ': <a href="#/g/plugins">abrir Configuração da rede</a>' : '. Peça ao administrador da rede'}.</span></div>`
}

function pluginCard(t, p) {
  const blocked = !p.allowedGlobally
  const toggle = can('plugins.toggle') && !blocked && p.licensed !== false && !p.required && !(p.locked && state.me.user.memberships?.[t.id] !== 'owner' && !state.me.user.globalRole)
  // Mirrors the server: under review, turning on a plugin with tools needs an approver; turning off never does.
  const needsApprover = !p.enabled && p.tools?.length && t.release.requireReview && !can('tenant.release.approve')
  const perms = p.permissions.map(x => ({ storage: 'guardar dados próprios', leads: 'registrar leads', handoff: 'transferir para humano', 'prompt:modify': 'alterar a mensagem antes do modelo', 'answer:modify': 'alterar a resposta' }[x] ?? (x.startsWith('network:') ? `acessar a internet (${x.slice(8) === '*' ? 'qualquer host permitido pela política' : x.slice(8)})` : x)))
  const badges = [
    p.feature ? '<span class="pill accent">Enterprise</span>' : '',
    p.licensed === false ? '<span class="pill warn">requer a edição Enterprise</span>' : '',
    p.required ? '<span class="pill accent">exigido pela rede</span>' : '',
    blocked ? '<span class="pill bad">bloqueado nos limites deste cliente</span>' : '',
    p.locked ? '<span class="pill warn">travado pelo dono</span>' : '',
    p.enabled && p.missingSecrets?.length ? `<span class="pill warn" title="${esc(p.missingSecrets.join(', '))}">precisa configurar</span>` : '',
  ].join('')
  const switchHtml = p.required ? '<span class="sub">sempre ligado</span>'
    : p.enabled ? `<label class="check"><input type="checkbox" data-act="plugin-toggle" checked ${toggle ? '' : 'disabled'}> ligado</label>`
    : needsApprover ? `<button disabled title="Este cliente exige aprovação: ligar um plugin dá ferramentas novas aos agentes na hora. Peça a um aprovador.">Ativar (precisa de aprovador)</button>`
    : `<button class="${toggle ? 'primary' : ''}" data-act="plugin-activate" ${toggle ? '' : 'disabled'}>Ativar</button>`
  // Which agents hold this plugin's tools. An agent without a tool list holds every tool.
  const agents = t.draft.agents ?? []
  const usedBy = p.enabled && p.tools.length && agents.length
    ? `<div class="field">Usado por<span class="help">Quais agentes podem usar as ferramentas deste plugin. Vai para o rascunho.</span><div class="checks">${agents.map(a => `<label class="check"><input type="checkbox" data-act="plugin-agent" data-agent="${esc(a.slug)}" ${!a.tools || p.tools.some(n => a.tools.includes(n)) ? 'checked' : ''} ${can('agents.edit') ? '' : 'disabled'}> ${nt(a.name)}</label>`).join('')}</div></div>` : ''
  const settingsEdit = can('plugins.configure')
  return `<div class="card stack" data-plugin="${esc(p.id)}">
    <div class="row"><h2>${esc(p.name)}</h2><span class="pill">${esc(p.category)}</span>${badges}<span class="spacer"></span>${switchHtml}</div>
    <div class="sub">${esc(p.description)}</div>
    ${p.tools.length ? `<div class="sub">Ferramentas: ${p.tools.map(n => `<code>${esc(n)}</code>`).join(', ')}</div>` : ''}
    ${perms.length ? `<div class="sub">Este plugin pode: ${esc(perms.join('; '))}.</div>` : ''}
    ${usedBy}
    ${p.connection && (p.enabled || p.required) ? connectionHtml(p, settingsEdit) : ''}
    ${p.settingsSchema.length && (p.enabled || p.required) ? `<details><summary>Configurações</summary><form class="stack" data-form="plugin-settings" data-id="${esc(p.id)}" style="margin-top:10px">
      ${p.settingsSchema.map(f => {
        const own = p.settings[f.key] !== undefined && !f.locked
        const tag = f.locked ? '<span class="scope-tag">🔒 definido pela rede</span>' : own ? '<span class="scope-tag">definido aqui</span>' : f.networkValue !== undefined ? '<span class="scope-tag">herdado da rede</span>' : ''
        return settingField(f, f.locked ? p.settings[f.key] ?? f.networkValue : own ? p.settings[f.key] : f.networkValue, settingsEdit && !f.locked, tag)
      }).join('')}
      ${settingsEdit ? '<button class="primary" style="align-self:flex-start">Salvar configurações</button>' : ''}</form></details>` : ''}
  </div>`
}

/** `tag` is trusted HTML (a scope badge) shown next to the label. */
function settingField(f, value, edit, tag = '') {
  const dis = edit ? '' : 'disabled'
  const v = value ?? f.default ?? ''
  const help = f.help ? `<span class="help">${esc(f.help)}</span>` : ''
  const label = `${esc(f.label)} ${tag}`
  if (f.type === 'boolean') return `<label class="check"><input type="checkbox" name="${esc(f.key)}" ${v ? 'checked' : ''} ${dis}> ${label}</label>`
  if (f.type === 'text' || f.type === 'json') return `<label class="field">${label}${help}<textarea name="${esc(f.key)}" ${dis}>${esc(typeof v === 'object' ? JSON.stringify(v, null, 2) : v)}</textarea></label>`
  if (f.type === 'select') return `<label class="field">${label}${help}<select name="${esc(f.key)}" ${dis}>${(f.options ?? []).map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`
  return `<label class="field">${label}${help}<input name="${esc(f.key)}" type="${f.type === 'secret' ? 'password' : f.type === 'number' ? 'number' : 'text'}" value="${esc(v)}" ${dis}></label>`
}

const NETWORK_MODE_LABELS = {
  blocked: ['Bloqueado', 'nenhum cliente vê'],
  available: ['Disponível', 'cada cliente decide se liga'],
  default_on: ['Ligado por padrão', 'clientes novos começam com ele ligado; podem desligar'],
  required: ['Obrigatório', 'ligado em todos os clientes, sem opção de desligar'],
}

const channelName = c => ({ email: '✉ E-mail', web: 'Site', whatsapp: 'WhatsApp' }[c] ?? c)

// ── views: global ──────────────────────────────────────────────────────────
const FEATURE_LABEL = { sso: 'Login único (SSO)', custom_roles: 'Papéis personalizados', audit_export: 'Exportação da auditoria', white_label: 'Sem a marca da plataforma no chat' }
const GLOBAL_VIEWS = {
  async modelos() {
    const c = state.meta?.providers ?? { providers: [], tiers: {} }
    const price = p => (p ? `${money(p.input)} / ${money(p.output)}` : '—')
    const keys = await api('GET', '/global/provider-keys').catch(() => ({ providers: [], editable: false }))
    const keyOf = Object.fromEntries(keys.providers.map(k => [k.env, k]))
    const keyBox = p => {
      const k = keyOf[p.apiKeyEnv]
      if (!p.apiKeyEnv || !k) return ''
      const tail = k.last4 ? ` (final ${esc(k.last4)})` : ''
      if (k.source === 'env') return `<div class="row"><label class="field" style="flex:1">Chave da API<input type="password" value="" placeholder="definida no ambiente${tail}" disabled></label></div>
        <div class="sub">Definida no ambiente: a variável <code>${esc(p.apiKeyEnv)}</code> tem prioridade e só muda lá.</div>`
      if (!keys.editable) return k.source === 'studio' ? `<div class="sub">Chave salva no Studio${tail}.</div>` : ''
      return `<form class="row" data-form="provider-key" data-env="${esc(p.apiKeyEnv)}" style="align-items:flex-end;gap:10px">
        <label class="field" style="flex:1">Chave da API<input name="key" type="password" autocomplete="off" spellcheck="false" placeholder="${k.source === 'studio' ? `salva${tail}; cole outra para trocar` : 'cole a chave aqui'}" required></label>
        <button class="primary">Salvar</button>${k.source === 'studio' ? `<button type="button" class="ghost danger" data-act="provider-key-remove" data-env="${esc(p.apiKeyEnv)}">Remover</button>` : ''}</form>`
    }
    return `<div class="head"><div><h1>Modelos e provedores</h1><div class="sub">${state.meta?.llmMode === 'offline' ? 'Modo offline: nenhum provedor tem chave. As respostas citam a base de conhecimento.' : `Nível econômico: <b>${esc(c.tiers.small ?? '—')}</b> · avançado: <b>${esc(c.tiers.large ?? '—')}</b>`}</div></div></div>
      <div class="notice">Cole abaixo a chave da API do provedor que você vai usar e clique em <b>Salvar</b>: ele liga na hora, sem reiniciar. A chave fica guardada criptografada e nunca volta para a tela. <span class="sub">Usuário avançado: a variável de ambiente do provedor (por exemplo <code>DEEPSEEK_API_KEY</code>) tem prioridade sobre a chave salva aqui. Os provedores são declarados em <code>config/providers.yaml</code>.</span></div>
      <div class="stack" style="margin-top:12px">${c.providers.map(p => `<div class="card stack">
        <div class="row"><h2>${esc(p.label)}</h2><span class="pill ${p.available ? 'accent' : 'warn'}">${p.available ? 'ligado' : 'sem chave'}</span><span class="spacer"></span>${p.apiKeyEnv ? `<code>${esc(p.apiKeyEnv)}</code>` : ''}</div>
        ${p.baseURL ? `<div class="sub">${esc(p.baseURL)}</div>` : ''}
        ${keyBox(p)}
        <table><tr><th>id</th><th>modelo</th><th class="num">US$ / 1M tokens (entrada / saída)</th></tr>${p.models.map(m => `<tr><td><code>${esc(m.id)}</code></td><td>${esc(m.label)}</td><td class="num">${price(m.price)}</td></tr>`).join('')}</table>
      </div>`).join('')}</div>`
  },

  async uso() {
    const u = await api('GET', '/global/usage')
    return `<div class="head"><div><h1>Uso e custo</h1><div class="sub">Mês corrente, todos os clientes</div></div></div>
      <div class="card" style="padding:0"><table><tr><th>cliente</th><th class="num">mensagens</th><th class="num">chamadas de modelo</th><th class="num">tokens entrada</th><th class="num">do cache</th><th class="num">saída</th><th class="num">custo</th><th class="num">tempo médio</th></tr>
      ${u.tenants.map(t => `<tr><td><a href="#/t/${esc(t.slug)}/execucoes">${nt(t.name)}</a></td><td class="num">${num(t.runs)}</td><td class="num">${num(t.llm_calls)}</td><td class="num">${num(t.input_tokens)}</td><td class="num">${num(t.cached_tokens)}</td><td class="num">${num(t.output_tokens)}</td><td class="num">${money(t.cost_usd)}</td><td class="num">${ms(t.avg_latency_ms)}</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td class="num"><b>${num(u.total.runs)}</b></td><td class="num">${num(u.total.llm_calls)}</td><td class="num">${num(u.total.input_tokens)}</td><td class="num">${num(u.total.cached_tokens)}</td><td class="num">${num(u.total.output_tokens)}</td><td class="num"><b>${money(u.total.cost_usd)}</b></td><td class="num">${ms(u.total.avg_latency_ms)}</td></tr></table></div>
      <p class="sub" style="margin-top:10px">Preços por 1M tokens usados no cálculo: ${Object.entries(state.meta.pricing).map(([m, p]) => `${esc(m)} ${p.input}/${p.cachedInput}/${p.output}`).join(' · ')} (entrada/cache/saída, US$). Confira na página de preços do provedor.</p>`
  },

  async plugins() {
    const list = await api('GET', '/global/plugins')
    const edit = canGlobal('plugins.global.edit')
    const card = p => {
      const lockable = f => f.type !== 'secret' && f.scope !== 'global'
      return `<div class="card stack" data-gplugin="${esc(p.id)}">
        <div class="row"><h2>${esc(p.name)}</h2><span class="pill">${esc(p.id)}@${esc(p.version)}</span>${p.feature ? '<span class="pill accent">Enterprise</span>' : ''}<span class="spacer"></span>
          ${p.networkOnly ? '<span class="pill">só da rede</span>' : `<span class="sub">ligado em ${p.usage.enabled} de ${p.usage.total} clientes</span>
          <select data-act="gplugin-mode" style="width:auto" ${edit && p.licensed !== false ? '' : 'disabled'} title="${esc(NETWORK_MODE_LABELS[p.mode][1])}">${Object.entries(NETWORK_MODE_LABELS).map(([k, [l]]) => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`}</div>
        <div class="sub">${esc(p.description)}</div>
        ${p.licensed === false ? '<div class="notice warn">requer a edição Enterprise</div>' : ''}
        ${p.networkOnly ? '' : `<div class="sub"><b>${esc(NETWORK_MODE_LABELS[p.mode][0])}:</b> ${esc(NETWORK_MODE_LABELS[p.mode][1])}.</div>`}
        <div class="sub"><span>Ferramentas: ${p.tools.map(n => `<code>${esc(n)}</code>`).join(', ') || '—'}</span> · <span>Permissões: ${p.permissions.map(n => `<code>${esc(n)}</code>`).join(', ') || tr('nenhuma')}</span></div>
        ${p.connection && edit ? `<div class="notice${p.connection.ready ? '' : ' warn'}">${p.connection.ready ? `Aplicativo OAuth cadastrado: cada cliente conecta ${esc(p.connection.label)} com um clique.` : `Para ligar o botão <b>Conectar ${esc(p.connection.label)}</b>, crie uma vez um aplicativo OAuth${p.connection.setupUrl ? ` <a href="${esc(p.connection.setupUrl)}" target="_blank" rel="noopener">nesta página</a>` : ''} e guarde o client ID e o secret abaixo. Vale para todos os plugins de <b>${esc(p.connection.provider)}</b>.`}<br>URL de redirecionamento: <code>${esc(p.connection.redirectUri)}</code></div>` : ''}
        ${p.settings.length && edit ? `<details><summary>Configuração da rede</summary><form class="stack" data-form="gplugin-settings" data-id="${esc(p.id)}" style="margin-top:10px">
          <div class="sub">O valor daqui é o padrão de todos os clientes. Marque <b>travar</b> para que nenhum cliente possa mudar.</div>
          ${p.settings.map(f => `<div class="row" style="align-items:flex-end;gap:12px"><div style="flex:1">${settingField(f, p.global.settings[f.key], true, f.scope === 'global' ? '<span class="scope-tag">só da rede</span>' : '')}</div>
            ${lockable(f) ? `<label class="check" style="padding-bottom:8px"><input type="checkbox" data-lock="${esc(f.key)}" ${p.locked.includes(f.key) ? 'checked' : ''}> travar</label>` : ''}</div>`).join('')}
          <button class="primary" style="align-self:flex-start">Salvar</button></form></details>` : ''}
      </div>`
    }
    const forClients = list.filter(p => !p.networkOnly)
    const networkOnly = list.filter(p => p.networkOnly)
    return `<div class="head"><div><h1>Plugins</h1><div class="sub">Um estado por plugin decide o que cada cliente pode fazer. Mudar o padrão não altera clientes que já existem: eles mantêm o que têm.</div></div></div>
      <div class="stack">${forClients.map(card).join('')}
      ${networkOnly.length ? `<div class="plugin-section"><h3>Da rede (não aparecem nos clientes)</h3>${networkOnly.map(card).join('')}</div>` : ''}</div>`
  },

  async regras() {
    const { rules } = await api('GET', '/global/rules')
    const edit = canGlobal('policy.global.edit')
    return `<div class="head"><div><h1>Regras da rede</h1><div class="sub">Obrigatórias para todos os agentes de todos os clientes. Cada cliente vê estas regras e pode acrescentar as suas, nunca remover.</div></div></div>
      <div class="cols-2"><form class="card stack" data-form="grules">
        <label class="field">Uma regra por linha<textarea name="rules" class="tall" ${edit ? '' : 'disabled'} placeholder="Nunca peça senhas, CPF ou dados de cartão.\nNão dê conselho médico, jurídico ou financeiro.">${esc(rules.join('\n'))}</textarea></label>
        ${edit ? '<button class="primary" style="align-self:flex-start">Salvar para todos os clientes</button>' : ''}</form>
        <div class="card stack"><h2>Ordem no prompt</h2><ol class="sub" style="margin:0;padding-left:18px;line-height:1.9">
          <li>Persona e instruções do agente</li><li><b>Regras da rede</b> (esta página)</li><li>Regras do cliente (aba Regras de cada cliente)</li><li>Regras de segurança da plataforma (fixas)</li></ol>
          <div class="sub">Salvar aqui vale a partir da próxima conversa de cada cliente.</div></div></div>`
  },

  async politica() {
    const g = await api('GET', '/global/policy')
    const edit = canGlobal('policy.global.edit')
    const dis = edit ? '' : 'disabled'
    return `<div class="head"><div><h1>Limites da rede</h1><div class="sub">Tetos para todos os clientes. Cada cliente pode ser mais restrito, nunca mais solto. Para bloquear um plugin, use Plugins.</div></div></div>
      <form class="card stack" data-form="gpolicy" style="max-width:720px">
        <label class="field">Modelos permitidos<span class="help">Separados por vírgula.</span><input name="allowedModels" value="${esc(g.allowedModels.join(', '))}" ${dis}></label>
        <div class="row"><label class="field" style="flex:1">Modelo econômico<input name="tier_small" value="${esc(g.tiers.small)}" ${dis}></label><label class="field" style="flex:1">Modelo avançado<input name="tier_large" value="${esc(g.tiers.large)}" ${dis}></label></div>
        <div class="row"><label class="field" style="flex:1">Teto de orçamento por cliente (US$/mês)<input name="maxMonthlyBudgetUsd" type="number" value="${esc(g.maxMonthlyBudgetUsd)}" ${dis}></label>
          <label class="field" style="flex:1">Orçamento padrão (US$/mês)<input name="defaultMonthlyBudgetUsd" type="number" value="${esc(g.defaultMonthlyBudgetUsd)}" ${dis}></label>
          <label class="field" style="flex:1">Passos máx. por mensagem<input name="maxStepsPerTurn" type="number" value="${esc(g.maxStepsPerTurn)}" ${dis}></label></div>
        <label class="field">Esforço de raciocínio padrão<select name="reasoningEffort" ${dis}>${['off', 'low', 'high'].map(v => `<option ${g.reasoningEffort === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="field">Ferramentas proibidas<span class="help">Vírgula; <code>prefixo*</code> funciona.</span><input name="deniedTools" value="${esc(g.deniedTools.join(', '))}" ${dis}></label>
        <label class="field">Hosts permitidos para integrações (vazio = qualquer público)<input name="egressAllowlist" value="${esc(g.egressAllowlist.join(', '))}" ${dis}></label>
        <label class="check"><input type="checkbox" name="allowPrivateUrls" ${g.allowPrivateUrls ? 'checked' : ''} ${dis}> Permitir URLs privadas (localhost, rede interna) — só para demonstração</label>
        <div class="field">Versões<span class="help">Teto da rede. Um cliente pode revisar mais e entregar para menos gente, nunca o contrário.</span>
          <label class="check"><input type="checkbox" name="requireReleaseReview" ${g.requireReleaseReview ? 'checked' : ''} ${dis}> Exigir revisão em todos os clientes</label>
          <label class="check"><input type="checkbox" name="allowSelfApproval" ${g.allowSelfApproval !== false ? 'checked' : ''} ${dis}> Clientes podem deixar o autor aprovar a própria versão</label>
          <label class="field">Modo padrão de versionamento<span class="help">Cada cliente pode trocar em Política.</span><select name="releaseMode" ${dis}><option value="simple" ${g.releaseMode !== 'advanced' ? 'selected' : ''}>Simples — tudo vai junto</option><option value="advanced" ${g.releaseMode === 'advanced' ? 'selected' : ''}>Avançado — escolher partes por versão</option></select></label>
          <label class="field">Entrega automática máxima<select name="releaseTrack" ${dis}>${[['stable', 'Estável — todos'], ['beta', 'Beta'], ['alpha', 'Alfa']].map(([v, l]) => `<option value="${v}" ${(g.releaseTrack ?? 'stable') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Fatia máxima (%)<input name="releasePercent" type="number" min="1" max="100" value="${esc(g.releasePercent ?? 100)}" ${dis}></label></div>
        ${edit ? '<button class="primary" style="align-self:flex-start">Salvar limites da rede</button>' : ''}</form>`
  },

  async licenca() {
    const l = await api('GET', '/global/license')
    const edit = canGlobal('policy.global.edit')
    const meter = (text, used, cap) => `<div class="card stat"><span class="k">${text}</span>${cap == null ? '' : budgetBar(used, cap)}</div>`
    const capText = cap => (cap == null ? 'sem limite' : String(cap))
    const c = l.checkin ?? { enabled: false, mode: 'off' }
    state.update = c.updateAvailable ? c : null
    const stateText = c.mode === 'print' ? 'só mostra no registro, não envia' : c.enabled ? 'ligado' : 'desligado'
    return `<div class="head"><div><h1>Licença e edição</h1>${l.edition === 'community' ? '<div class="sub">Sem chave, esta instalação roda como Community.</div>' : l.licensee ? `<div class="sub">Edição ${esc(l.label)}, licenciada para ${esc(l.licensee)}.</div>` : `<div class="sub">Edição ${esc(l.label)}.</div>`}</div></div>
      <div class="cols-2"><div class="card stack"><h2>${esc(l.label)}</h2>
        ${l.licensee ? `<div class="sub">${esc(`Licenciado: ${l.licensee}`)}</div>` : ''}
        ${l.expires ? `<div class="sub">${esc(`Validade: ${l.expires}`)}${l.grace ? ' <span class="pill warn">em período de tolerância</span>' : ''}</div>` : ''}
        ${l.problem ? `<div class="notice bad">${esc(l.problem)}</div>` : ''}
        ${meter(`Projetos: ${l.usage.projects} de ${capText(l.limits?.projects)}`, l.usage.projects, l.limits?.projects ?? null)}${meter(`Agentes: ${l.usage.agents} de ${capText(l.limits?.agents)}`, l.usage.agents, l.limits?.agents ?? null)}
        <div><b>Recursos</b></div>${Object.entries(FEATURE_LABEL).map(([id, name]) => `<div class="row"><span>${name}</span><span class="spacer"></span>${l.features.includes(id) ? '<span class="pill ok">incluído</span>' : '<span class="pill">não incluído</span>'}</div>`).join('')}
        ${l.features.filter(f => !FEATURE_LABEL[f]).length ? `<div class="row" style="gap:6px;flex-wrap:wrap">${l.features.filter(f => !FEATURE_LABEL[f]).map(f => `<span class="pill accent">${esc(f)}</span>`).join('')}</div>` : ''}
        ${edit && l.edition === 'enterprise' ? '<div class="row"><button data-act="license-report">Baixar relatório de uso</button><span class="sub">Para instalações sem acesso à internet: envie o arquivo por e-mail, como no contrato.</span></div><div data-export><div data-export-note></div></div>' : ''}
        ${l.edition === 'community' ? '<div class="sub">Precisa de SSO, papéis personalizados, exportação da auditoria ou suporte com prazo? Veja a edição Enterprise: fale com os mantenedores.</div>' : ''}</div>
      ${edit && c.updateAvailable ? `<div class="notice warn">${updateLine(c)}</div>` : ''}
      <div class="card stack"><h2>Informe de versão</h2>
        <div class="sub">Esta instalação informa uma vez por dia a versão, a edição e quantos projetos e agentes usa. Nada de conversas, nomes ou e-mails.</div>
        <div class="row"><span>Estado</span><span class="spacer"></span><span class="pill ${c.enabled ? 'ok' : ''}">${stateText}</span></div>
        ${c.last ? `<div class="sub">${esc(`Último envio: ${c.last}`)}</div>` : ''}
        <div class="sub">Como desligar: defina PRESS_TELEMETRY=off no ambiente e reinicie. Detalhes em docs/telemetry.md.</div></div>
      ${edit ? `<form class="card stack" data-form="glicense"><h2>Chave de licença</h2>
        <label class="field">Chave de licença<textarea name="key" rows="4" placeholder="apl2.…" autocomplete="off" spellcheck="false"></textarea></label>
        <div class="row"><button class="primary">Salvar chave</button><button type="button" class="ghost danger" data-act="license-remove">Remover chave</button></div></form>` : ''}</div>`
  },

  async usuarios() {
    const users = await api('GET', '/global/users')
    const catalog = await rolesCatalog()
    const roles = { ...state.meta.globalRoles, ...Object.fromEntries(customRolesOf(catalog, 'global').map(r => [r.id, r.label])) }
    const tenants = Object.fromEntries(state.tenants.map(t => [t.id, t.name]))
    return `<div class="head"><div><h1>Usuários</h1><div class="sub">Papéis globais valem para todos os clientes; papéis locais ficam na aba Pessoas de cada cliente.</div></div></div>
      <div class="cols-2" style="grid-template-columns:1fr 340px"><div class="card" style="padding:0"><table><tr><th>pessoa</th><th>papel global</th><th>clientes</th><th></th></tr>
      ${users.map(u => `<tr><td><b>${nt(u.name)}</b><div class="sub">${nt(u.email)}</div></td><td>${u.globalRole ? `<span class="pill accent">${esc(roles[u.globalRole])}</span>` : '—'}</td>
        <td class="sub">${Object.entries(u.memberships).map(([tid, r]) => `${esc(tenants[tid] ?? tid)} (${esc(state.meta.tenantRoles[r]?.label ?? r)})`).join(', ') || '—'}</td>
        <td class="row"><button data-act="user-invite" data-id="${esc(u.id)}" data-name="${esc(u.name)}">link de convite</button><button data-act="user-password" data-id="${esc(u.id)}">definir senha</button><button data-act="user-token" data-id="${esc(u.id)}" title="Para integrações (API), não para entrar no Studio">token de API</button>${u.id !== state.me.user.id ? `<button class="ghost danger" data-act="user-delete" data-id="${esc(u.id)}">remover</button>` : ''}</td></tr>`).join('')}</table></div>
      <form class="card stack" data-form="guser"><h2>Adicionar usuário global</h2><label class="field">E-mail<input name="email" type="email" required></label><label class="field">Nome<input name="name"></label>
        <label class="field">Papel global<select name="globalRole"><option value="">nenhum (só acesso por cliente)</option>${Object.entries(roles).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
        <button class="primary">Adicionar e gerar link de convite</button></form></div>`
  },

  async papeis() {
    const r = await api('GET', '/global/roles')
    const edit = r.editable && canGlobal('users.global.manage')
    const groups = list => Object.entries(list.reduce((m, p) => ((m[p.split('.')[0]] ??= []).push(p), m), {}))
    const builtin = (title, list) => `<div class="card stack"><h2>${title}</h2>${list.map(x => `<div><b>${esc(x.label)}</b> <code>${esc(x.id)}</code><div class="sub">${esc(x.grants.join(', '))}</div></div>`).join('') || '<div class="sub">Nenhum.</div>'}</div>`
    const card = (c, i) => `<div class="card stack" data-role-card="${i}">
      <div class="row"><label class="field" style="flex:1">Identificador<input data-f="id" value="${esc(c.id)}" maxlength="40" ${edit ? '' : 'disabled'}></label>
        <label class="field" style="flex:1">Nome<input data-f="label" value="${esc(c.label)}" maxlength="60" ${edit ? '' : 'disabled'}></label>
        <label class="field">Onde vale<select data-f="scope" ${edit ? '' : 'disabled'}><option value="tenant" ${c.scope === 'tenant' ? 'selected' : ''}>Cliente</option><option value="global" ${c.scope === 'global' ? 'selected' : ''}>Rede</option></select></label></div>
      <div class="field">Permissões<div class="stack">${groups(r.permissions).map(([g, ps]) => `<div><div class="sub"><b>${esc(g)}</b></div><div class="checks">${ps.map(p => `<label class="check"><input type="checkbox" data-grant="${esc(p)}" ${c.grants.includes(p) ? 'checked' : ''} ${edit ? '' : 'disabled'}> ${esc(p)}</label>`).join('')}</div></div>`).join('')}</div></div>
      ${edit ? `<button type="button" class="ghost danger sm" data-role-remove="${i}" style="align-self:flex-start">Remover papel</button>` : ''}</div>`
    return {
      html: `<div class="head"><div><h1>Papéis</h1><div class="sub">O que cada pessoa pode fazer na rede e em cada cliente.</div></div></div>
        ${r.editable ? '' : '<div class="notice warn">Papéis personalizados são da edição Enterprise. <a href="#/g/licenca">Licença e edição</a></div>'}
        <div class="cols-2">${builtin('Papéis da rede', r.builtin.global)}${builtin('Papéis de cliente', r.builtin.tenant)}</div>
        <h2 style="margin:18px 0 8px">Papéis personalizados</h2><div class="stack" id="roles-custom"></div>
        <div id="roles-note"></div>
        ${edit ? '<div class="row" style="margin-top:12px"><button type="button" id="role-add">Adicionar papel</button><button type="button" class="primary" id="roles-save">Salvar papéis</button></div>' : ''}`,
      mount(root) {
        let custom = r.custom.map(c => ({ ...c, grants: [...c.grants] }))
        const box = $('#roles-custom', root)
        const read = () => {
          custom = [...box.querySelectorAll('[data-role-card]')].map(el => ({
            id: $('[data-f=id]', el).value.trim(), label: $('[data-f=label]', el).value.trim(), scope: $('[data-f=scope]', el).value,
            grants: [...el.querySelectorAll('[data-grant]:checked')].map(i => i.dataset.grant),
          }))
        }
        const draw = () => { box.innerHTML = custom.map(card).join('') || '<div class="sub">Nenhum papel personalizado.</div>' }
        draw()
        $('#role-add', root)?.addEventListener('click', () => { read(); custom.push({ id: '', label: '', scope: 'tenant', grants: [] }); draw() })
        box.addEventListener('click', e => {
          const b = e.target.closest('[data-role-remove]')
          if (b) { read(); custom.splice(Number(b.dataset.roleRemove), 1); draw() }
        })
        $('#roles-save', root)?.addEventListener('click', async () => {
          read()
          const note = $('#roles-note', root)
          try {
            await api('PUT', '/global/roles', { custom })
            note.innerHTML = ''
            toast('Papéis salvos.'); state.me = null
          } catch (err) {
            note.innerHTML = `<div class="notice bad">${esc(err.message)}</div>`
          }
        })
      },
    }
  },

  async auditoria() {
    const a = await api('GET', '/global/audit')
    const tenants = Object.fromEntries(state.tenants.map(t => [t.id, t.name]))
    return `<div class="head"><div><h1>Auditoria</h1><div class="sub">Registro encadeado por hash: editar qualquer linha quebra a cadeia.</div></div>
      ${a.brokenAt === null ? '<span class="pill ok">cadeia íntegra</span>' : `<span class="pill bad">cadeia quebrada na linha ${a.brokenAt}</span>`}</div>
      <div style="margin-bottom:12px">${exportButtons('/global/audit/export')}</div>
      <div class="card" style="padding:0"><table><tr><th>quando</th><th>quem</th><th>cliente</th><th>ação</th><th>detalhe</th></tr>
      ${a.entries.map(e => `<tr><td>${when(e.at)}</td><td>${esc(e.actor)}</td><td>${esc(tenants[e.tenant_id] ?? '')}</td><td><code>${esc(e.action)}</code></td><td class="mono sub" translate="no">${esc(JSON.stringify(e.detail)).slice(0, 160)}</td></tr>`).join('')}</table></div>`
  },
}

// ── render ─────────────────────────────────────────────────────────────────
async function render() {
  const root = $('#root')
  if (location.hash.startsWith('#/convite/')) return renderInvite(root)
  if (location.hash.startsWith('#/primeiro-acesso')) return renderFirstAccess(root)
  if (location.hash.startsWith('#/sso')) return renderSso(root)
  if (!state.token && !state.noAuth) {
    // PRESS_AUTH_DISABLED=1 (local dev): the server answers /me without a token.
    const probe = await fetch('/press/api/me').then(res => (res.ok ? res.json() : null)).catch(() => null)
    if (probe?.authDisabled) { state.noAuth = true; return render() }
  }
  if (!state.token && !state.noAuth) {
    const sso = (await fetch('/press/v1/auth/sso').then(res => (res.ok ? res.json() : null)).catch(() => null))?.methods ?? []
    const first = await fetch('/press/v1/auth/first-access').then(res => (res.ok ? res.json() : null)).catch(() => null)
    root.innerHTML = `<div class="login"><form class="card" data-form="login-password"><div class="brand"><span class="dot"></span>${esc(productName())} Studio</div>
      <p class="sub">Entre com seu e-mail e senha.</p>
      <label class="field">E-mail<input name="email" type="email" autocomplete="username" autofocus required></label>
      <label class="field">Senha<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary">Entrar</button>
      ${sso.length ? `<div class="sub" style="text-align:center">ou</div>${sso.map(m => `<button type="button" data-act="sso-start" data-id="${esc(m.id)}" data-label="${esc(m.label)}">Entrar com ${esc(m.label)}</button>`).join('')}` : ''}
      ${first?.needsAdmin ? `<div class="notice warn">${first.codeConfigured ? 'Esta instalação ainda não tem administrador. Abra o link de primeiro acesso que o assistente de instalação mostrou (ele termina em <code>#/primeiro-acesso?codigo=…</code>).' : 'Esta instalação ainda não tem administrador, e não há código de primeiro acesso. Gere um novo link com o comando de instalação (<code>setup --new-code --deploy</code>) ou defina <code>PRESS_ADMIN_EMAIL</code> e <code>PRESS_ADMIN_PASSWORD</code> no ambiente.'}</div>` : ''}
      <p class="sub">Primeiro acesso? Use o link de convite que você recebeu.</p>${localeSelect()}</form></div>`
    return
  }
  try {
    if (!state.me) {
      [state.me, state.meta] = await Promise.all([api('GET', '/me'), api('GET', '/meta')])
      state.update = await checkinUpdate()
    }
    document.title = `${productName()} Studio`
    if (location.hash.startsWith('#/conectar?')) {
      const q = new URLSearchParams(location.hash.slice('#/conectar?'.length))
      // The code works once: take it out of the address bar and the history first.
      history.replaceState(null, '', '#/')
      try {
        if (!q.get('code')) throw new Error(q.get('error') === 'access_denied' ? 'Conexão cancelada.' : `A conexão não foi concluída (${q.get('error')}).`)
        const r = await api('POST', '/connections/finish', { code: q.get('code'), state: q.get('state') })
        history.replaceState(null, '', `#/t/${r.slug}/plugins`)
        toast(`${r.label} conectado${r.account ? `: ${r.account}` : ''}.`)
      } catch (e) { toast(e.message, true) }
    }
    state.tenants = await api('GET', '/tenants')
    const r = route()
    root.innerHTML = shell('<div class="empty">carregando…</div>')
    const out = r.kind === 't' ? await viewTenant(r.a, r.b, r.c)
      : r.kind === 'g' && r.a === 'observabilidade' ? await observabilityView({ ...obsDeps({ base: '/global/telemetry', hash: '#/g/observabilidade', global: true, tenants: state.tenants, canConfig: canGlobal('policy.global.edit') }), sub: [r.b, r.c].filter(Boolean).join('/') })
      : r.kind === 'g' ? await ownView(GLOBAL_VIEWS, r.a, viewHome)() : await viewHome()
    $('#main').innerHTML = typeof out === 'string' ? out : out.html
    if (typeof out === 'object') out.mount?.($('#main'))
  } catch (e) {
    if (state.token) { root.innerHTML = shell(`<div class="notice bad">${esc(e.message)}</div>`) }
  }
}

/** First access: the person who deployed creates the admin account with the one-time code from the link (in the fragment, so never in a log). */
async function renderFirstAccess(root) {
  const code = new URLSearchParams(location.hash.split('?')[1] ?? '').get('codigo') ?? ''
  const st = await fetch('/press/v1/auth/first-access').then(res => (res.ok ? res.json() : null)).catch(() => null)
  const brand = `<div class="brand"><span class="dot"></span>${esc(productName())} Studio</div>`
  if (!st?.needsAdmin || !st.codeConfigured || !code) {
    const why = !st ? 'Não foi possível falar com o servidor. Tente de novo em instantes.'
      : !st.needsAdmin ? 'O primeiro acesso já foi feito. Entre com seu e-mail e senha.'
      : st.expired ? 'Este link de primeiro acesso expirou (vale 72 horas). Gere um novo com o comando de instalação (<code>setup --new-code --deploy</code>).'
      : !st.codeConfigured ? 'Esta instalação não tem um código de primeiro acesso. Gere um novo link com o comando de instalação (<code>setup --new-code --deploy</code>).'
      : 'Falta o código no link. Use o link de primeiro acesso completo que o assistente de instalação mostrou (<code>…#/primeiro-acesso?codigo=…</code>).'
    root.innerHTML = `<div class="login"><div class="card stack">${brand}<div class="notice ${st && !st.needsAdmin ? '' : 'bad'}">${why}</div><a href="#/">Ir para o login</a></div></div>`
    return
  }
  root.innerHTML = `<div class="login"><form class="card" data-form="first-access">${brand}
    <p>Bem-vindo! Crie a conta de administrador. Você só faz isso uma vez.</p>
    <label class="field">Nome<input name="name" autocomplete="name" autofocus required></label>
    <label class="field">E-mail<input name="email" type="email" autocomplete="username" required></label>
    <label class="field">Senha (mín. 10 caracteres)<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="256" required></label>
    <label class="field">Repita a senha<input name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="256" required></label>
    <button class="primary">Criar conta e entrar</button>
    <p class="sub">Depois, cole a chave da API do seu provedor em Modelos e provedores.</p>${localeSelect()}</form></div>`
}

/** Invitation link: the token is in the URL fragment, so it never reaches the server's logs. */
async function renderInvite(root) {
  const token = location.hash.slice('#/convite/'.length)
  const info = await fetch('/press/v1/auth/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
    .then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) })).catch(() => ({ ok: false, data: {} }))
  if (!info.ok) {
    root.innerHTML = `<div class="login"><div class="card stack"><div class="brand"><span class="dot"></span>${esc(productName())} Studio</div>
      <div class="notice bad">${esc(info.data.error ?? 'não foi possível abrir o convite')}</div><a href="#/">Ir para o login</a></div></div>`
    return
  }
  root.innerHTML = `<div class="login"><form class="card" data-form="accept-invite"><div class="brand"><span class="dot"></span>${esc(productName())} Studio</div>
    <p>Olá, <b>${esc(info.data.name)}</b>. Crie sua senha para entrar.</p>
    <label class="field">E-mail<input name="email" type="email" autocomplete="username" value="${esc(info.data.email)}" readonly></label>
    <label class="field">Nova senha (mín. 10 caracteres)<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="256" autofocus required></label>
    <label class="field">Repita a senha<input name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="256" required></label>
    <button class="primary">Criar senha e entrar</button>
    <p class="sub">O link vale uma vez só.</p>${localeSelect()}</form></div>`
}

function showInvite(r, who) {
  const url = `${location.origin}${r.invitePath}`
  modal(`<h2>Link de convite</h2><p class="sub">Envie para ${esc(who)} por um canal privado (WhatsApp, Slack…). Com ele a pessoa cria a própria senha. Vale uma vez, até ${esc(when(r.inviteExpiresAt))}; gerar outro link invalida este.</p>
    <input readonly value="${esc(url)}"><div class="row"><button data-act="copy-invite">Copiar link</button><span class="spacer"></span><button data-close class="primary">Pronto</button></div>`, m => {
    const input = m.querySelector('input')
    input.addEventListener('focus', () => input.select())
    m.querySelector('[data-act=copy-invite]').addEventListener('click', async ev => {
      ev.stopPropagation()
      try { await navigator.clipboard.writeText(url); toast('Link copiado.') } catch { input.focus(); input.select() }
    })
  })
}

// ── Quadro: what an agent did on a card ─────────────────────────────────────
const LANE_LABEL = { backlog: 'A fazer', doing: 'Em andamento', waiting: 'Aguardando', done: 'Feito', failed: 'Falhou' }
const RUN_LABEL = { completed: 'concluída', error: 'com erro', refused: 'recusada', human: 'com atendente' }

const INTENT_LABEL = { unknown: 'interesse a descobrir', exploring: 'pesquisando', interested: 'achou interessante', implement: 'quer implementar', not_now: 'não é o momento', no: 'não quer contato' }
const PROFILE_LABEL = { name: 'Nome', company: 'Empresa', niche: 'Nicho', problem: 'Problema', role: 'Cargo', cnpj: 'CNPJ', channel: 'Canal', volume: 'Volume', timeline: 'Prazo', systems: 'Sistemas' }
/** Priority from how much is known about the lead (plugins/meetings/sdr.js). */
const scorePill = th => `<span class="pill ${th.score >= 70 ? 'ok' : th.score >= 40 ? 'warn' : ''}" title="quanto se sabe do lead">${th.score >= 70 ? 'alta' : th.score >= 40 ? 'média' : 'baixa'} · ${esc(th.score)}</span>${th.intent && th.intent !== 'unknown' ? `<span class="pill ${th.intent === 'implement' ? 'accent' : ''}">${esc(INTENT_LABEL[th.intent] ?? th.intent)}</span>` : ''}${th.company ? `<span class="pill ${th.route?.size === 'large' ? 'ok' : ''}" title="porte na Receita e confiança de que o lead é da empresa">${th.route?.size === 'large' ? 'empresa grande' : 'só por e-mail'} · confiança ${esc(th.route?.confidence ?? 0)}</span>` : ''}${th.quote && !th.booked ? '<span class="pill accent">cotação</span>' : ''}`

/** One timeline row per card event, in words an operator reads without the code. */
function cardEventHtml(t, e) {
  const d = e.detail ?? {}
  const row = (icon, title, body = '') => `<li class="tl-item tl-${esc(e.kind)}"><span class="tl-icon" aria-hidden="true">${icon}</span><div class="tl-body"><div class="tl-head"><b>${title}</b><span class="sub">${when(e.created_at)}</span></div>${body}</div></li>`
  const quote = text => text ? `<blockquote class="tl-quote">${md(text)}</blockquote>` : ''
  switch (e.kind) {
    case 'created': return row('＋', `Card criado${d.source === 'lead' ? ' a partir de um lead' : ''}`, `<div class="sub">em ${esc(LANE_LABEL[d.lane] ?? d.lane ?? '')}</div>`)
    case 'start': return row('▶', `${esc(d.agent ?? 'Agente')} começou`, d.why ? `<div class="sub">${esc(d.why)}</div>` : '')
    case 'slots': return row('🗓', d.slots?.length ? 'Consultou a agenda' : 'Agenda sem horário livre', d.slots?.length ? `<div class="chips">${d.slots.map(x => `<span class="pill">${esc(x)}</span>`).join('')}</div>` : `<div class="sub">${esc(d.note ?? '')}</div>`)
    case 'email': return row('✉', `${d.by ? `${esc(d.by)} enviou` : 'Enviou'} o e-mail ${esc(d.n ?? '')}${d.of ? ` de ${esc(d.of)}` : ''}${d.to ? ` para ${esc(d.to)}` : ''}`, `${d.subject ? `<div class="sub">Assunto: ${nt(d.subject)}</div>` : ''}${d.material ? `<div class="sub">Material: ${esc(d.material)}</div>` : ''}${d.invite ? '<div class="sub">Com o link da agenda</div>' : ''}${d.text ? `<details><summary>ver o e-mail</summary><pre class="tl-mail">${esc(d.text)}</pre></details>` : ''}`)
    case 'profile': return row('◎', `Score ${esc(d.score ?? 0)}${d.intent ? ` · ${esc(d.intent)}` : ''}`, `${d.company ? `<div class="sub">Receita: ${nt(d.company)}</div>` : ''}${d.learned?.length ? `<div class="chips">${d.learned.map(x => `<span class="pill">${esc(x)}</span>`).join('')}</div>` : ''}${quote(d.quote)}`)
    case 'handover': return row('⇄', { human: `${esc(d.by)} assumiu o e-mail`, bot: `${esc(d.by)} devolveu ao agente`, closed: `${esc(d.by)} encerrou a conversa` }[d.to] ?? 'Mudança de atendimento')
    case 'allow_call': return row('✔', `${esc(d.by ?? 'Alguém')} liberou a agenda para este lead`)
    case 'inbound': return row('↩', `Chegou resposta${d.from ? ` de ${esc(d.from)}` : ''}`, `<div class="sub">${d.auto ? 'resposta automática: o agente não foi acordado' : d.held ? 'uma pessoa está atendendo: responda em Conversas' : d.woke === false ? 'card encerrado: o agente não foi acordado' : 'o agente foi acordado para ler'}</div>${quote(d.text)}`)
    case 'undeliverable': return row('⚠', 'E-mail não chega a este endereço', `<div class="sub bad-text">${esc(d.reason)}</div>`)
    case 'thread': return row('👁', `Leu o fio de e-mail (${esc(d.count ?? 0)} mensagens)`, d.from ? `<div class="sub">última de ${esc(d.from)}</div>${quote(d.text)}` : '')
    case 'booked': return row('✔', `Reunião marcada${d.when ? `: ${esc(d.when)}` : ''}`, d.link ? `<a href="${esc(d.link)}" target="_blank" rel="noopener">abrir a chamada</a>` : '')
    case 'report': return row('✎', 'Relato do agente', quote(d.text))
    case 'move': return row('→', `Agente moveu para ${esc(LANE_LABEL[d.lane] ?? d.lane)}`, d.reason ? `<div class="sub">${esc(d.reason)}</div>` : '')
    case 'run': return row(d.status === 'completed' ? '●' : '▲', `Execução ${esc(RUN_LABEL[d.status] ?? d.status ?? '')}`,
      `${d.reply ? quote(d.reply) : ''}${d.error ? `<div class="sub bad-text">${esc(d.error)}</div>` : ''}${d.runId ? `<a class="sub" href="#/t/${esc(t.slug)}/observabilidade/trace:${esc(d.runId)}">ver cada passo (trace) →</a>` : ''}`)
    case 'settle': return row('⏸', `Fim da execução: ${esc(LANE_LABEL[d.lane] ?? d.lane)}`, '')
    case 'run_now': return row('⟳', `${esc(d.by ?? 'Alguém')} pediu para rodar agora`, '')
    case 'edit': return row('✎', `${esc(d.by ?? 'Alguém')} editou o card`, d.lane ? `<div class="sub">moveu para ${esc(LANE_LABEL[d.lane] ?? d.lane)}</div>` : '')
    default: return row('·', esc(e.kind), '')
  }
}

async function openCard(t, id) {
  const { card: c, events, messages, runs } = await api('GET', `/tenants/${t.id}/cards/${id}`)
  const cost = runs.reduce((a, r) => a + Number(r.cost_usd ?? 0), 0)
  const canRun = can('kanban.write') && c.lane !== 'doing'
  modal(`<div class="row"><h2 style="margin-right:auto">${nt(c.title)}</h2><button class="ghost sm" data-close type="button">Fechar</button></div>
    <div class="row" style="flex-wrap:wrap">
      <span class="pill ${c.lane === 'done' ? 'ok' : c.lane === 'failed' ? 'bad' : c.lane === 'doing' ? 'warn' : ''}">${esc(LANE_LABEL[c.lane] ?? c.lane)}</span>
      <span class="pill">${esc(c.assignee_slug ?? 'sem agente')}</span>
      ${c.thread?.standing ? '<span class="pill">sempre ativo</span>' : `<span class="pill">${esc(c.emails_sent ?? 0)}/${esc(c.max_attempts ?? 0)} e-mails sem resposta</span>`}
      ${c.thread?.score !== undefined ? scorePill(c.thread) : ''}
      <span class="pill">${runs.length} execuç${runs.length === 1 ? 'ão' : 'ões'} · ${money(cost)}</span>
      ${c.next_run_at && (c.lane === 'backlog' || c.lane === 'waiting') ? `<span class="sub">próxima tentativa ${when(c.next_run_at)}</span>` : ''}
      <span class="spacer"></span>
      ${canRun ? `<button class="sm" data-act="card-run-now" data-id="${esc(c.id)}">Rodar agora</button>` : ''}
    </div>
    ${c.report ? `<div class="notice">${md(known(c.report))}</div>` : ''}
    ${Object.keys(c.thread?.profile ?? {}).length ? `<div class="chips">${Object.entries(PROFILE_LABEL).map(([k, l]) => `<span class="pill${c.thread.profile[k] ? '' : ' warn'}">${l}: ${esc(c.thread.profile[k] ?? 'falta saber')}</span>`).join('')}</div>` : ''}
    ${c.thread?.route?.why?.length && !c.thread.booked ? `<div class="sub">Para a agenda: ${esc(c.thread.route.why.join('; '))}.</div>` : ''}
    ${c.thread?.email && !c.thread.booked && !c.thread.callApproved && !c.thread.blocked && can('kanban.write') ? `<button class="ghost sm" type="button" style="align-self:flex-start" data-act="card-allow-call" data-id="${esc(c.id)}">Liberar agenda para este lead</button>` : ''}
    ${c.thread?.prospect ? `<div class="sub">Encontrado em <a href="https://${esc(c.thread.prospect.site)}" target="_blank" rel="noopener noreferrer">${esc(c.thread.prospect.site)}</a>: “${esc(c.thread.prospect.evidence)}”. Motivo: ${esc(c.thread.prospect.angle)}</div>` : ''}
    ${c.brief ? `<details><summary>Briefing</summary><pre class="tl-mail">${esc(c.brief)}</pre></details>` : ''}
    <div class="card-detail">
      <section><h3>Linha do tempo</h3><ol class="timeline">${[...events].reverse().map(e => cardEventHtml(t, e)).join('') || '<li class="sub">Nada ainda.</li>'}</ol></section>
      <section><h3>Conversa da tarefa</h3><div class="sub" style="margin-bottom:8px">O que o agente recebeu e respondeu em cada execução. Não aparece em Conversas.</div>
        <div class="chat task-log"><div class="log">${messages.map(m => `<div class="msg ${m.role === 'user' ? 'user' : m.role}"${m.role === 'system' ? '' : ' translate="no"'}>${md(m.text)}<div class="sub" style="margin-top:4px">${esc(m.role === 'user' ? 'sistema do quadro' : (m.agent_slug ?? m.role))} · ${when(m.created_at)}</div></div>`).join('') || '<div class="sub">O agente ainda não rodou neste card.</div>'}</div></div>
        ${runs.length ? `<h3 style="margin-top:14px">Execuções</h3><table class="compact"><tr><th>quando</th><th>ferramentas</th><th class="num">custo</th><th>status</th><th></th></tr>${runs.map(r => `<tr><td>${when(r.created_at)}</td><td class="sub">${esc((r.tools ?? []).map(x => x.name ?? x).join(', ') || '—')}</td><td class="num">${money(r.cost_usd)}</td><td>${r.status === 'completed' ? '<span class="pill ok">ok</span>' : `<span class="pill bad" title="${esc(r.error ?? '')}">${esc(r.status)}</span>`}</td><td><a href="#/t/${esc(t.slug)}/observabilidade/trace:${esc(r.id)}">trace</a></td></tr>`).join('')}</table>` : ''}
      </section>
    </div>`, m => {
    m.classList.add('wide')
    m.addEventListener('click', e => { if (e.target.closest('a[href^="#"]')) m.closest('.modal-back')?.remove() })
  })
}

async function refresh() { await render() }

// ── draft helpers ──────────────────────────────────────────────────────────
/**
 * Every draft write sends the revision it started from: if someone saved in
 * between, the server answers 409 instead of silently overwriting them.
 */
async function saveDraft(mutate, okMsg = 'Rascunho salvo. Teste e envie uma versão quando estiver pronto.', { baseRevision = state.tenant.draftRevision, note, then } = {}) {
  const spec = structuredClone(state.tenant.draft)
  mutate(spec)
  const r = await api('PUT', `/tenants/${state.tenant.id}/draft`, { spec, baseRevision, note: note || undefined })
  toast(r.changed?.length ? okMsg : 'Nada mudou: o rascunho continua igual.')
  if (then && location.hash !== then) location.hash = then
  else await refresh()
  return r
}

// ── playground ─────────────────────────────────────────────────────────────
function pgIntro(version) {
  if (!version) return '<div class="msg system">Conversa de teste com o rascunho (o que ainda não foi publicado). Essas mensagens entram como evidência de teste quando você envia a versão.</div>'
  const v = state.pgVersions?.find(x => String(x.version) === String(version))
  const stage = state.pgLive?.[version]
  return `<div class="msg system">Conversa com a v${esc(version)}${stage ? `, no ar agora (${STAGE[stage]})` : v ? `, ${esc(RELEASE_STATUS[v.status]?.[0] ?? v.status)}` : ''}: exatamente como os clientes a receberiam.</div>`
}
/** One conversation per pane and version, so switching versions never mixes histories. */
const pgThread = pane => `${pane.dataset.pane}:${pane.querySelector('.pg-version').value || 'draft'}`

async function playground(text, { starter = false } = {}) {
  if (!text.trim()) return
  const panes = [...document.querySelectorAll('.pg-pane')]
  const results = await Promise.all(panes.map(pane => playPane(pane, text)))
  track('playground_turn', { starter, compare: panes.length > 1, published: panes.some(pane => Boolean(pane.querySelector('.pg-version')?.value)), ok: results.every(Boolean) })
}

async function playPane(pane, text) {
  const log = pane.querySelector('.pg-log')
  log.insertAdjacentHTML('beforeend', `<div class="msg user">${nt(text)}</div>`)
  const bubble = document.createElement('div')
  bubble.className = 'msg assistant'
  bubble.translate = false // what the model writes is data
  bubble.textContent = '…'
  const trace = document.createElement('div')
  trace.className = 'trace'
  log.append(bubble, trace)
  log.scrollTop = log.scrollHeight
  let streamed = ''
  let ok = true
  const t = state.tenant
  const version = pane.querySelector('.pg-version').value || undefined
  await stream(`/tenants/${t.id}/playground`, { text, channel: $('#pg-channel').value, agent: $('#pg-agent').value || undefined, version, thread: pgThread(pane) }, e => {
    if (e.type === 'agent') trace.insertAdjacentHTML('beforeend', `<span class="pill accent">${nt(e.name)} · ${esc(e.model)}</span>`)
    if (e.type === 'tool') trace.insertAdjacentHTML('beforeend', `<span class="pill"><code>${esc(e.name)}</code></span>`)
    if (e.type === 'transfer') trace.insertAdjacentHTML('beforeend', `<span class="pill warn">${esc(e.from)} → ${esc(e.to)}</span>`)
    if (e.type === 'delta') { streamed += e.text; bubble.innerHTML = md(streamed) }
    if (e.type === 'handoff-active') { bubble.className = 'msg system'; bubble.translate = true; bubble.textContent = 'Conversa com atendente humano: o bot não responde. Use Recomeçar.' }
    if (e.type === 'done') {
      if (e.status === 'error') ok = false
      if (e.reply) bubble.innerHTML = md(e.reply)
      const u = e.usage
      trace.insertAdjacentHTML('beforeend', `<span>${u ? `${u.llmCalls} chamada(s) · ${num(u.inputTokens + u.cachedTokens)} tok entrada (${num(u.cachedTokens)} cache) · ${money(u.costUsd)}` : '0 chamadas de modelo'} · ${ms(e.latencyMs)}${e.status !== 'completed' ? ` · ${esc(e.status)}` : ''}</span>`)
    }
    log.scrollTop = log.scrollHeight
  }).catch(err => { ok = false; bubble.translate = true; bubble.textContent = `Erro: ${err.message}` })
  return ok
}

// ── knowledge assistant ────────────────────────────────────────────────────
async function assistantSend(text) {
  const log = $('#as-log')
  if (!log || !text.trim()) return
  log.insertAdjacentHTML('beforeend', `<div class="msg user">${nt(text)}</div>`)
  const bubble = document.createElement('div')
  bubble.className = 'msg assistant'
  bubble.translate = false // what the model writes is data
  bubble.textContent = '…'
  const trace = document.createElement('div')
  trace.className = 'trace'
  log.append(bubble, trace)
  log.scrollTop = log.scrollHeight
  let streamed = ''
  let changed = false
  const t = state.tenant
  const WRITES = ['kb_save_collection', 'kb_add_text', 'kb_import_url', 'kb_delete', 'kb_set_agent_sources', 'kb_configure_connector']
  await stream(`/tenants/${t.id}/assistant`, { text }, e => {
    if (e.type === 'tool') { trace.insertAdjacentHTML('beforeend', `<span class="pill"><code>${esc(e.name)}</code></span>`); if (WRITES.includes(e.name)) changed = true }
    if (e.type === 'delta') { streamed += e.text; bubble.innerHTML = md(streamed).replace(/\n/g, '<br>') }
    if (e.type === 'done') {
      if (e.reply) bubble.innerHTML = md(e.reply).replace(/\n/g, '<br>')
      const u = e.usage
      trace.insertAdjacentHTML('beforeend', `<span>${u ? `${u.llmCalls} chamada(s) · ${money(u.costUsd)}` : '0 chamadas'} · ${ms(e.latencyMs)}</span>`)
    }
    log.scrollTop = log.scrollHeight
  }).catch(err => { bubble.translate = true; bubble.textContent = `Erro: ${err.message}` })
  state.asLog = log.innerHTML
  // The assistant changed the base: redraw the lists, keep the conversation.
  if (changed) { track('knowledge_saved', { source: 'assistant', count: 1, created: true }); await refresh() }
}

async function kbSearch() {
  const t = state.tenant
  const q = $('#kb-q').value.trim()
  if (!q) return
  const boxes = [...document.querySelectorAll('[data-kbsrc]')]
  const sources = boxes.length && boxes.some(b => !b.checked) ? boxes.filter(b => b.checked).map(b => b.dataset.kbsrc) : undefined
  $('#kb-results').innerHTML = '<div class="sub">Buscando…</div>'
  const r = await api('POST', `/tenants/${t.id}/knowledge/search`, { q, sources })
  $('#kb-results').innerHTML = (r.errors.length ? `<div class="notice bad">${r.errors.map(x => `<b>${esc(x.source)}</b>: ${esc(x.error)}`).join('<br>')}</div>` : '') +
    (r.hits.map((h, i) => `<div class="kb-hit"><div class="meta"><span class="kb-count">${i + 1}</span><b>${nt(h.title)}</b><span class="pill accent">${esc(h.source ?? '')}</span>${h.match ? `<span class="pill">${esc(h.match)}</span>` : ''}${h.url ? `<a href="${esc(h.url)}" target="_blank" rel="noopener" class="sub">abrir ↗</a>` : ''}</div><div class="text">${nt(h.text)}</div></div>`).join('') || '<div class="empty">Nada encontrado. Os agentes também não vão achar — falta um documento sobre isso.</div>')
}

async function fileBase64(f) {
  const bytes = new Uint8Array(await f.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

for (const type of ['dragenter', 'dragover']) {
  document.addEventListener(type, e => {
    const zone = e.target.closest?.('#kb-drop')
    if (!zone) return
    e.preventDefault()
    zone.classList.add('over')
  })
}
document.addEventListener('dragleave', e => { e.target.closest?.('#kb-drop')?.classList.remove('over') })
document.addEventListener('drop', e => {
  const zone = e.target.closest?.('#kb-drop')
  if (!zone) return
  e.preventDefault()
  zone.classList.remove('over')
  if (e.dataTransfer?.files?.length) void uploadFiles([...e.dataTransfer.files])
})

async function uploadFiles(files) {
  const t = state.tenant
  let ok = 0
  for (const f of files) {
    if (f.size > 10_000_000) { toast(`${f.name}: acima de 10 MB`, true); continue }
    try {
      await api('POST', `/tenants/${t.id}/knowledge/upload`, { collection: state.kbCollection || undefined, filename: f.name, encoding: 'base64', content: await fileBase64(f) })
      ok++
    } catch (err) { toast(`${f.name}: ${err.message}`, true) }
  }
  if (ok) { track('knowledge_saved', { source: 'file', count: ok, created: true }); toast(`${ok} arquivo(s) adicionado(s) ao conhecimento.`); refresh() }
}

document.addEventListener('change', e => {
  if (e.target.id === 'kb-file' && e.target.files?.length) void uploadFiles([...e.target.files])
  if (e.target.classList.contains('pg-version')) e.target.closest('.pg-pane').querySelector('.pg-log').innerHTML = pgIntro(e.target.value)
})

// ── events ─────────────────────────────────────────────────────────────────
document.addEventListener('click', async e => {
  const go = e.target.closest('[data-go]')
  // Buttons and links inside a clickable card do their own thing.
  if (go && !e.target.closest('[data-act], a, button')?.closest('[data-go]')) { location.hash = go.dataset.go; return }
  const el = e.target.closest('[data-act]')
  if (!el || el.tagName === 'SELECT') return
  const act = el.dataset.act
  const t = state.tenant
  try {
    switch (act) {
      case 'logout': logout({ remote: true }); break
      case 'sso-start': {
        const browser = randomSecret()
        const res = await fetch(`/press/v1/auth/sso/${encodeURIComponent(el.dataset.id)}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ browser }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.url) throw new Error(data.error ?? `erro ${res.status}`)
        sessionStorage.setItem(SSO_KEY, browser)
        location.assign(data.url); break
      }
      case 'license-report': await downloadAudit('/global/license/report', '', el.closest('.card').querySelector('[data-export-note]'), 'usage-report.json'); break
      case 'audit-export': await downloadAudit(el.dataset.path, el.dataset.format, el.closest('[data-export]').querySelector('[data-export-note]')); break
      case 'user-invite': { const r = await api('POST', `/global/users/${el.dataset.id}/invite`); showInvite(r, el.dataset.name || 'a pessoa'); break }
      case 'my-password': modal(`<h2>Minha senha</h2><form data-form="my-password" class="stack">
          ${state.me?.hasPassword ? '<label class="field">Senha atual<input name="current" type="password" autocomplete="current-password" required></label>' : '<p class="sub">Sua conta ainda não tem senha: defina uma para entrar com e-mail e senha.</p>'}
          <label class="field">Nova senha (mín. 10 caracteres)<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
          <label class="field">Repita a nova senha<input name="confirm" type="password" autocomplete="new-password" minlength="10" required></label>
          <div class="row"><span class="spacer"></span><button type="button" data-close>Cancelar</button><button class="primary">Salvar</button></div></form>`); break
      case 'user-password': modal(`<h2>Definir senha</h2><form data-form="user-password" data-id="${esc(el.dataset.id)}" class="stack">
          <p class="sub">A pessoa passa a entrar com o e-mail e esta senha. Sessões abertas dela são encerradas.</p>
          <label class="field">Senha (mín. 10 caracteres)<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
          <div class="row"><span class="spacer"></span><button type="button" data-close>Cancelar</button><button class="primary">Definir</button></div></form>`); break
      case 'branch-publish': await openCut(t, { only: el.dataset.section }); break
      case 'cut-open': await openCut(t); break
      case 'branch-discard': {
        const section = el.dataset.section
        const id = t.sections?.[section]?.branch?.id
        if (!id || !confirm(`Descartar as mudanças não publicadas de ${SECTION_LABEL[section]}? Volta a ser igual ao que está no ar.`)) break
        await api('POST', `/tenants/${t.id}/branches/${id}/discard`)
        toast(`${SECTION_LABEL[section]} voltou ao que está no ar.`)
        refresh()
        break
      }
      case 'release-open': await openRelease(t, Number(el.dataset.v)); break
      case 'scroll-review': document.getElementById('review-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break
      case 'release-canary': openCanary(t, Number(el.dataset.v)); break
      case 'release-try': state.pgVersion = el.dataset.v; document.querySelector('.modal-back')?.remove(); location.hash = `#/t/${t.slug}/testar`; break
      case 'rollout-pct': {
        const percent = Number($(`#pct-${el.dataset.track}`).value)
        if (!(Number.isInteger(percent) && percent >= 1 && percent <= 100)) { toast('Porcentagem inteira entre 1 e 100. Para tirar todos da fatia, use Parar.', true); break }
        await api('PUT', `/tenants/${t.id}/rollout`, { [el.dataset.track]: { version: Number(el.dataset.v), percent } })
        track('rollout_changed', { action: 'percent', lane: el.dataset.track })
        toast(`${STAGE[el.dataset.track]} v${el.dataset.v}: ${percent}% dos clientes.`); refresh(); break
      }
      case 'rollout-promote':
        if (!confirm(`Promover v${el.dataset.v} a estável? Todos os clientes fora das outras fatias passam a usá-la.`)) break
        await api('PUT', `/tenants/${t.id}/rollout`, { stable: Number(el.dataset.v) })
        track('rollout_changed', { action: 'promote', lane: 'stable' })
        toast(`v${el.dataset.v} agora é a estável.`); refresh(); break
      case 'rollout-halt':
        if (!confirm(`Parar a fatia ${STAGE[el.dataset.track]}? Esses clientes voltam para a estável na próxima mensagem.`)) break
        await api('PUT', `/tenants/${t.id}/rollout`, { [el.dataset.track]: null })
        track('rollout_changed', { action: 'halt', lane: el.dataset.track })
        toast(`Fatia ${STAGE[el.dataset.track]} parada.`); refresh(); break
      case 'provider-key-remove': if (confirm('Remover a chave salva no Studio? O provedor desliga se não houver outra chave no ambiente.')) { await api('DELETE', `/global/provider-keys/${el.dataset.env}`); state.meta = await api('GET', '/meta'); toast('Chave removida.'); refresh() } break
      case 'license-remove': if (confirm('Remover a chave de licença? A instalação volta a rodar como Community.')) { await api('PUT', '/global/license', { key: '' }); state.meta = await api('GET', '/meta'); toast('Chave removida.'); refresh() } break
      case 'toggle-status': await api('POST', `/tenants/${t.id}/status`, { status: t.status === 'active' ? 'paused' : 'active' }); toast(t.status === 'active' ? 'Cliente pausado: os canais param de responder.' : 'Cliente reativado.'); refresh(); break
      case 'export': {
        const { yaml } = await api('GET', `/tenants/${t.id}/export`)
        modal(`<h2>Blueprint de ${nt(t.name)}</h2><p class="sub">Segredos de plugins não são exportados.</p><textarea class="code tall" readonly style="min-height:420px">${esc(yaml)}</textarea><div class="row"><span class="spacer"></span><button data-close>Fechar</button></div>`)
        break
      }
      case 'new-tenant':
        modal(`<h2>Novo cliente</h2><form class="stack" id="nt">
          <label class="field">Site da marca (opcional)<span class="help">Lemos o site para trazer nome, logo, cores, fonte, um texto de apresentação e o conteúdo da página.</span>
            <div class="row"><input name="site" placeholder="https://www.exemplo.com.br" style="flex:1"><button type="button" id="nt-import">Importar marca</button></div></label>
          <div id="nt-brand"></div>
          <label class="field">Nome do negócio<input name="name" required></label>
          <label class="field">Identificador (URL)<span class="help">letras minúsculas, números e hífen</span><input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,40}"></label>
          <label class="field">E-mail do dono (opcional)<input name="ownerEmail" type="email"></label>
          <div class="row"><span class="spacer"></span><button type="button" data-close>Cancelar</button><button class="primary">Criar</button></div></form>`, (m, close) => {
          const f = m.querySelector('#nt')
          let brand = null
          const slugify = v => v.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
          f.name.oninput = () => { f.slug.value = slugify(f.name.value) }
          const importBrand = async () => {
            const url = f.site.value.trim()
            if (!url) return toast('Informe o site.', true)
            const btn = m.querySelector('#nt-import')
            btn.disabled = true; btn.textContent = 'Lendo o site…'
            try {
              brand = await api('POST', '/brand/extract', { url })
              track('brand_imported', { where: 'create' })
              m.querySelector('#nt-brand').innerHTML = brandPreview(brand)
              if (!f.name.value) { f.name.value = brand.name; f.slug.value = slugify(brand.name) }
            } catch (err) { brand = null; m.querySelector('#nt-brand').innerHTML = `<div class="notice bad">${esc(err.message)}</div>` }
            btn.disabled = false; btn.textContent = 'Importar marca'
          }
          m.querySelector('#nt-import').onclick = importBrand
          f.site.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); importBrand() } }
          f.onsubmit = async ev => {
            ev.preventDefault()
            const body = Object.fromEntries(new FormData(f))
            delete body.site
            if (brand) {
              body.spec = {
                name: body.name, description: brand.description || undefined, language: /^en/i.test(brand.language) ? 'en' : brand.language.startsWith('es') ? 'es' : 'pt-BR', persona: brand.persona,
                agents: [{ slug: 'atendimento', name: 'Atendimento', description: 'Dúvidas gerais', instructions: 'Responda com base na base de conhecimento.', tools: ['knowledge_search'], theme: brand.theme.logo_url ? { avatar: brand.theme.logo_url } : undefined }],
                theme: { ...brand.theme, title: body.name },
              }
              if (brand.knowledge) body.knowledge = [brand.knowledge]
            }
            try { const r = await api('POST', '/tenants', body); track('client_created', { brand: Boolean(brand) }); close(); location.hash = `#/t/${r.slug}/${brand ? 'tema' : 'agentes'}`; toast(brand ? 'Cliente criado com a marca importada. Revise e publique.' : 'Cliente criado.'); refresh() } catch (err) { toast(err.message, true) }
          }
        })
        break
      case 'theme-import':
        modal(`<h2>Importar marca do site</h2><p class="sub">Substitui título, cores, logo e fonte no rascunho de Aparência. Boas-vindas e sugestões só são trocadas se você marcar.</p>
          <div class="row"><input id="ti-url" value="${esc(t.draft.theme?.source_url ?? '')}" placeholder="https://www.exemplo.com.br" style="flex:1"><button id="ti-go">Ler site</button></div>
          <div id="ti-out"></div>
          <label class="check"><input type="checkbox" id="ti-copy"> também trocar boas-vindas e sugestões</label>
          <label class="check"><input type="checkbox" id="ti-kb" checked> adicionar o texto do site à base de conhecimento</label>
          <div class="row"><span class="spacer"></span><button data-close>Cancelar</button><button class="primary" id="ti-apply" disabled>Aplicar ao rascunho</button></div>`, (m, close) => {
          let brand = null
          m.querySelector('#ti-go').onclick = async () => {
            const b = m.querySelector('#ti-go'); b.disabled = true; b.textContent = 'Lendo…'
            try { brand = await api('POST', '/brand/extract', { url: m.querySelector('#ti-url').value, tenantId: t.id }); m.querySelector('#ti-out').innerHTML = brandPreview(brand); m.querySelector('#ti-apply').disabled = false } catch (err) { m.querySelector('#ti-out').innerHTML = `<div class="notice bad">${esc(err.message)}</div>` }
            b.disabled = false; b.textContent = 'Ler site'
          }
          m.querySelector('#ti-apply').onclick = async () => {
            const copy = m.querySelector('#ti-copy').checked
            const { welcome, starters, ...look } = brand.theme
            if (m.querySelector('#ti-kb').checked && brand.knowledge && can('knowledge.edit')) await api('POST', `/tenants/${t.id}/knowledge`, brand.knowledge).then(() => track('knowledge_saved', { source: 'brand', count: 1, created: true })).catch(err => toast(err.message, true))
            close()
            await saveBranch('theme', s => { s.theme = { ...s.theme, ...look, ...(copy ? { welcome, starters } : {}) } }, 'Marca salva no rascunho de Aparência. Os clientes ainda não veem.')
            track('brand_imported', { where: 'theme' })
          }
        })
        break
      case 'import':
        modal(`<h2>Importar blueprint</h2><p class="sub">Cole o YAML do blueprint (<code>format: 1</code>). Chaves desconhecidas são recusadas. Se o slug já existir, o cliente é atualizado e publicado.</p>
          <textarea class="code tall" id="bp" style="min-height:360px" placeholder="slug: meu-cliente\nspec:\n  name: …"></textarea>
          <div class="row"><span class="spacer"></span><button data-close>Cancelar</button><button class="primary" id="bp-go">Importar</button></div>`, (m, close) => {
          m.querySelector('#bp-go').onclick = async () => {
            try { const r = await api('POST', '/tenants/import', { yaml: m.querySelector('#bp').value }); track('blueprint_imported', { created: Boolean(r.created) }); close(); toast(`${r.created ? 'Criado' : 'Atualizado'}: ${r.name} (${r.docs} documentos)`); location.hash = `#/t/${r.slug}/resumo`; refresh() } catch (err) { toast(err.message, true) }
          }
        })
        break
      case 'edit-save': if (state.edit) openSaveReview(); break
      case 'edit-cancel': {
        const ed = state.edit
        if (ed?.dirty() && !confirm('Sair sem salvar esta edição?')) break
        state.edit = null
        const sec = t.sections?.[ed?.section]
        if (sec?.branch?.status === 'open' && !sec.changes && t.publishedVersion) {
          await api('POST', `/tenants/${t.id}/branches/${sec.branch.id}/discard`).catch(() => {})
        }
        location.hash = ed?.exit() ?? `#/t/${t.slug}/agentes`
        break
      }
      case 'agent-remove': {
        const slug = el.dataset.slug
        if ((t.draft.agents ?? []).length <= 1) return toast('O cliente precisa de pelo menos um agente.', true)
        const name = (t.draft.agents ?? []).find(a => a.slug === slug)?.name ?? slug
        if (!confirm(`Remover ${name} do rascunho?\n\nEle continua atendendo até esta parte ser publicada.`)) break
        state.edit = null
        await saveBranch('agents', s => { s.agents = (s.agents ?? []).filter(a => a.slug !== slug) }, `${name} saiu do ramo.`, { then: `#/t/${t.slug}/agentes` })
        break
      }
      case 'agent-test':
        state.pgVersion = el.dataset.v ?? ''
        state.pgAgent = el.dataset.slug
        document.querySelector('.modal-back')?.remove()
        location.hash = `#/t/${t.slug}/testar`
        break
      case 'agent-version': openAgentVersion(t, el.dataset.slug, Number(el.dataset.v)); break
      case 'agent-restore': await openAgentRestore(t, el.dataset.slug, Number(el.dataset.v)); break
      case 'agent-history': e.preventDefault(); $('#agent-tl').innerHTML = agentTimeline(t, el.dataset.slug, state.agentHist); break
      case 'version-restore': {
        const v = Number(el.dataset.v)
        if (!confirm(`Trazer a v${v} de volta para o rascunho? Cada parte diferente vira uma mudança a publicar na sua aba.`)) break
        const r = await api('POST', `/tenants/${t.id}/branches/restore`, { version: v })
        if (r.sections?.length) track('version_restored', { parts: r.sections.length })
        toast(r.sections?.length ? `Restaurado como rascunho em: ${r.sections.map(s => SECTION_LABEL[s] ?? s).join(', ')}. Publique para os clientes verem.` : `A v${v} já é o que está no ar.`)
        refresh()
        break
      }
      case 'save-theme': await saveBranch('theme', s => {
        s.theme = { ...s.theme, title: $('#th-title').value, tagline: $('#th-tagline').value, accent: $('#th-accent').value, accent_2: $('#th-accent2').value, background: $('#th-bg').value, text: $('#th-text').value, mode: $('#th-mode').value, welcome: $('#th-welcome').value, placeholder: $('#th-placeholder').value, starters: $('#th-starters').value.split('\n').map(x => x.trim()).filter(Boolean),
          logo_url: $('#th-logo').value.trim() || undefined, radius: $('#th-radius').value, font: $('#th-font').value, font_family: $('#th-font-family').value.trim() || undefined, font_url: $('#th-font-url').value.trim() || undefined,
          ...($('#th-hide-branding').disabled ? {} : { hide_branding: $('#th-hide-branding').checked || undefined }) }
      }, 'Aparência salva no rascunho. Os clientes ainda não veem.'); break
      case 'save-emails': await saveBranch('theme', s => {
        const email = readEmailForm()
        s.theme = { ...s.theme, email }
        if (!Object.keys(email).length) delete s.theme.email
      }, 'E-mails salvos no rascunho. Valem depois de publicar.'); break
      case 'save-channels': await saveBranch('channels', s => {
        s.channels = s.channels ?? {}
        s.channels.web = { ...(s.channels.web ?? {}), enabled: $('#ch-web').checked, error_message: $('#ch-error').value }
        s.channels.whatsapp = { ...(s.channels.whatsapp ?? {}), enabled: $('#ch-wa').checked, error_message: $('#ch-error').value }
      }, 'Canais salvos no rascunho. Os clientes ainda não veem.'); break
      case 'plugin-toggle': case 'plugin-activate': {
        const id = el.closest('[data-plugin]').dataset.plugin
        const p = t.plugins.find(x => x.id === id)
        const on = act === 'plugin-activate' ? true : el.checked
        if (on && p.permissions.length && !confirm(`Ativar "${p.name}" para ${t.name}?\n\nEste plugin pode: ${p.permissions.join(', ')}`)) { if (act === 'plugin-toggle') el.checked = false; return }
        await api('PUT', `/tenants/${t.id}/plugins/${id}`, { enabled: on })
        track('plugin_toggled', { plugin: id, on })
        toast(`${p.name} ${on ? 'ativado' : 'desligado'} para ${t.name}. Vale imediatamente.`)
        refresh()
        break
      }
      case 'plugin-agent': {
        const p = t.plugins.find(x => x.id === el.closest('[data-plugin]').dataset.plugin)
        const slug = el.dataset.agent
        const on = el.checked
        // An agent with no tool list holds every tool: write the list out before removing some.
        const allTools = [...new Set([...t.plugins.filter(x => x.enabled).flatMap(x => x.tools), ...(t.draft.tools ?? []).map(x => x.name)])]
        await saveBranch('agents', s => {
          const a = (s.agents ?? []).find(x => x.slug === slug)
          if (!a) return
          if (on) { if (a.tools) a.tools = [...new Set([...a.tools, ...p.tools])] } else a.tools = (a.tools ?? allTools).filter(n => !p.tools.includes(n))
        }, `${p.name} ${on ? 'liberado para' : 'retirado de'} ${(t.draft.agents ?? []).find(a => a.slug === slug)?.name ?? slug}.`)
        break
      }
      case 'new-doc': case 'open-doc': {
        const doc = act === 'open-doc' ? await api('GET', `/tenants/${t.id}/knowledge/${el.dataset.id}`) : { title: '', text: '' }
        document.querySelectorAll('.list-item').forEach(x => x.classList.toggle('on', x === el))
        const edit = can('knowledge.edit')
        const cols = state.kbStatus?.collections ?? []
        const colOf = cols.find(c => c.id === doc.collectionId)?.slug ?? state.kbCollection ?? cols[0]?.slug
        $('#doc-editor').innerHTML = `<div class="row"><label class="field" style="flex:1">Título<input id="doc-title" value="${esc(doc.title)}" ${edit ? '' : 'disabled'}></label>
          ${cols.length ? `<label class="field" style="width:200px">Coleção<select id="doc-col" ${edit ? '' : 'disabled'}>${cols.map(c => `<option value="${esc(c.slug)}" translate="no" ${c.slug === colOf ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}</div>
          ${doc.url ? `<div class="sub">Origem: <a href="${esc(doc.url)}" target="_blank" rel="noopener">${esc(doc.url)}</a></div>` : ''}
          <label class="field">Conteúdo<span class="help">Markdown. Títulos (#, ##) ajudam a busca a separar os assuntos.</span><textarea id="doc-text" class="tall" style="min-height:380px" ${edit ? '' : 'disabled'}>${esc(doc.text)}</textarea></label>
          ${edit ? `<div class="row">${doc.id ? `<button class="danger" data-act="del-doc" data-id="${esc(doc.id)}">Excluir</button>` : ''}<span class="spacer"></span><button class="primary" data-act="save-doc" data-id="${esc(doc.id ?? '')}">Salvar documento</button></div>` : ''}`
        break
      }
      case 'save-doc': {
        const body = { title: $('#doc-title').value, text: $('#doc-text').value, collection: $('#doc-col')?.value || state.kbCollection || undefined }
        if (el.dataset.id) await api('PUT', `/tenants/${t.id}/knowledge/${el.dataset.id}`, body)
        else await api('POST', `/tenants/${t.id}/knowledge`, body)
        track('knowledge_saved', { source: 'text', count: 1, created: !el.dataset.id })
        toast('Documento salvo. Já vale para os agentes (conhecimento não precisa publicar).')
        refresh()
        break
      }
      case 'del-doc': if (confirm('Excluir este documento?')) { await api('DELETE', `/tenants/${t.id}/knowledge/${el.dataset.id}`); toast('Documento excluído.'); refresh() } break
      case 'kb-search': await kbSearch(); break
      case 'kb-col': state.kbCollection = el.dataset.slug || null; refresh(); break
      case 'kb-new-col': case 'kb-edit-col': {
        const c = act === 'kb-edit-col' ? state.kbStatus.collections.find(x => x.slug === el.dataset.slug) : { slug: '', name: '', description: '', chunkSize: 900, chunkOverlap: 120 }
        modal(`<h2>${c.slug ? 'Editar coleção' : 'Nova coleção'}</h2><form class="stack" id="kbc">
          <label class="field">Nome<input name="name" value="${esc(c.name)}" required></label>
          <label class="field">Identificador<span class="help">minúsculas, números e hífen; é o que os agentes referenciam</span><input name="slug" value="${esc(c.slug)}" ${c.slug ? 'readonly' : ''} required pattern="[a-z0-9][a-z0-9-]{0,40}"></label>
          <label class="field">Descrição<textarea name="description">${esc(c.description)}</textarea></label>
          <div class="row"><label class="field" style="flex:1">Tamanho do trecho (caracteres)<input name="chunkSize" type="number" min="200" max="4000" value="${esc(c.chunkSize)}"></label>
            <label class="field" style="flex:1">Sobreposição<input name="chunkOverlap" type="number" min="0" max="2000" value="${esc(c.chunkOverlap)}"></label></div>
          <div class="row"><span class="spacer"></span><button type="button" data-close>Cancelar</button><button class="primary">Salvar</button></div></form>`, (m, close) => {
          const f = m.querySelector('#kbc')
          const slugify = v => v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
          if (!c.slug) f.name.oninput = () => { f.slug.value = slugify(f.name.value) }
          f.onsubmit = async ev => {
            ev.preventDefault()
            try {
              const col = await api('POST', `/tenants/${t.id}/knowledge/collections`, { slug: f.slug.value, name: f.name.value, description: f.description.value, chunkSize: Number(f.chunkSize.value), chunkOverlap: Number(f.chunkOverlap.value) })
              close(); state.kbCollection = col.slug; toast('Coleção salva.'); refresh()
            } catch (err) { toast(err.message, true) }
          }
        })
        break
      }
      case 'kb-del-col': if (confirm(`Excluir a coleção "${el.dataset.slug}" e TODOS os documentos dela? Não dá para desfazer.`)) { await api('DELETE', `/tenants/${t.id}/knowledge/collections/${encodeURIComponent(el.dataset.slug)}`); state.kbCollection = null; toast('Coleção excluída.'); refresh() } break
      case 'kb-url':
        modal(`<h2>Importar de URL</h2><p class="sub">Lemos a página pública e guardamos o texto${state.kbCollection ? ` na coleção <b>${esc(state.kbCollection)}</b>` : ' na coleção principal'}. Reimportar a mesma URL atualiza o documento.</p>
          <label class="field">Endereço<input id="kbu" placeholder="https://www.exemplo.com.br/perguntas-frequentes"></label>
          <label class="field">Páginas<span class="help">Mais de 1 segue os links do mesmo site e da mesma seção.</span><input id="kbn" type="number" min="1" max="25" value="1"></label>
          <div id="kbu-out"></div>
          <div class="row"><span class="spacer"></span><button data-close>Fechar</button><button class="primary" id="kbu-go">Importar</button></div>`, m => {
          m.querySelector('#kbu-go').onclick = async () => {
            const b = m.querySelector('#kbu-go'); b.disabled = true; b.textContent = 'Lendo…'
            try {
              const r = await api('POST', `/tenants/${t.id}/knowledge/import-url`, { url: m.querySelector('#kbu').value, maxPages: Number(m.querySelector('#kbn').value), collection: state.kbCollection || undefined })
              if (r.saved.length) track('knowledge_saved', { source: 'url', count: r.saved.length, created: true })
              m.querySelector('#kbu-out').innerHTML = `<div class="notice">${r.saved.length} página(s) importada(s) em <b>${esc(r.collection)}</b>:<br>${r.saved.map(x => `${nt(x.title)} (${num(x.chars)})`).join('<br>')}${r.skipped.length ? `<br><br>Puladas: ${r.skipped.map(x => `${esc(x.url)} — ${esc(x.reason)}`).join('<br>')}` : ''}</div>`
              refresh()
            } catch (err) { m.querySelector('#kbu-out').innerHTML = `<div class="notice bad">${esc(err.message)}</div>` }
            b.disabled = false; b.textContent = 'Importar'
          }
        })
        break
      case 'kb-file': $('#kb-file').click(); break
      case 'kb-reindex': { toast('Vetorizando… pode levar alguns minutos.'); const r = await api('POST', `/tenants/${t.id}/knowledge/reindex`, {}); toast(`${r.reindexed} documento(s) vetorizado(s).`); refresh(); break }
      case 'as-starter': { const input = $('#as-text'); input.value = el.dataset.text; input.focus(); break }
      case 'as-reset': await api('POST', `/tenants/${t.id}/assistant/reset`, {}); state.asLog = null; refresh(); break
      case 'pg-starter': await playground(el.dataset.text, { starter: true }); break
      case 'pg-reset': {
        const pane = el.closest('.pg-pane')
        await api('POST', `/tenants/${t.id}/playground/reset`, { channel: $('#pg-channel').value, thread: pgThread(pane) })
        pane.querySelector('.pg-log').innerHTML = `<div class="msg system">Nova conversa de teste.</div>${pgIntro(pane.querySelector('.pg-version').value)}`
        break
      }
      case 'pg-compare': {
        state.pgCompare = !state.pgCompare
        state.pgVersion = $('.pg-pane .pg-version')?.value ?? ''
        state.pgAgent = $('#pg-agent')?.value ?? ''
        refresh()
        break
      }
      case 'open-conv': {
        document.querySelectorAll('.list-item').forEach(x => x.classList.toggle('on', x === el))
        const { conversation: c, messages } = await api('GET', `/tenants/${t.id}/conversations/${el.dataset.id}`)
        $('#conv-view').innerHTML = `<div class="row" style="margin-bottom:10px"><h2>${nt(c.contact_name ?? c.external_id)}</h2><span class="pill${c.channel === 'email' ? ' accent' : ''}">${esc(channelName(c.channel))}</span>${c.status === 'human' ? '<span class="pill warn">com atendente</span>' : '<span class="pill ok">bot</span>'}<span class="spacer"></span>
          ${can('inbox.reply') ? (c.status === 'human' ? `<button data-act="conv-status" data-id="${esc(c.id)}" data-s="bot">Devolver ao bot</button>` : `<button data-act="conv-status" data-id="${esc(c.id)}" data-s="human">Assumir conversa</button>`) : ''}</div>
          <div class="chat" style="height:460px"><div class="log">${messages.map(m => `<div class="msg ${m.role === 'user' ? 'user' : m.role}"${m.role === 'system' ? '' : ' translate="no"'}>${md(m.text)}${m.agent_slug ? `<div class="sub" style="margin-top:4px">${esc(m.agent_slug)}</div>` : ''}</div>`).join('')}</div>
          ${can('inbox.reply') ? (c.channel === 'email'
            ? `<form class="stack" data-form="reply" data-id="${esc(c.id)}"><textarea name="text" rows="5" maxlength="4000" required placeholder="Escreva ao lead. Sai no mesmo fio de e-mail, assinado por você." aria-label="Resposta por e-mail"></textarea><div class="row"><span class="sub">Enviar assume a conversa: o agente para até você devolver.</span><span class="spacer"></span><button class="primary">Enviar e-mail</button></div></form>`
            : `<form class="row" data-form="reply" data-id="${esc(c.id)}"><input name="text" placeholder="Responder como atendente…" autocomplete="off"><button class="primary">Enviar</button></form>`) : ''}</div>`
        break
      }
      case 'conv-filter': state.convChannel = el.dataset.channel; refresh(); break
      case 'card-allow-call': if (confirm('Liberar a agenda para este lead? Ele recebe o link quando disser por e-mail que quer implementar, mesmo sem a empresa confirmada.')) { await api('PUT', `/tenants/${t.id}/cards/${el.dataset.id}`, { action: 'allow_call' }); toast('Agenda liberada para este lead.'); document.querySelector('.modal-back')?.remove(); refresh() } break
      case 'conv-status': await api('POST', `/tenants/${t.id}/conversations/${el.dataset.id}/status`, { status: el.dataset.s }); track('conversation_taken', { to: el.dataset.s === 'human' ? 'human' : 'bot' }); toast(el.dataset.s === 'human' ? 'Você assumiu: o bot para de responder.' : 'Conversa devolvida ao bot.'); refresh(); break
      case 'card-new': {
        const agents = t.draft.agents ?? []
        if (!agents.length) return toast('Crie um agente antes de abrir um card.', true)
        modal(`<h2>Novo card</h2><form class="stack" data-form="card-new">
          <label class="field">Título<input name="title" required maxlength="200"></label>
          <label class="field">Briefing<textarea name="brief" maxlength="4000" placeholder="O que o agente deve fazer"></textarea></label>
          <label class="field">Agente<select name="assigneeSlug">${agents.map(a => `<option value="${esc(a.slug)}">${esc(a.name)}${a.internal ? ' · só no quadro' : ''}</option>`).join('')}</select></label>
          <div class="row"><label class="field">Máximo de e-mails<input name="maxAttempts" type="number" min="1" max="10" value="3"></label>
            <label class="field">Horas entre tentativas<input name="retryHours" type="number" min="1" max="168" value="24"></label></div>
          <div class="row"><span class="spacer"></span><button data-close type="button">Cancelar</button><button class="primary">Criar</button></div></form>`)
        break
      }
      case 'lead-import': importLeadsModal(t); break
      case 'lead-new': modal(`<h2>Adicionar contato</h2><form class="stack" data-form="lead-new">
          <label class="field">Nome<input name="name" maxlength="120" required></label>
          <label class="field">E-mail<input name="email" type="email"></label>
          <label class="field">Telefone ou WhatsApp<input name="phone" type="tel" placeholder="11 99999-9999"></label>
          <label class="field">Empresa<input name="company" maxlength="120"></label>
          <label class="field">Interesse<input name="interest" maxlength="300"></label>
          ${contactFields(t)}
          <div class="row"><span class="spacer"></span><button data-close type="button">Cancelar</button><button class="primary">Adicionar</button></div></form>`); break
      case 'lead-remove': modal(`<h2>Remover ${esc(el.dataset.name)}</h2><form class="stack" data-form="lead-remove" data-id="${esc(el.dataset.id)}">
          <div>O card dele no quadro é encerrado e o agente não escreve mais para este contato, mesmo que ele volte em outra lista. Você pode restaurar depois.</div>
          <label class="field">Motivo<select name="reason"><option>E-mail fraudulento</option><option>Empresa falsa</option><option>Pediu para não receber contato</option><option>Fora do perfil</option><option>Outro</option></select></label>
          <label class="field">Detalhe (opcional)<input name="detail" maxlength="150"></label>
          <div class="row"><span class="spacer"></span><button data-close type="button">Cancelar</button><button class="primary danger">Remover</button></div></form>`); break
      case 'lead-restore': await api('POST', `/tenants/${t.id}/leads/${el.dataset.id}/restore`); toast('Lead de volta à lista. Um card encerrado só reabre se você quiser.'); refresh(); break
      case 'leads-contact': {
        const ids = [...document.querySelectorAll('[data-lead]:checked')].map(b => b.dataset.lead)
        modal(`<h2>Acionar agente para ${num(ids.length)} ${ids.length === 1 ? 'lead' : 'leads'}</h2><form class="stack" data-form="leads-contact" data-ids="${esc(ids.join(','))}">
          <div>O agente escreve por e-mail para cada um, aos poucos, e o andamento aparece no Quadro.</div>
          <label class="field" style="max-width:220px">Novos contatos por dia<input name="perDay" type="number" min="1" max="200" value="20"></label>
          <div class="row"><span class="spacer"></span><button data-close type="button">Cancelar</button><button class="primary">Acionar</button></div></form>`)
        break
      }
      case 'card-open': await openCard(t, el.dataset.id); break
      case 'card-run-now': {
        await api('PUT', `/tenants/${t.id}/cards/${el.dataset.id}`, { runNow: true })
        toast('O agente pega este card no próximo ciclo (até 1 minuto).')
        document.querySelector('.modal-back')?.remove()
        refresh()
        break
      }
      case 'plugin-connect': {
        const { url } = await api('POST', `/tenants/${t.id}/plugins/${el.dataset.id}/connect`)
        location.href = url
        break
      }
      case 'plugin-disconnect': if (confirm('Desconectar esta conta? Os agentes deste cliente param de usá-la na hora.')) { await api('POST', `/tenants/${t.id}/plugins/${el.dataset.id}/disconnect`); toast('Conta desconectada.'); refresh() } break
      case 'member-remove': if (confirm('Remover o acesso desta pessoa a este cliente?')) { await api('DELETE', `/tenants/${t.id}/members/${el.dataset.id}`); refresh() } break
      case 'rollback': if (confirm(`Voltar a estável para a v${el.dataset.v}? O rascunho não muda.`)) { await api('POST', `/tenants/${t.id}/rollback`, { version: Number(el.dataset.v) }); track('rollout_changed', { action: 'rollback', lane: 'stable' }); toast(`Estável de volta para v${el.dataset.v}.`); refresh() } break
      case 'user-token': { const r = await api('POST', `/global/users/${el.dataset.id}/token`); showToken(r.token); break }
      case 'user-delete': if (confirm('Remover este usuário de toda a plataforma?')) { await api('DELETE', `/global/users/${el.dataset.id}`); refresh() } break
    }
  } catch (err) { toast(err.message, true) }
})

document.addEventListener('change', async e => {
  const el = e.target
  if (el.dataset.act === 'gplugin-mode') {
    const id = el.closest('[data-gplugin]').dataset.gplugin
    const why = {
      blocked: 'O plugin some de todos os clientes e para de funcionar agora.',
      available: 'Clientes existentes mantêm o estado atual. Clientes novos começam com ele desligado.',
      default_on: 'Clientes existentes mantêm o estado atual. Clientes novos começam com ele ligado.',
      required: 'O plugin passa a funcionar em TODOS os clientes agora, sem opção de desligar.',
    }[el.value]
    if (!confirm(`${NETWORK_MODE_LABELS[el.value][0]}\n\n${why}`)) { refresh(); return }
    try { await api('PUT', `/global/plugins/${id}`, { mode: el.value }); track('plugin_policy', { plugin: id, mode: el.value }); toast('Estado do plugin salvo na rede.') } catch (err) { toast(err.message, true) }
    refresh()
    return
  }
  if (el.dataset.act !== 'member-role') return
  try { await api('POST', `/tenants/${state.tenant.id}/members`, { email: el.dataset.email, name: el.dataset.name, role: el.value }); toast('Papel atualizado.') } catch (err) { toast(err.message, true); refresh() }
})

function showToken(token) {
  modal(`<h2>Token de API</h2><p class="sub">Para integrações que chamam a API (não serve para entrar no Studio). Ele aparece só agora; tokens anteriores desta pessoa deixam de valer.</p><input readonly value="${esc(token)}"><div class="row"><span class="spacer"></span><button data-close class="primary">Pronto</button></div>`, m => {
    const input = m.querySelector('input')
    input.addEventListener('focus', () => input.select())
  })
}

document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-form]')
  if (!f) return
  e.preventDefault()
  const t = state.tenant
  const fd = new FormData(f)
  try {
    switch (f.dataset.form) {
      case 'accept-invite': {
        if (fd.get('password') !== fd.get('confirm')) throw new Error('as senhas não conferem')
        const token = location.hash.slice('#/convite/'.length)
        const res = await fetch('/press/v1/auth/invite/accept', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: fd.get('password') }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
        state.token = data.token; localStorage.setItem('press.token', state.token); state.me = null
        history.replaceState(null, '', location.pathname + '#/')
        track('invite_accepted')
        await render(); toast('Senha criada. Bem-vindo!'); break
      }
      case 'first-access': {
        if (fd.get('password') !== fd.get('confirm')) throw new Error('as senhas não conferem')
        const code = new URLSearchParams(location.hash.split('?')[1] ?? '').get('codigo') ?? ''
        const res = await fetch('/press/v1/auth/first-access', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `erro ${res.status}`)
        state.token = data.token; localStorage.setItem('press.token', state.token); state.me = null
        history.replaceState(null, '', `${location.pathname}#/g/modelos`)
        track('first_access')
        await render(); toast('Conta criada. Agora cole a chave da API do seu provedor.'); break
      }
      case 'provider-key': {
        const r = await api('PUT', `/global/provider-keys/${f.dataset.env}`, { key: fd.get('key') })
        state.meta = await api('GET', '/meta')
        toast(r.llmMode === 'online' ? 'Chave salva. O provedor já está ligado.' : 'Chave salva.')
        refresh(); break
      }
      case 'login-password': {
        const res = await fetch('/press/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `erro ${res.status}`)
        state.token = data.token; localStorage.setItem('press.token', state.token); state.me = null; track('signed_in'); await render(); break
      }
      case 'my-password': {
        if (fd.get('password') !== fd.get('confirm')) throw new Error('as senhas não conferem')
        await api('POST', '/me/password', { current: fd.get('current') || undefined, password: fd.get('password') })
        document.querySelector('.modal-back')?.remove(); state.me = null; toast('Senha atualizada.'); break
      }
      case 'user-password': {
        await api('POST', `/global/users/${f.dataset.id}/password`, { password: fd.get('password') })
        document.querySelector('.modal-back')?.remove(); toast('Senha definida. As sessões anteriores dessa pessoa foram encerradas.'); break
      }
      case 'pg': { const input = $('#pg-text'); const v = input.value; input.value = ''; await playground(v); break }
      case 'assistant': { const input = $('#as-text'); const v = input.value; input.value = ''; await assistantSend(v); break }
      case 'kb-search': await kbSearch(); break
      case 'reply': await api('POST', `/tenants/${t.id}/conversations/${f.dataset.id}/reply`, { text: fd.get('text') }); track('attendant_replied'); toast('Resposta enviada.'); document.querySelector(`[data-act="open-conv"][data-id="${f.dataset.id}"]`)?.click(); break
      case 'lead-new':
      case 'lead-import': {
        const one = f.dataset.form === 'lead-new'
        const leads = one ? [Object.fromEntries(['name', 'email', 'phone', 'company', 'interest'].map(k => [k, fd.get(k)]))] : f.leads
        if (!leads) return
        if (one && !fd.get('email') && !fd.get('phone')) throw new Error('informe um e-mail ou um telefone')
        await busy(f.querySelector('.primary'), async () => {
          // A failure half way leaves some leads stored: the list behind shows them, and sending again skips them.
          try {
            const msg = await saveLeads(t, leads, one ? 'manual' : 'import', fd)
            document.querySelector('.modal-back')?.remove()
            toast(msg, msg.startsWith('0 '))
          } finally { refresh() }
        })
        break
      }
      case 'lead-remove':
        await api('POST', `/tenants/${t.id}/leads/${f.dataset.id}/remove`, { reason: [fd.get('reason'), fd.get('detail')].filter(Boolean).join(': ') })
        document.querySelector('.modal-back')?.remove()
        toast('Lead removido. O agente não entra mais em contato.')
        refresh()
        break
      case 'leads-contact':
        await busy(f.querySelector('.primary'), async () => {
          const n = await contactLeads(t, f.dataset.ids.split(','), fd.get('perDay'))
          document.querySelector('.modal-back')?.remove()
          toast(`${num(n)} ${n === 1 ? 'lead' : 'leads'} na fila do agente.`)
          refresh()
        })
        break
      case 'card-new': {
        const hours = Number(fd.get('retryHours')) || 24
        await api('POST', `/tenants/${t.id}/cards`, { title: fd.get('title'), brief: fd.get('brief'), assigneeSlug: fd.get('assigneeSlug'), maxAttempts: Number(fd.get('maxAttempts')), retryMinutes: hours * 60 })
        document.querySelector('.modal-back')?.remove()
        toast('Card em A fazer. O agente começa no próximo ciclo.')
        refresh()
        break
      }
      case 'invite': {
        const r = await api('POST', `/tenants/${t.id}/members`, { email: fd.get('email'), name: fd.get('name') || fd.get('email'), role: fd.get('role'), issueInvite: true })
        track('member_invited', { role: String(fd.get('role') || 'editor') })
        if (r.invitePath) showInvite(r, fd.get('name') || fd.get('email'))
        else toast('Esta pessoa já tem acesso à plataforma: ela passa a ver este cliente quando entrar.')
        refresh()
        break
      }
      case 'plugin-settings': {
        const p = t.plugins.find(x => x.id === f.dataset.id)
        const settings = {}
        for (const fld of p.settingsSchema) {
          if (fld.locked) continue
          const v = fld.type === 'boolean' ? f.elements[fld.key].checked : f.elements[fld.key].value
          // A value still equal to what the network gives stays inherited: saving must not freeze it here.
          const inherited = fld.networkValue ?? fld.default ?? (fld.type === 'boolean' ? false : '')
          if (p.settings[fld.key] === undefined && String(v) === String(inherited)) continue
          settings[fld.key] = v
        }
        await api('PUT', `/tenants/${t.id}/plugins/${p.id}`, { settings })
        toast('Configurações salvas.')
        refresh()
        break
      }
      case 'gplugin-settings': {
        const settings = {}
        for (const el of f.elements) if (el.name) settings[el.name] = el.type === 'checkbox' ? el.checked : el.value
        const locked = [...f.querySelectorAll('[data-lock]')].filter(x => x.checked).map(x => x.dataset.lock)
        await api('PUT', `/global/plugins/${f.dataset.id}`, { settings, locked })
        toast('Configuração da rede salva.')
        refresh()
        break
      }
      case 'grules': {
        const rules = String(fd.get('rules') ?? '').split('\n').map(x => x.trim()).filter(Boolean)
        await api('PUT', '/global/rules', { rules })
        toast('Regras da rede salvas para todos os clientes.')
        break
      }
      case 'client-rules': {
        const rules = String(fd.get('rules') ?? '').split('\n').map(x => x.trim()).filter(Boolean)
        await saveBranch('rules', s => { if (rules.length) s.rules = rules; else delete s.rules }, 'Regras salvas no rascunho. Os clientes ainda não veem.', { then: `#/t/${t.slug}/regras` })
        break
      }
      case 'policy': {
        const models = fd.getAll('model')
        const policy = {
          ...(fd.get('monthlyBudgetUsd') ? { monthlyBudgetUsd: Number(fd.get('monthlyBudgetUsd')) } : {}),
          ...(fd.get('maxStepsPerTurn') ? { maxStepsPerTurn: Number(fd.get('maxStepsPerTurn')) } : {}),
          ...(models.length && models.length < f.querySelectorAll('[name=model]').length ? { allowedModels: models } : {}),
          ...(fd.get('reasoningEffort') ? { reasoningEffort: fd.get('reasoningEffort') } : {}),
          deniedTools: fd.getAll('deny'), lockedPlugins: fd.getAll('lock'),
          ...(fd.get('requireReleaseReview') ? { requireReleaseReview: true } : {}),
          ...(fd.get('allowSelfApproval') ? { allowSelfApproval: true } : {}),
          releaseTrack: fd.get('releaseTrack') || 'stable',
          releasePercent: fd.get('releaseTrack') === 'stable' ? 100 : Number(fd.get('releasePercent') || 10),
          releaseMode: fd.get('releaseMode') === 'advanced' ? 'advanced' : 'simple',
        }
        await api('PUT', `/tenants/${t.id}/policy`, { policy })
        toast('Política salva. Vale a partir da próxima mensagem.')
        refresh()
        break
      }
      case 'gpolicy': {
        const list = k => String(fd.get(k) ?? '').split(',').map(x => x.trim()).filter(Boolean)
        const policy = {
          allowedModels: list('allowedModels'), tiers: { small: fd.get('tier_small'), large: fd.get('tier_large') },
          maxMonthlyBudgetUsd: Number(fd.get('maxMonthlyBudgetUsd')), defaultMonthlyBudgetUsd: Number(fd.get('defaultMonthlyBudgetUsd')),
          maxStepsPerTurn: Number(fd.get('maxStepsPerTurn')), reasoningEffort: fd.get('reasoningEffort'),
          deniedTools: list('deniedTools'), egressAllowlist: list('egressAllowlist'), allowPrivateUrls: fd.get('allowPrivateUrls') === 'on',
          requireReleaseReview: fd.get('requireReleaseReview') === 'on', allowSelfApproval: fd.get('allowSelfApproval') === 'on',
          releaseTrack: fd.get('releaseTrack') || 'stable',
          releasePercent: (fd.get('releaseTrack') || 'stable') === 'stable' ? 100 : Number(fd.get('releasePercent') || 10),
          releaseMode: fd.get('releaseMode') === 'advanced' ? 'advanced' : 'simple',
        }
        await api('PUT', '/global/policy', { policy })
        toast('Limites da rede salvos para todos os clientes.')
        break
      }
      case 'glicense': {
        const key = String(fd.get('key') ?? '').trim()
        if (!key) { toast('Cole a chave de licença.', true); break }
        await api('PUT', '/global/license', { key })
        state.meta = await api('GET', '/meta')
        toast('Chave de licença salva.')
        refresh()
        break
      }
      case 'guser': { const r = await api('POST', '/global/users', { email: fd.get('email'), name: fd.get('name') || fd.get('email'), globalRole: fd.get('globalRole') || null, issueInvite: true }); showInvite(r, fd.get('name') || fd.get('email')); refresh(); break }
    }
  } catch (err) { toast(err.message, true) }
})

render()
