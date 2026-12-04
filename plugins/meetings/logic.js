import { createHash, randomBytes } from 'node:crypto'
import { googleJson, PRODUCT } from '../../packages/core/src/sdk.js'

/** Which of the client's e-mail templates this attempt uses. */
export function templateFor(card) {
  if (card?.thread?.wake === 'reply') return 'reply'
  return Number(card?.emails_sent ?? 0) > 0 ? 'followup' : 'first'
}

/** `emails_sent` counts the ones since the last reply; `maxTotal` ends a conversation that goes nowhere. */
export function canSend(card, maxTotal = 20) {
  if (!card?.thread?.email) return { error: 'lead sem e-mail' }
  if (card.thread.blocked) return { error: `não escreva mais para este endereço: ${card.thread.blocked}` }
  if (card.thread.booked) return { error: 'a conversa já está marcada: não escreva' }
  if (card.lane !== 'doing') return { error: 'um e-mail por execução: este card já foi respondido. Só kanban_report.' }
  if (Number(card.emails_sent ?? 0) >= Number(card.max_attempts ?? 0)) return { error: 'máximo de e-mails sem resposta: encerre com kanban_move failed' }
  if (Number(card.thread.totalEmails ?? 0) >= maxTotal) return { error: 'limite de e-mails desta conversa: encerre com kanban_move failed e relate para uma pessoa assumir' }
  return { ok: true }
}

export function slotTaken(slot, busy) {
  const a = new Date(slot.start).getTime()
  const b = new Date(slot.end).getTime()
  return (busy ?? []).some(x => a < new Date(x.end).getTime() && b > new Date(x.start).getTime())
}

export function rfc822({ from, to, subject, text, html }) {
  const boundary = `press_${randomBytes(12).toString('hex')}`
  const type = html ? `Content-Type: multipart/alternative; boundary="${boundary}"` : 'Content-Type: text/plain; charset=UTF-8'
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(String(subject).slice(0, 120)).toString('base64')}?=`,
    'MIME-Version: 1.0',
    type,
    ...(html ? [] : ['Content-Transfer-Encoding: 8bit']),
  ]
  if (html) {
    const part = (kind, v) => [`--${boundary}`, `Content-Type: text/${kind}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', Buffer.from(String(v ?? '')).toString('base64').replace(/.{76}/g, '$&\r\n')]
    return Buffer.from([...headers, '', ...part('plain', text), ...part('html', html), `--${boundary}--`, ''].join('\r\n')).toString('base64url')
  }
  const body = String(text ?? '').replace(/\r?\n/g, '\r\n')
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`).toString('base64url')
}

export function plainFromPayload(payload) {
  if (!payload) return ''
  if (payload.mimeType === 'text/plain' && payload.body?.data) return Buffer.from(payload.body.data, 'base64url').toString('utf8')
  for (const part of payload.parts ?? []) {
    const text = plainFromPayload(part)
    if (text) return text
  }
  if (payload.body?.data && String(payload.mimeType ?? '').startsWith('text/')) return Buffer.from(payload.body.data, 'base64url').toString('utf8')
  return ''
}

export function threadMessages(thread) {
  return (thread?.messages ?? []).map(m => {
    const headers = Object.fromEntries((m.payload?.headers ?? []).map(h => [String(h.name).toLowerCase(), h.value]))
    return { id: m.id, from: headers.from ?? '', date: headers.date ?? '', text: plainFromPayload(m.payload).slice(0, 2000),
      ...((headers['auto-submitted'] && !/^no\b/i.test(headers['auto-submitted'])) || headers['x-autoreply'] ? { auto: true } : {}) }
  })
}

/** Inbound messages we have not already woken the agent for. */
export function inboundIds(messages, wokeIds, ownEmail) {
  const known = new Set(wokeIds ?? [])
  const own = String(ownEmail ?? '').toLowerCase()
  return (messages ?? []).filter(m => m?.id && !known.has(m.id) && !(own && String(m.from ?? '').toLowerCase().includes(own)))
}

function zoneParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date)
  const g = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]))
  return { y: Number(g.year), m: Number(g.month), d: Number(g.day), h: Number(g.hour) % 24, min: Number(g.minute) }
}

function zoneOffset(date, timeZone) {
  const p = zoneParts(date, timeZone)
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - Math.floor(date.getTime() / 60_000) * 60_000
}

function zonedTime(y, m, d, h, min, timeZone) {
  const guess = Date.UTC(y, m - 1, d, h, min)
  const utc = guess - zoneOffset(new Date(guess), timeZone)
  return new Date(guess - zoneOffset(new Date(utc), timeZone))
}

function addCivilDays(y, m, d, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

/**
 * Up to `count` free slots inside working hours, skipping weekends and `busy` intervals.
 * `busy[].start/end` are ISO timestamps.
 */
export function proposeSlots({ busy = [], now = Date.now(), timeZone = PRODUCT.timezone, language = PRODUCT.language, startHour = 9, endHour = 18, slotMinutes = 30, days = 5, count = 3 } = {}) {
  const step = Math.min(120, Math.max(15, slotMinutes))
  const slots = []
  const today = zoneParts(new Date(now), timeZone)
  for (let i = 0; i < days && slots.length < count; i++) {
    const day = addCivilDays(today.y, today.m, today.d, i)
    const noon = zonedTime(day.y, day.m, day.d, 12, 0, timeZone)
    const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(noon)
    if (wd === 'Sat' || wd === 'Sun') continue
    for (let mins = startHour * 60; mins + step <= endHour * 60 && slots.length < count; mins += step) {
      const slotStart = zonedTime(day.y, day.m, day.d, Math.floor(mins / 60), mins % 60, timeZone)
      const slotEnd = new Date(slotStart.getTime() + step * 60_000)
      if (slotStart.getTime() < now + 30 * 60_000) continue
      const slot = {
        id: createHash('sha256').update(slotStart.toISOString()).digest('hex').slice(0, 12),
        start: slotStart.toISOString(),
        end: slotEnd.toISOString(),
        label: new Intl.DateTimeFormat(language, { timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(slotStart),
      }
      if (!slotTaken(slot, busy)) slots.push(slot)
    }
  }
  return slots
}

export async function sendGmail(fetchFn, token, { raw, threadId }) {
  return googleJson(fetchFn, token, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', body: { raw, ...(threadId ? { threadId } : {}) },
  })
}
