// White-label chat for one client. Theme comes from the client's published spec.
import { track } from '/analytics.js'
import { translateText } from './i18n-text.js'
const slug = location.pathname.split('/').filter(Boolean)[1]
const $ = id => document.getElementById(id)
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|$|[.,!?])/g, '$1<b>$2</b>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>').replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>')

// The fixed texts of this page speak the CLIENT's language (site.language), never the browser's.
// What the client wrote (title, welcome, starters, placeholder) is shown as written.
let catalog = {}
const t = text => translateText(text, catalog)
async function loadCatalog(language) {
  try {
    const res = await fetch(`/press/v1/i18n/${encodeURIComponent(language)}`)
    if (res.ok) catalog = await res.json()
  } catch { /* the page stays in Portuguese */ }
}

const key = `press.visitor.${slug}`
let visitor = localStorage.getItem(key)
if (!visitor) { visitor = crypto.randomUUID().replace(/-/g, ''); localStorage.setItem(key, visitor) }
let busy = false
/** slug → { name, avatar, color } from the published spec. */
let agents = new Map()
let multiAgent = false
/** Messages already on screen, so the handoff poll appends only what is new. */
let shown = 0
let pollTimer

const historyUrl = () => `/press/v1/history?site=${encodeURIComponent(slug)}&visitor=${visitor}`
const roleClass = r => (r === 'user' ? 'user' : r === 'human' ? 'human' : 'bot')

/** While a human attendant owns the conversation, their replies arrive by polling. */
function watchHandoff(on) {
  clearInterval(pollTimer)
  if (!on) return
  pollTimer = setInterval(async () => {
    if (busy || document.hidden) return
    const h = await fetch(historyUrl()).then(r => (r.ok ? r.json() : null)).catch(() => null)
    if (!h) return
    for (const m of h.messages.slice(shown)) if (m.role !== 'user') add(roleClass(m.role), md(m.text))
    shown = h.messages.length
    if (h.status !== 'human') watchHandoff(false)
  }, 5000)
}

function add(cls, html) {
  const el = document.createElement('div')
  el.className = `msg ${cls}`
  el.innerHTML = html
  $('log').append(el)
  $('log').scrollTop = $('log').scrollHeight
  return el
}

const isUrl = v => /^https:\/\//.test(v ?? '')
/** The agent's badge above its bubble: avatar, public name, own colour. */
function tagAgent(bubble, slug) {
  const a = agents.get(slug)
  if (!a || (!multiAgent && !a.avatar)) return
  const prev = bubble.previousElementSibling
  if (prev?.classList.contains('who') && prev.dataset.agent === slug) return
  if (prev?.classList.contains('who')) prev.remove()
  const who = document.createElement('div')
  who.className = 'who'
  who.dataset.agent = slug
  const initial = esc((a.name ?? '?').trim().charAt(0).toUpperCase())
  const av = isUrl(a.avatar) ? `<img src="${esc(a.avatar)}" alt="">` : esc(a.avatar || initial)
  who.innerHTML = `<span class="av">${av}</span><span>${esc(a.name)}</span>`
  if (a.color) { who.style.setProperty('--agent', a.color); bubble.style.setProperty('--agent', a.color); bubble.classList.add('tinted') }
  bubble.before(who)
}

async function send(text, skill, { starter = false } = {}) {
  if (busy || !text.trim()) return
  busy = true; $('send').disabled = true; $('chips').innerHTML = ''
  add('user', esc(text))
  const bubble = add('bot', '<span class="typing"><i></i><i></i><i></i></span>')
  let acc = ''
  let ok = true
  let handoff = false
  try {
    const res = await fetch('/press/v1/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: slug, visitor, text, skill }) })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? t('erro'))
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''
    for (;;) {
      const { value, done } = await reader.read(); if (done) break
      buf += dec.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i).split('\n').find(l => l.startsWith('data: ')); buf = buf.slice(i + 2)
        if (!line) continue
        const e = JSON.parse(line.slice(6))
        if (e.type === 'agent') tagAgent(bubble, e.agent)
        if (e.type === 'delta') { acc += e.text; bubble.innerHTML = md(acc) }
        if (e.type === 'transfer') { acc = ''; bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>' }
        if (e.type === 'handoff-active' || (e.type === 'done' && e.status === 'handoff')) handoff = true
        if (e.type === 'handoff-active') { bubble.className = 'msg note'; bubble.textContent = t('Mensagem recebida. Um atendente responde por aqui.'); watchHandoff(true) }
        if (e.type === 'done' && e.reply) { bubble.innerHTML = md(e.reply); if (e.status === 'handoff') watchHandoff(true) }
        $('log').scrollTop = $('log').scrollHeight
      }
    }
  } catch (err) { ok = false; bubble.className = 'msg note'; bubble.textContent = t(`Não foi possível responder agora (${t(err.message)}).`) }
  track('message_sent', { surface: 'page', starter, skill: Boolean(skill), ok, handoff })
  // Resync the count so the handoff poll does not repeat what this turn showed.
  const h = await fetch(historyUrl()).then(r => (r.ok ? r.json() : null)).catch(() => null)
  if (h) shown = h.messages.length
  busy = false; $('send').disabled = false; $('input').focus()
}

