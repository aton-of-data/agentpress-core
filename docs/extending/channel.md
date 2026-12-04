# A channel: a new place where customers write

A channel is a plugin that receives messages from somewhere (a webhook, a bot API, a mailbox),
runs a turn for each one and sends the answer back. The web chat and WhatsApp are channels.
`plugins/channel_whatsapp` is the reference. This guide builds a small generic one,
`channel_hooks`: a signed JSON webhook that any custom chat widget or bot can call.

A channel is the most exposed kind of plugin, because its URL is public. The rules below are not
optional.

## What a channel does

1. Declares `inject: ['webServer']` and registers a route in `setup(ctx)`.
2. Finds the client from the URL and refuses unknown, unpublished or switched-off clients (`404`).
3. **Authenticates the sender** (a signature over the raw body, compared in constant time).
4. Bounds abuse: body size, a rate limit per client and per sender, a turn slot.
5. Runs the turn with `press.runTurn` and delivers the answer.
6. Registers `registerChannel(id, { sendHuman })`, so an attendant's reply in Studio's inbox
   reaches the customer through the same channel.

## The plugin

```js
// file: plugins/channel_hooks/index.js
import { createHmac, timingSafeEqual } from 'node:crypto'
import { definePressPlugin, pluginFetch, RateLimiter } from '../../packages/core/src/sdk.js'

const ID = 'channel_hooks'
const MAX_BODY = 100_000
const PER_TENANT_PER_MINUTE = 120
const PER_SENDER_PER_MINUTE = 10

/** `sha256=<hex>` of the raw body, as the sender computed it with the shared secret. */
export function verifySignature(secret, raw, header) {
  if (!secret) return false
  const want = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex'))
  const got = Buffer.from(String(header ?? ''))
  return got.length === want.length && timingSafeEqual(got, want)
}

export default definePressPlugin({
  id: ID,
  name: 'Signed webhook channel',
  description: 'Receives messages as signed JSON POSTs at /press/channels/hooks/<client> and answers in the response.',
  version: '0.1.0',
  category: 'channels',
  // Delivering a human reply to the sender's own URL: the host is the client's choice.
  permissions: ['network:*'],
  inject: ['webServer'],
  // A blueprint with `channels: { hooks: { enabled: true } }` turns this plugin on without naming it.
  impliedBy: spec => !!spec.channels?.hooks?.enabled,
  settings: [
    { key: 'signing_secret', label: 'Signing secret', type: 'secret', help: 'A long random string. The sender signs the raw body with it (HMAC-SHA256).' },
    { key: 'reply_url', label: 'URL for attendant replies', type: 'string', help: 'Optional. An https URL that accepts { to, text } as JSON.' },
  ],
  setup(ctx) {
    const { press } = ctx
    const perTenant = new RateLimiter({ limit: PER_TENANT_PER_MINUTE })
    const perSender = new RateLimiter({ limit: PER_SENDER_PER_MINUTE })

    // An attendant's reply typed in Studio's inbox leaves through here.
    ctx.effect(() => press.registerChannel('hooks', {
      async sendHuman({ tenant, conversation, text }) {
        const url = press.registry.settingsFor(tenant, ID).reply_url
        if (!url) return
        await pluginFetch(press, tenant, ID)(String(url), {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ to: conversation.external_id, text }),
        })
      },
    }))

    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: '/press/channels/hooks', handler: async (req, res) => {
        const end = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? undefined : JSON.stringify(body)) }
        if (req.method !== 'POST') return end(405)
        const slug = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean)[3]
        await press.store.fresh?.()
        const tenant = slug && press.store.getTenantBySlug(slug)
        if (!tenant?.published || !press.registry.isEnabled(tenant, ID)) return end(404)

        const rate = perTenant.hit(tenant.id)
        if (!rate.ok) return end(429, { error: 'too many requests' }, { 'retry-after': String(rate.retryAfterS) })

        const chunks = []
        let size = 0
        for await (const c of req) {
          size += c.length
          if (size > MAX_BODY) return end(413, undefined, { connection: 'close' })
          chunks.push(c)
        }
        const raw = Buffer.concat(chunks)
        // No secret, no channel: an unsigned URL would let anyone talk as the client.
        if (!verifySignature(press.registry.settingsFor(tenant, ID).signing_secret, raw, req.headers['x-signature'])) return end(401)

        let body
        try { body = JSON.parse(raw.toString('utf8')) } catch { return end(400) }
        const from = String(body?.from ?? '')
        const text = String(body?.text ?? '').slice(0, 4000)
        if (!/^[\w.@:+-]{1,64}$/.test(from) || !text.trim()) return end(400, { error: 'from (up to 64 safe characters) and text are required' })
        if (!perSender.hit(`${tenant.id}:${from}`).ok) return end(429, { error: 'too many messages from this sender' }, { 'retry-after': '60' })

        // One slot of the platform's concurrency cap, shared with the web chat and every channel.
        const release = press.tryAcquireTurn(tenant.id)
        if (!release) return end(503, { error: 'busy, try again' }, { 'retry-after': '5' })
        try {
          const out = await press.runTurn({ tenant: press.store.getTenant(tenant.id), channel: 'hooks', externalId: from, contactName: body.name ? String(body.name).slice(0, 80) : undefined, text })
          end(200, { reply: out.reply ?? null, status: out.status })
        } catch (e) {
          ctx.logger?.warn?.('channel_hooks: %s: %s', tenant.slug, e?.message ?? e)
          end(500, { error: 'the agent could not answer' })
        } finally { release() }
      },
    }))
  },
})
```

