/**
 * Resend: sends the card's e-mails and receives the replies.
 *
 * Every e-mail carries `Reply-To: card-<id>@<reply domain>`, so a reply finds
 * its card by the address it was sent to. Resend posts `email.received` (no
 * body) to /press/channels/resend/<slug>; the body is read from its API.
 * @module
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { htmlTokens, isHome, PRODUCT } from '../../packages/core/src/sdk.js'

const API = 'https://api.resend.com'
const TOLERANCE_S = 300
const CARD_ADDRESS = /card-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})@([a-z0-9.-]+)/i

const ENV_KEYS = ['resend_api_key', 'resend_from', 'resend_forward_to', 'resend_reply_domain', 'resend_webhook_secret']

/**
 * The product's own client (`home` in config/product.yaml) may take Resend from the environment:
 * each setting's name in upper case (the Vercel integration sets the key).
 * No other client does: it would send from the platform's account.
 */
export function withResendEnv(slug, settings, env = process.env) {
  if (!isHome(slug) || settings?.resend_api_key) return settings
  const out = { ...settings }
  for (const key of ENV_KEYS) out[key] ||= env[key.toUpperCase()]
  return out
}

/** @returns {'resend' | 'gmail'} */
export function mailerOf(settings) { return settings?.resend_api_key ? 'resend' : 'gmail' }

/** Settings still empty. Without the reply half the agent would keep writing to someone who already answered. */
export function resendMissing(settings) {
  return ['resend_from', 'resend_reply_domain', 'resend_webhook_secret'].filter(k => !String(settings?.[k] ?? '').trim())
}

const replyDomain = settings => String(settings?.resend_reply_domain ?? '').trim().replace(/^@/, '').toLowerCase()

export function replyAddress(card, settings) { return `card-${card.id}@${replyDomain(settings)}` }

/** @returns {string | undefined} the card id a received e-mail was addressed to */
export function cardIdFrom(data, settings) {
  for (const address of [data?.to, data?.received_for, data?.cc].flat()) {
    const m = CARD_ADDRESS.exec(String(address ?? ''))
    if (m && m[2].toLowerCase() === replyDomain(settings)) return m[1].toLowerCase()
  }
  return undefined
}

