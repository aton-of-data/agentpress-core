import { createHmac, timingSafeEqual } from 'node:crypto'
import { definePressPlugin, pluginFetch, RateLimiter } from '../../packages/core/src/sdk.js'

/**
 * WhatsApp Cloud API channel. One webhook per client:
 *   GET/POST /press/channels/whatsapp/<slug>
 * Without an access token the client runs in SANDBOX: replies go to the
 * outbox table (visible in Studio) instead of Meta.
 *
 * Trust rules:
 *   - A client with an access token MUST have an app secret: every POST is
 *     then signature-checked. Without that, anyone who knows the URL could
 *     make the client's number message arbitrary people.
 *   - The verify token has no default; the GET handshake fails until the
 *     client sets one.
 */
const GRAPH = 'v27.0'
const MAX_BODY = 1_000_000
/** Meta re-delivers a webhook it thinks failed; remember recent message ids. */
const SEEN_LIMIT = 10_000
/** Webhook POSTs per client per minute, and messages per sender per minute (same default as the web chat visitor limit). */
const WEBHOOKS_PER_MINUTE = 120
const MESSAGES_PER_SENDER_PER_MINUTE = 10

export function verifySignature(appSecret, raw, header) {
  if (!appSecret) return false
  const expected = 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex')
  const a = Buffer.from(String(header ?? ''))
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function toWhatsApp(text) {
  return text.replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#{1,6}\s+/gm, '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1: $2')
}

export default definePressPlugin({
  id: 'channel_whatsapp',
  name: 'Canal WhatsApp',
  description: 'Recebe e responde mensagens pela WhatsApp Cloud API (Meta). Sem token, funciona em modo sandbox.',
  version: '1.1.0',
  category: 'canais',
  permissions: ['network:graph.facebook.com'],
  inject: ['webServer'],
  impliedBy: spec => !!spec.channels?.whatsapp?.enabled,
  settings: [
    { key: 'phone_number_id', label: 'Phone number ID', type: 'string' },
    { key: 'access_token', label: 'Access token (Meta)', type: 'secret' },
    { key: 'verify_token', label: 'Verify token do webhook', type: 'secret', help: 'Uma senha longa que você escolhe e repete no painel da Meta.' },
    { key: 'app_secret', label: 'App secret (assinatura)', type: 'secret', help: 'Obrigatório quando há access token.' },
  ],
  setup(ctx) {
    const press = ctx.press
    const settingsFor = tenant => press.registry.settingsFor(tenant, 'channel_whatsapp')
    const seen = new Set()
    const webhooksByTenant = new RateLimiter({ limit: WEBHOOKS_PER_MINUTE })
    const messagesBySender = new RateLimiter({ limit: MESSAGES_PER_SENDER_PER_MINUTE })
    const firstTime = id => {
      if (!id) return true
      if (seen.has(id)) return false
      seen.add(id)
      if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
      return true
    }

    async function deliver(tenant, to, text) {
      const s = settingsFor(tenant)
      const payload = { messaging_product: 'whatsapp', to, type: 'text', text: { body: toWhatsApp(text).slice(0, 4096) } }
      if (!s.access_token || !s.phone_number_id) { await press.store.addOutbox(tenant.id, 'whatsapp', to, payload, 'sandbox'); return }
      let ok = false
      try {
        const res = await pluginFetch(press, tenant, 'channel_whatsapp')(`https://graph.facebook.com/${GRAPH}/${encodeURIComponent(s.phone_number_id)}/messages`, {
          method: 'POST', headers: { authorization: `Bearer ${s.access_token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
        })
        ok = res.ok
        if (!ok) ctx.logger?.warn?.('whatsapp: %s send failed with HTTP %d', tenant.slug, res.status)
      } finally {
        await press.store.addOutbox(tenant.id, 'whatsapp', to, payload, ok ? 'sent' : 'failed')
      }
    }

    ctx.effect(() => press.registerChannel('whatsapp', {
      sendHuman: ({ tenant, conversation, text }) => deliver(tenant, conversation.external_id, text),
      style: [
        'Canal: WhatsApp. Escreva mensagens curtas (até 3 parágrafos curtos ou uma lista breve).',
        'Formatação do WhatsApp: *negrito* com um asterisco, sem tabelas, sem títulos com #, sem links em markdown.',
      ].join('\n'),
    }))

    async function handleMessages(tenant, body) {
      for (const entry of body.entry ?? []) for (const change of entry.changes ?? []) {
        const value = change.value ?? {}
        const names = Object.fromEntries((value.contacts ?? []).map(c => [c.wa_id, c.profile?.name]))
        for (const m of value.messages ?? []) {
          if (!firstTime(m.id)) continue
          const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title
          if (!text || !/^\d{6,20}$/.test(String(m.from ?? ''))) continue
          if (!messagesBySender.hit(`${tenant.id}:${m.from}`).ok) {
            ctx.logger?.warn?.('whatsapp: %s rate-limited sender %s; message %s dropped', tenant.slug, m.from, m.id)
            continue
          }
          try {
            const out = await press.runTurn({ tenant: press.store.getTenant(tenant.id), channel: 'whatsapp', externalId: m.from, contactName: names[m.from], text: String(text).slice(0, 4000) })
            if (out.reply) await deliver(tenant, m.from, out.reply)
          } catch (e) {
            ctx.logger?.warn?.('whatsapp: %s message %s failed: %s', tenant.slug, m.id, e?.stack ?? e)
          }
        }
      }
    }

    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: '/press/channels/whatsapp', handler: async (req, res) => {
        const url = new URL(req.url, 'http://x')
        const slug = url.pathname.split('/').filter(Boolean)[3]
        await press.store.fresh?.()
        const tenant = slug && press.store.getTenantBySlug(slug)
        if (!tenant?.published || !press.registry.isEnabled(tenant, 'channel_whatsapp')) { res.writeHead(404); return res.end() }
        const s = settingsFor(tenant)
        if (req.method === 'GET') {
          const given = Buffer.from(String(url.searchParams.get('hub.verify_token') ?? ''))
          const want = Buffer.from(String(s.verify_token ?? ''))
          const ok = url.searchParams.get('hub.mode') === 'subscribe' && want.length > 0 && given.length === want.length && timingSafeEqual(given, want)
          res.writeHead(ok ? 200 : 403, { 'content-type': 'text/plain' })
          return res.end(ok ? String(url.searchParams.get('hub.challenge') ?? '').slice(0, 200) : 'forbidden')
        }
        if (req.method !== 'POST') { res.writeHead(405); return res.end() }
        // Same abuse bounds as the web chat: a webhook URL is public, and in
        // sandbox mode it accepts unsigned posts.
        const rate = webhooksByTenant.hit(tenant.id)
        if (!rate.ok) { res.writeHead(429, { 'retry-after': String(rate.retryAfterS) }); return res.end() }

        const chunks = []
        let size = 0
        for await (const c of req) {
          size += c.length
          if (size > MAX_BODY) { res.writeHead(413, { connection: 'close' }); return res.end() }
          chunks.push(c)
        }
        const raw = Buffer.concat(chunks)
        const live = !!(s.access_token && s.phone_number_id)
        if (live && !s.app_secret) {
          ctx.logger?.warn?.('whatsapp: %s has an access token but no app secret; refusing unsigned webhooks', tenant.slug)
          res.writeHead(401); return res.end()
        }
        // Sandbox without a secret accepts unsigned posts (testing); nothing leaves the host in sandbox.
        if (s.app_secret && !verifySignature(s.app_secret, raw, req.headers['x-hub-signature-256'])) { res.writeHead(401); return res.end() }
        let body
        try { body = JSON.parse(raw.toString('utf8')) } catch { res.writeHead(400); return res.end() }
        // One turn slot for the whole delivery. When the platform is full, 503
        // makes Meta redeliver later instead of the message being lost.
        const release = press.tryAcquireTurn ? press.tryAcquireTurn(tenant.id) : () => {}
        if (!release) { res.writeHead(503, { 'retry-after': '5' }); return res.end() }
        // Meta retries slow webhooks: acknowledge first, answer asynchronously.
        res.writeHead(200); res.end()
        void handleMessages(tenant, body).finally(release)
      },
    }))
  },
})