Why each line is there:

| Line | Reason |
|---|---|
| `getTenantBySlug`, `published`, `isEnabled` | A client that is off, unpublished or unknown answers `404`, the same for all three. |
| `verifySignature` on the **raw** body | Parsing first and signing the parsed object lets two different bodies share a signature. `timingSafeEqual` avoids a timing oracle. An empty secret never matches. |
| `MAX_BODY` while reading | A public URL must not buffer an unbounded body. The `413` closes the connection, because the rest of the body is never read. |
| `RateLimiter` twice | One bound per client (a leaked signature cannot flood), one per sender. Limits are per process: repeat them at the edge if you run replicas ([security.md](../security.md)). |
| `tryAcquireTurn` | The platform has one concurrency cap. A full platform answers `503` and the sender retries. |
| `contactName` capped | Everything from outside is clipped before it reaches the store. |
| `registerChannel` | Without it an attendant's reply in the inbox is stored but goes nowhere. The id is the `channel` value of the conversation. Add `style` to tell the agents how to write there (length, formatting); without it they write as on the web chat. |
| `pluginFetch(press, tenant, ID)` | Outside a tool call there is no `ctx.fetch`. This is the same egress check: declared permissions, the client's policy, no private addresses, no redirects. |
| `press.runTurn` | The channel never picks the agent, the spec or the tools. The core routes, applies policy and records the run. |

The core builds the turn context from its own roster. The channel can name a *conversation*
(`channel`, `externalId`) but never a client: the client comes from the URL and the database.

## Test it

The route handler can be driven with a real `node:http` server and a stand-in `press`. No
Postgres and no model.

```js
// file: test/channel_hooks.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import plugin, { verifySignature } from '../plugins/channel_hooks/index.js'
import { fakeCtx } from './helpers.mjs'

const SECRET = 'a-long-random-string'
const sign = raw => 'sha256=' + createHmac('sha256', SECRET).update(raw).digest('hex')

async function start({ enabled = true, busy = false } = {}) {
  const tenant = { id: 't1', slug: 'shop', name: 'Shop', published: {} }
  const turns = []
  const press = {
    store: { fresh: async () => {}, getTenantBySlug: slug => (slug === 'shop' ? tenant : undefined), getTenant: () => tenant },
    registry: { isEnabled: () => enabled, settingsFor: () => ({ signing_secret: SECRET }) },
    registerChannel: (id, ch) => { press.channel = { id, ...ch }; return () => {} },
    tryAcquireTurn: () => (busy ? undefined : () => {}),
    runTurn: async input => { turns.push(input); return { status: 'completed', reply: `echo: ${input.text}` } },
  }
  const ctx = { ...fakeCtx(), press }
  plugin.pressPlugin.setup(ctx)
  const server = createServer((req, res) => ctx.routes[0].handler(req, res))
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = path => `http://127.0.0.1:${server.address().port}${path}`
  return { press, turns, url, close: () => new Promise(r => { server.closeAllConnections(); server.close(r) }) }
}
const post = (url, body, signature) => {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  return fetch(url, { method: 'POST', body: raw, headers: { 'x-signature': signature ?? sign(raw) } })
}