async function boot() {
  const res = await fetch(`/press/v1/site/${encodeURIComponent(slug)}?visitor=${visitor}`)
  if (!res.ok) { $('title').textContent = 'Assistente não encontrado'; $('form').remove(); return }
  const site = await res.json()
  await loadCatalog(site.language ?? 'pt-BR')
  document.title = t('Atendimento')
  $('input').placeholder = t('Escreva sua mensagem…')
  $('send').setAttribute('aria-label', t('Enviar'))
  $('disclaimer').textContent = t('Atendimento automático · as respostas podem conter erros')
  if (site.branding?.url?.startsWith('https://')) { $('powered').href = site.branding.url; $('powered').textContent = t(site.branding.text); $('powered').hidden = false }
  const th = site.theme ?? {}
  const root = document.documentElement
  if (th.accent) root.style.setProperty('--accent', th.accent)
  if (th.accent_2) root.style.setProperty('--accent-2', th.accent_2)
  if (th.mode !== 'dark' && th.background) root.style.setProperty('--bg', th.background)
  if (th.mode !== 'dark' && th.surface) root.style.setProperty('--surface', th.surface)
  if (th.mode !== 'dark' && th.text) root.style.setProperty('--text', th.text)
  root.dataset.mode = th.mode ?? 'light'
  root.dataset.font = th.font ?? 'system'
  root.dataset.radius = th.radius ?? 'default'
  // Brand type: a Google Fonts stylesheet (allowed by the chat CSP) and its family.
  if (/^https:\/\/fonts\.googleapis\.com\/css2?\?/.test(th.font_url ?? '')) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = th.font_url; document.head.append(link)
  }
  if (th.font_family) root.style.setProperty('--brand-font', `"${String(th.font_family).replace(/["\\]/g, '')}"`)
  agents = new Map((site.agents ?? []).map(a => [a.slug, a]))
  multiAgent = agents.size > 1
  root.lang = site.language ?? 'pt-BR'
  document.title = th.title ?? site.name
  $('title').textContent = th.title ?? site.name
  $('tagline').textContent = th.tagline ?? ''
  $('logo').textContent = (th.title ?? site.name).trim().charAt(0).toUpperCase()
  if (th.logo_url) $('logo').innerHTML = `<img src="${esc(th.logo_url)}" alt="" style="width:100%;height:100%;border-radius:12px;object-fit:cover">`
  if (th.placeholder) $('input').placeholder = th.placeholder
  if (site.status !== 'active') add('note', t('Este atendimento está temporariamente indisponível.'))

  const history = await fetch(historyUrl()).then(r => (r.ok ? r.json() : null)).catch(() => null) ?? { status: 'bot', messages: [] }
  shown = history.messages.length
  if (history.status === 'human') watchHandoff(true)
  if (history.messages.length) for (const m of history.messages) {
    const el = add(roleClass(m.role), m.role === 'user' ? esc(m.text) : md(m.text))
    if (m.role === 'assistant' && m.agent_slug) tagAgent(el, m.agent_slug)
  }
  else {
    if (th.welcome) add('bot', md(th.welcome))
    const starters = [...(site.skills ?? []).map(s => ({ label: s.label, prompt: s.prompt, skill: s.name })), ...(th.starters ?? []).map(s => ({ label: s, prompt: s }))].slice(0, 6)
    $('chips').innerHTML = starters.map((s, i) => `<button data-i="${i}">${esc(s.label)}</button>`).join('')
    $('chips').onclick = e => { const b = e.target.closest('button'); if (b) { const s = starters[Number(b.dataset.i)]; send(s.prompt, s.skill, { starter: true }) } }
  }
}

$('form').addEventListener('submit', e => { e.preventDefault(); const v = $('input').value; $('input').value = ''; send(v) })
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit() } })
boot()
