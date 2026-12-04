/**
 * The booking page: /press/agendar/<client>/<card>. The lead picks a free time
 * of the real calendar and it is booked at once. The card id is the secret of
 * the link, and the page opens only after the agent was allowed to send it.
 * @module
 */
import { createHash } from 'node:crypto'
import { emailPalette, translator, PRODUCT } from '../../packages/core/src/sdk.js'
import { proposeSlots } from './logic.js'

const DAYS = 14
/** Nobody books a call that starts in ten minutes. */
const NOTICE_MS = 120 * 60_000
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export const bookingUrl = (publicUrl, tenant, card) => `${publicUrl}/press/agendar/${tenant.slug}/${card.id}`
/** One event per card: a second click cannot create another (Google ids are a-v and 0-9). */
export const eventIdOf = card => `ap${createHash('sha256').update(card.id).digest('hex').slice(0, 40)}`

/** Every free time of the next two weeks. `busy` reads the calendar for that window. */
export async function freeSlots({ busy, settings: s, language, now = Date.now() }) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d)
  const taken = await busy({ timeMin: new Date(now).toISOString(), timeMax: new Date(now + (DAYS + 1) * 86_400_000).toISOString() })
  return proposeSlots({
    busy: taken, now: now + NOTICE_MS - 30 * 60_000, timeZone: s.timezone || PRODUCT.timezone, days: DAYS, count: 400, language,
    startHour: num(s.work_start, 9), endHour: num(s.work_end, 18), slotMinutes: num(s.slot_minutes, 30),
  })
}

/** @returns {{ slug: string, cardId: string } | undefined} */
export function readPath(url) {
  const [, , slug, cardId, ...rest] = new URL(url, 'http://x').pathname.split('/').filter(Boolean)
  return slug && UUID.test(cardId ?? '') && !rest.length ? { slug, cardId } : undefined
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** Works without JavaScript: each time is a form button, so a link scanner that opens the page books nothing. */
export function agendaPage({ spec, settings: s, slots = [], booked, notice, title, text }) {
  const c = emailPalette(spec?.theme ?? {})
  // The page speaks the CLIENT's language, not the browser's.
  const t = translator(spec?.language)
  const lang = /^(?:pt-BR|en|es)$/.test(spec?.language ?? '') ? spec.language : 'pt-BR'
  const timeZone = s?.timezone || PRODUCT.timezone
  const name = spec?.theme?.title || spec?.name || ''
  const fmt = (iso, o) => new Intl.DateTimeFormat(lang, { timeZone, ...o }).format(new Date(iso))
  const days = Map.groupBy(slots, x => fmt(x.start, { weekday: 'long', day: 'numeric', month: 'long' }))
  const minutes = Number(s?.slot_minutes) || 30
  const body = booked
    ? `<h1>${t('Conversa marcada')}</h1><p class="when">${esc(fmt(booked.start, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))}</p>${/^https:\/\//.test(booked.link ?? '') ? `<p><a class="go" href="${esc(booked.link)}">${t('Link da chamada')}</a></p>` : ''}<p>${t('O convite foi para o seu e-mail. Para mudar o horário, responda a qualquer e-mail nosso.')}</p>`
    : title ? `<h1>${esc(title)}</h1><p>${esc(text)}</p>`
    : `<h1>${t('Escolha o melhor horário')}</h1><p>${esc(t('Uma conversa de {minutes} minutos. Horários de {zone}.', { minutes, zone: timeZone.replace('America/Sao_Paulo', t('Brasília')) }))}</p>${notice ? `<p class="notice" role="alert">${esc(notice)}</p>` : ''}${
      slots.length ? `<form method="post">${[...days].map(([day, list]) => `<h2>${esc(day)}</h2><div class="times">${list.map(x => `<button name="slot" value="${esc(x.id)}">${esc(fmt(x.start, { hour: '2-digit', minute: '2-digit' }))}</button>`).join('')}</div>`).join('')}</form>` : `<p>${t('Não há horário livre nas próximas duas semanas. Responda ao e-mail que combinamos por lá.')}</p>`}`
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(name)} · ${t('Agendar conversa')}</title><style>
body{margin:0;background:${c.bg};color:${c.text};font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}main{max-width:640px;margin:0 auto;padding:32px 18px}
.card{background:${c.surface};border:1px solid ${c.line};border-top:4px solid ${c.accent};border-radius:14px;padding:26px 24px}.brand{font-weight:700;margin:0 4px 16px}
h1{font-size:24px;line-height:1.3;margin:0 0 8px}h2{font-size:15px;margin:22px 0 8px}h2::first-letter{text-transform:uppercase}p{margin:0 0 12px}.when{font-size:20px;font-weight:700}
.times{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px}button,.go{font:600 15px/1.2 inherit;font-family:inherit;min-height:44px;border:1px solid ${c.accent};border-radius:10px;background:${c.soft};color:${c.text};cursor:pointer}
button:hover,button:focus-visible,.go{background:${c.accent};color:${c.onAccent}}.go{display:inline-block;padding:13px 20px;min-height:0;text-decoration:none}.notice{border-left:4px solid ${c.accent};padding:8px 12px;background:${c.soft}}
</style></head><body><main><p class="brand">${esc(name)}</p><div class="card">${body}</div></main></body></html>`
}