test('a signed message runs one turn for the right client and conversation', async t => {
  const app = await start()
  t.after(app.close)
  const res = await post(app.url('/press/channels/hooks/shop'), { from: 'user-1', text: 'hello', name: 'Ana' })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { reply: 'echo: hello', status: 'completed' })
  assert.deepEqual([app.turns[0].channel, app.turns[0].externalId, app.turns[0].contactName], ['hooks', 'user-1', 'Ana'])
  assert.equal(app.press.channel.id, 'hooks', 'the inbox can deliver an attendant reply through this channel')
})

test('every refusal happens before a turn runs', async t => {
  const app = await start()
  t.after(app.close)
  const u = app.url('/press/channels/hooks/shop')
  assert.equal((await post(u, { from: 'a', text: 'x' }, 'sha256=00')).status, 401, 'wrong signature')
  assert.equal((await fetch(u, { method: 'POST', body: '{}' })).status, 401, 'no signature')
  assert.equal((await post(u, 'not json')).status, 400)
  assert.equal((await post(u, { from: '../etc', text: 'x' })).status, 400, 'unsafe sender id')
  assert.equal((await post(u, { from: 'a', text: '   ' })).status, 400)
  // Past the cap the server answers 413 and stops reading, so the client may see a reset instead.
  const big = await post(u, { from: 'a', text: 'x'.repeat(200_000) }).catch(e => e)
  assert.ok(big.status === 413 || big instanceof Error)
  assert.equal((await post(app.url('/press/channels/hooks/nobody'), { from: 'a', text: 'x' })).status, 404)
  assert.equal((await fetch(u)).status, 405)
  assert.equal(app.turns.length, 0)
})

test('a client that is off answers 404, a full platform answers 503, one sender is rate limited', async t => {
  const off = await start({ enabled: false })
  t.after(off.close)
  assert.equal((await post(off.url('/press/channels/hooks/shop'), { from: 'a', text: 'x' })).status, 404)
  const full = await start({ busy: true })
  t.after(full.close)
  assert.equal((await post(full.url('/press/channels/hooks/shop'), { from: 'a', text: 'x' })).status, 503)
  const app = await start()
  t.after(app.close)
  const codes = []
  for (let i = 0; i < 12; i++) codes.push((await post(app.url('/press/channels/hooks/shop'), { from: 'spammer', text: 'x' })).status)
  assert.deepEqual([codes.filter(c => c === 200).length, codes.at(-1)], [10, 429])
})

test('verifySignature never accepts an empty secret or a different body', () => {
  assert.equal(verifySignature('', 'x', sign('x')), false)
  assert.equal(verifySignature(SECRET, 'x', sign('y')), false)
  assert.equal(verifySignature(SECRET, 'x', sign('x')), true)
})
```

## Before you ship a channel

- A client with a live token must have a signing secret, or the channel refuses every POST. Never
  fall back to "accept unsigned" when a credential exists. `channel_whatsapp` accepts unsigned
  posts only in sandbox, where nothing leaves the host.
- Acknowledge slow webhooks first and answer later when the sender retries on timeout (WhatsApp
  does). The sample above answers inside the response, which suits a chat widget that waits.
- Deduplicate redeliveries if the sender retries (`channel_whatsapp` keeps a bounded set of message
  ids).
- Say in `description` what the channel stores and where it sends.
- Add the architecture and refusal tests above. A channel without a test for the `401` path does
  not pass review.