/** Svix signature over the raw body: HMAC-SHA256 of `id.timestamp.body`. */
export function verifyWebhook(secret, headers, raw, now = Date.now()) {
  const id = String(headers['svix-id'] ?? '')
  const ts = String(headers['svix-timestamp'] ?? '')
  const key = Buffer.from(String(secret ?? '').trim().replace(/^whsec_/, ''), 'base64')
  if (!key.length || !id || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false
  const want = createHmac('sha256', key).update(`${id}.${ts}.`).update(raw).digest()
  return String(headers['svix-signature'] ?? '').split(' ').some(entry => {
    if (!entry.startsWith('v1,')) return false
    const got = Buffer.from(entry.slice(3), 'base64')
    return got.length === want.length && timingSafeEqual(got, want)
  })
}

async function resendJson(fetchFn, apiKey, path, { method = 'GET', headers, body } = {}) {
  const res = await fetchFn(`${API}${path}`, {
    method,
    // Resend refuses a request without a User-Agent.
    headers: { authorization: `Bearer ${apiKey}`, 'user-agent': PRODUCT.service, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(String(data?.message || data?.name || `HTTP ${res.status}`).slice(0, 300)), { code: data?.name })
  return data
}

/**
 * The idempotency key is card + attempt: if the send worked but the card was
 * not saved, the next try cannot mail the lead a second time.
 */
export function sendResend(fetchFn, settings, { card, subject, text, html, inReplyTo }) {
  return resendJson(fetchFn, settings.resend_api_key, '/emails', {
    method: 'POST',
    headers: { 'idempotency-key': `card-${card.id}-${Number(card.thread.totalEmails ?? card.emails_sent ?? 0) + 1}` },
    body: {
      from: settings.resend_from, to: [card.thread.email], reply_to: replyAddress(card, settings), subject, text, ...(html ? { html } : {}),
      tags: [{ name: 'card', value: card.id }],
      ...(inReplyTo ? { headers: { 'In-Reply-To': inReplyTo, References: inReplyTo } } : {}),
    },
  })
}

/** Text of an e-mail's HTML, in one pass: no `<` survives, and a hostile body cannot make a pattern rescan it. */
export function htmlToText(html) {
  let out = ''
  for (const t of htmlTokens(html, { skip: ['style', 'script'] })) {
    if (t.text !== undefined) out += t.text
    else if (t.tag === 'br' || (t.close && (t.tag === 'p' || t.tag === 'div'))) out += '\n'
  }
  return out.replace(/&nbsp;/g, ' ')
}

/** Body of a received e-mail. Needs an API key with full access. */
export async function receivedEmail(fetchFn, settings, emailId) {
  const mail = await resendJson(fetchFn, settings.resend_api_key, `/emails/receiving/${encodeURIComponent(emailId)}`)
  const headers = Object.fromEntries(Object.entries(mail.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
  const text = mail.text || htmlToText(mail.html)
  return {
    // DMARC ties the From domain to who really sent it.
    authentic: mail.authentication?.dmarc === 'pass',
    original: mail, from: String(mail.from ?? ''), messageId: mail.message_id || null, text: text.trim().slice(0, 2000),
    // Out-of-office and the like: kept on the card, but nobody answered.
    auto: (!!headers['auto-submitted'] && !/^no\b/i.test(headers['auto-submitted'])) || !!headers['x-autoreply'],
  }
}

const bare = address => (/<([^>]+)>/.exec(String(address ?? ''))?.[1] ?? String(address ?? '')).trim().toLowerCase()

/** Was this e-mail written to the sender address itself (not to a card)? */
export function toSender(data, settings) {
  const own = bare(settings.resend_from)
  return !!own && [data?.to, data?.received_for, data?.cc].flat().some(a => bare(a) === own)
}

/** Copy a received e-mail to the person behind the sender address. Answering it writes to the original author. */
export async function forwardEmail(fetchFn, settings, emailId, mail) {
  const to = bare(settings.resend_forward_to)
  // Never bounce our own mail around.
  if (!to || [to, bare(settings.resend_from)].includes(bare(mail.from))) return
  const { subject, text, html, attachments } = mail.original
  const files = attachments?.length ? (await resendJson(fetchFn, settings.resend_api_key, `/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=100`)).data ?? [] : []
  try {
    await resendJson(fetchFn, settings.resend_api_key, '/emails', {
      method: 'POST',
      headers: { 'idempotency-key': `forward-${emailId}` },
      body: {
        from: settings.resend_from, to: [to], reply_to: mail.from, subject: subject || '(sem assunto)',
        text: `De: ${mail.from}\n\n${text || mail.text}`, ...(html ? { html } : {}),
        ...(files.length ? { attachments: files.map(f => ({ path: f.download_url, filename: f.filename || 'anexo', content_type: f.content_type, ...(f.content_id ? { content_id: f.content_id } : {}) })) } : {}),
      },
    })
  } catch (e) {
    // A redelivery after a successful forward: the signed attachment links changed, the mail did not.
    if (e.code !== 'invalid_idempotent_request') throw e
  }
}

const icsText = v => String(v ?? '').replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n')
const icsTime = iso => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '')
/** RFC 5545: a line has at most 75 octets; 36 characters stay under it even when accented. */
const fold = line => line.match(/.{1,36}/gsu).join('\r\n ')

/** An invitation any calendar understands. The organizer is the sender address, so answers reach its person. */
export function inviteIcs({ uid, start, end, summary, link, organizer, attendee, now = new Date().toISOString() }) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${PRODUCT.name.replace(/[^\w -]/g, '')}//Meetings//PT`, 'CALSCALE:GREGORIAN', 'METHOD:REQUEST',
    'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${icsTime(now)}`, `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(end)}`, 'SEQUENCE:0', 'STATUS:CONFIRMED',
    `SUMMARY:${icsText(summary)}`, ...(link ? [`LOCATION:${icsText(link)}`] : []),
    `ORGANIZER:mailto:${bare(organizer)}`, `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${bare(attendee)}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n'
}

/** One invitation per person: the lead does not see the owner's private address. `mail` is its rendered body. */
export async function sendInvite(fetchFn, settings, { card, slot, to, who, summary, mail }) {
  const link = settings.meeting_link
  const ics = inviteIcs({ uid: `card-${card.id}-${slot.id}@${replyDomain(settings)}`, start: slot.start, end: slot.end, summary, link, organizer: settings.resend_from, attendee: to })
  try {
    return await resendJson(fetchFn, settings.resend_api_key, '/emails', {
      method: 'POST',
      headers: { 'idempotency-key': `invite-${card.id}-${slot.id}-${who}` },
      body: {
        from: settings.resend_from, to: [to], subject: `Convite: ${summary} (${slot.label})`,
        ...mail,
        attachments: [{ filename: 'convite.ics', content: Buffer.from(ics).toString('base64'), content_type: 'text/calendar; charset=utf-8; method=REQUEST' }],
        ...(who === 'lead' ? { tags: [{ name: 'card', value: card.id }] } : {}),
      },
    })
  } catch (e) {
    // A retry of an invitation that already left.
    if (e.code !== 'invalid_idempotent_request') throw e
    return {}
  }
}

/** Tell the person who takes the call who is coming. */
export const sendBrief = (fetchFn, settings, { card, subject, mail, key = 'brief' }) => resendJson(fetchFn, settings.resend_api_key, '/emails', {
  method: 'POST', headers: { 'idempotency-key': `${key}-${card.id}` }, body: { from: settings.resend_from, to: [bare(settings.resend_forward_to)], subject, ...mail },
})

/** The card's e-mails, both directions, from its own timeline. */
export function eventMessages(events, from) {
  return events.filter(e => e.kind === 'email' || (e.kind === 'inbound' && e.detail?.text !== undefined)).map(e => ({
    id: e.detail.id, date: e.created_at, text: String(e.detail.text ?? '').slice(0, 2000),
    from: e.kind === 'email' ? from : e.detail.from, ...(e.detail.auto ? { auto: true } : {}),
  }))
}

/** A delivery event that means: never write to this address again. */
export function deadAddress(event) {
  if (event.type === 'email.complained') return 'O lead marcou o e-mail como spam.'
  if (event.type === 'email.suppressed') return 'O endereço está na lista de bloqueio do Resend.'
  if (event.type === 'email.bounced' && /^permanent$/i.test(event.data?.bounce?.type ?? '')) return 'O e-mail voltou: endereço inválido.'
  return undefined
}
