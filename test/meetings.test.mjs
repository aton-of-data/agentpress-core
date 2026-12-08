// Board, claim and meetings. Card storage is Postgres only.
import { PRODUCT } from '../packages/core/src/product.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { lexicalRoute } from '../packages/core/src/runtime.js'
import { utcStamp } from '../packages/core/src/time.js'
import kanbanPlugin from '../plugins/kanban/index.js'
import { bookSlot, handleLead, handleResendEvent, releaseHeld } from '../plugins/meetings/index.js'
import meetingsPlugin from '../plugins/meetings/index.js'
import {
  canSend, proposeSlots, sendGmail,
} from '../plugins/meetings/logic.js'
import { createEvent, fetchFreeBusy } from '../plugins/google_calendar/logic.js'
import { cardIdFrom, deadAddress, inviteIcs, resendMissing, verifyWebhook, withResendEnv } from '../plugins/meetings/resend.js'
import { fakeCtx, startApp, testStore } from './helpers.mjs'

test('plugins load and an internal agent never wins the chat route', () => {
  assert.equal(kanbanPlugin.pressPlugin.id, 'kanban')
  assert.equal(meetingsPlugin.pressPlugin.id, 'meetings')
  const agents = [
    { slug: 'consultor', name: 'Consultoria', description: 'produto e preço' },
    { slug: 'agenda', name: 'Agenda', internal: true, description: 'reunião marcar horário calendar' },
  ]
  const routed = lexicalRoute(agents, 'Podemos marcar uma reunião?')
  assert.equal(routed.slug, 'consultor')
  assert.equal(routed.score, 0)
  assert.equal(routed.scores.agenda, undefined)
})

test('slots and the send gate stay on the server', () => {
  const now = Date.parse('2026-12-01T15:00:00Z')
  const [first] = proposeSlots({ now, count: 1 })
  assert.equal(first.start, '2026-12-01T15:30:00.000Z')
  const [skipped] = proposeSlots({
    now, count: 1,
    busy: [{ start: '2026-12-01T15:30:00.000Z', end: '2026-12-01T16:00:00.000Z' }],
  })
  assert.equal(skipped.start, '2026-12-01T16:00:00.000Z')

  const card = { lane: 'doing', emails_sent: 0, max_attempts: 3, thread: { email: 'ana@ex.com' } }
  assert.equal(canSend(card).ok, true)
  assert.ok(canSend({ ...card, emails_sent: 3 }).error)
  assert.ok(canSend({ ...card, lane: 'waiting' }).error, 'one e-mail per run')
  assert.ok(canSend({ ...card, thread: { ...card.thread, totalEmails: 20 } }).error)
  assert.ok(canSend({ ...card, thread: { ...card.thread, booked: {} } }).error)
})

test('gmail and calendar calls go to the fixed Google URLs', async () => {
  const calls = []
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), body: init?.body })
    const data = String(url).includes('freeBusy')
      ? { calendars: { primary: { busy: [] } } }
      : { id: 'm1', threadId: 'th1' }
    return { ok: true, status: 200, json: async () => data }
  }
  await fetchFreeBusy(fetchFn, 'tok', { calendarId: 'primary', timeMin: '2026-12-01T15:00:00.000Z', timeMax: '2026-12-01T16:00:00.000Z' })
  await sendGmail(fetchFn, 'tok', { raw: 'abc', threadId: 'th1' })
  await createEvent(fetchFn, 'tok', { calendarId: 'primary', summary: 'Reunião', start: '2026-12-02T15:00:00.000Z', end: '2026-12-02T15:30:00.000Z', timeZone: 'America/Sao_Paulo', attendees: ['ana@ex.com'] })
  assert.ok(calls[0].url.startsWith('https://www.googleapis.com/calendar/v3/freeBusy'))
  assert.ok(calls[1].url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/send'))
  assert.match(calls[2].url, /\/calendars\/primary\/events\?sendUpdates=all&conferenceDataVersion=1$/)
})

test('a lead becomes one card, and a missing Google account does not schedule a turn', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'leads', name: 'Leads', spec: { name: 'Leads', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] } })
    const settings = { agent_slug: 'agenda', max_attempts: 3, retry_hours: 24, oauth_refresh_token: 'tok' }
    const press = pressFor(store, { settings })
    press.calendar = { connected: () => true }
    await handleLead(press, { tenant, lead: { id: 1, name: 'Ana', email: 'ana@ex.com' } })
    await handleLead(press, { tenant, lead: { id: 1, name: 'Ana', email: 'ana@ex.com' } })
    await assert.rejects(() => store.addCard(tenant.id, { title: 'dup', leadId: 1, assigneeSlug: 'agenda' }), e => e.code === '23505')
    const mailed = (await store.listCards(tenant.id)).find(c => c.lead_id === 1)
    assert.equal(mailed.thread.hold, null)
    assert.ok(mailed.next_run_at)
    assert.equal(mailed.assignee_slug, 'agenda')

    settings.oauth_refresh_token = ''
    await handleLead(press, { tenant, lead: { id: 2, name: 'Bia', email: 'bia@ex.com' } })
    const held = (await store.listCards(tenant.id)).find(c => c.lead_id === 2)
    assert.equal(held.thread.hold, 'google')
    assert.equal(held.next_run_at, null)

    await handleLead(press, { tenant, lead: { id: 3, name: 'Sem' } })
    const bare = (await store.listCards(tenant.id)).find(c => c.lead_id === 3)
    assert.equal(bare.thread.noEmail, true)
    assert.equal(bare.max_attempts, 1)
    assert.ok(bare.next_run_at)

    press.meetings = false
    await handleLead(press, { tenant, lead: { id: 9, name: 'X', email: 'x@y.z' } })
    assert.equal((await store.listCards(tenant.id)).some(c => c.lead_id === 9), false)
  } finally { await close() }
})

test('the board API creates and moves a card, and a task conversation stays out of the inbox', async () => {
  const app = await startApp()
  try {
    const tenant = await app.store.createTenant({
      slug: 'board', name: 'Board',
      spec: { name: 'Board', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] },
    })
    const created = await app.api('POST', `/tenants/${tenant.id}/cards`, { body: { title: 'Ligar', brief: 'oi', assigneeSlug: 'agenda', maxAttempts: 2, retryMinutes: 60 } })
    assert.equal(created.status, 200)
    assert.equal(created.data.lane, 'backlog')
    assert.equal(created.data.assignee_slug, 'agenda')
    const unknown = await app.api('POST', `/tenants/${tenant.id}/cards`, { body: { title: 'X', assigneeSlug: 'nao-existe' } })
    assert.equal(unknown.status, 400)
    const list = await app.api('GET', `/tenants/${tenant.id}/cards`)
    assert.equal(list.data.length, 1)
    const doing = await app.api('PUT', `/tenants/${tenant.id}/cards/${created.data.id}`, { body: { lane: 'doing' } })
    assert.equal(doing.status, 400)
    const moved = await app.api('PUT', `/tenants/${tenant.id}/cards/${created.data.id}`, { body: { lane: 'done' } })
    assert.equal(moved.status, 200)
    assert.equal(moved.data.lane, 'done')
    assert.equal(moved.data.next_run_at, null)
    const connect = await app.api('POST', `/tenants/${tenant.id}/plugins/meetings/connect`)
    assert.equal(connect.status, 404)

    const task = await app.store.getOrCreateConversation(tenant.id, 'task', `card:${created.data.id}`, 'Ligar')
    await app.store.getOrCreateConversation(tenant.id, 'web', 'visitor-1', 'Ana')
    const conv = await app.store.listConversations(tenant.id)
    assert.equal(conv.length, 1)
    assert.equal(conv[0].channel, 'web')

    // …but the card shows it: the thread, the runs and the timeline.
    await app.store.addMessage(tenant.id, task.id, 'user', 'Card x. Primeira execução deste card.')
    const detail = await app.api('GET', `/tenants/${tenant.id}/cards/${created.data.id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.data.conversationId, task.id)
    assert.ok(Array.isArray(detail.data.runs))
    assert.equal(detail.data.messages.length, 1)
    assert.ok(detail.data.events.some(e => e.kind === 'created'))

    const again = await app.api('PUT', `/tenants/${tenant.id}/cards/${created.data.id}`, { body: { runNow: true } })
    assert.equal(again.status, 200)
    assert.equal(again.data.lane, 'waiting')
    assert.ok(again.data.next_run_at)
    const events = (await app.api('GET', `/tenants/${tenant.id}/cards/${created.data.id}`)).data.events
    assert.equal(events.at(-1).kind, 'run_now')
    assert.equal(events.at(-1).detail.by, 'admin@agentpress.local')
  } finally { await app.close() }
})

/** @param {object} store */
function pressFor(store, { settings, meetings = true, kanban = true } = {}) {
  const press = {
    store,
    meetings,
    kanban,
    registry: {
      isEnabled: (_t, id) => id === 'meetings' ? press.meetings : id === 'kanban' ? press.kanban : false,
      settingsFor: () => settings,
    },
  }
  return press
}

const signingKey = randomBytes(24)
const RESEND = {
  resend_forward_to: 'dono@ex.com', resend_api_key: 'test', resend_from: 'Ana <ana@acme.com>', resend_reply_domain: 'respostas.acme.com',
  resend_webhook_secret: `whsec_${signingKey.toString('base64')}`, agent_slug: 'agenda', max_attempts: 3, retry_hours: 24,
}
const jsonRes = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
/** Headers Svix would send for this body. */
const signed = (id, body, now = Date.now()) => {
  const ts = String(Math.floor(now / 1000))
  return { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,AAAA v1,${createHmac('sha256', signingKey).update(`${id}.${ts}.${body}`).digest('base64')}` }
}

test('resend: a signed post verifies; a changed body, an old post or no secret does not', () => {
  const now = Date.now()
  const headers = signed('m1', '{"a":1}', now)
  const check = (secret, body, at = now) => verifyWebhook(secret, headers, Buffer.from(body), at)
  assert.equal(check(RESEND.resend_webhook_secret, '{"a":1}'), true)
  assert.equal(check(RESEND.resend_webhook_secret, '{"a":2}'), false)
  assert.equal(check(RESEND.resend_webhook_secret, '{"a":1}', now + 600_000), false)
  assert.equal(check('', '{"a":1}'), false)
})

test('resend: card address, missing settings, dead addresses and the environment', () => {
  const id = '0b5c1c7e-1111-4222-8333-444455556666'
  assert.equal(cardIdFrom({ to: [`X <card-${id}@respostas.acme.com>`] }, RESEND), id)
  assert.equal(cardIdFrom({ to: [`card-${id}@outro.com`] }, RESEND), undefined)
  assert.deepEqual(resendMissing({ resend_from: 'a@b.c' }), ['resend_reply_domain', 'resend_webhook_secret'])
  assert.ok(deadAddress({ type: 'email.bounced', data: { bounce: { type: 'Permanent' } } }))
  assert.equal(deadAddress({ type: 'email.bounced', data: { bounce: { type: 'Temporary' } } }), undefined)
  const env = { RESEND_API_KEY: 'plat', RESEND_FROM: 'a@b.c' }
  assert.equal(withResendEnv(PRODUCT.home, {}, env).resend_api_key, 'plat')
  assert.equal(withResendEnv('cliente', {}, env).resend_api_key, undefined)
  assert.equal(withResendEnv(PRODUCT.home, { resend_api_key: 'own' }, env).resend_from, undefined)
})

test('resend: send, reply, wake, late reply and bounce on one card', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'resend', name: 'Acme', spec: { name: 'Acme', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] } })
    const settings = { ...RESEND, resend_reply_domain: '' }
    const press = pressFor(store, { settings })
    await handleLead(press, { tenant, lead: { id: 1, name: 'Ana', email: 'ana@ex.com' } })
    let card = await store.getCardByLead(tenant.id, 1)
    assert.equal(card.thread.hold, 'resend')
    assert.equal(card.next_run_at, null)
    settings.resend_reply_domain = RESEND.resend_reply_domain
    await releaseHeld(press, tenant)
    card = await store.getCard(tenant.id, card.id)
    assert.equal(card.thread.hold, null)
    assert.ok(card.next_run_at)

    // The real plugin: tools and webhook share this store.
    const ctx = fakeCtx()
    ctx.press = press
    press.registry.onLead = () => () => {}
    press.registry.onCard = () => () => {}
    meetingsPlugin.pressPlugin.setup(ctx)
    const calls = []
    const run = (name, args = {}) => meetingsPlugin.pressPlugin.tools.find(t => t.name === name).execute(args, {
      tenant, settings, agentSlug: 'agenda', conversation: { channel: 'task', externalId: `card:${card.id}` },
      fetch: async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return jsonRes({ id: `em_${calls.length}` }) },
    })
    await store.updateCard(tenant.id, card.id, { lane: 'doing' })
    assert.equal((await run('meetings_send', { intro: 'Oi, Ana.', subject: 'Conversa' })).sent, 1)
    assert.equal(calls[0].url, 'https://api.resend.com/emails')
    assert.deepEqual(calls[0].body.to, ['ana@ex.com'])
    assert.equal(calls[0].body.reply_to, `card-${card.id}@respostas.acme.com`)
    assert.equal(calls[0].init.headers['idempotency-key'], `card-${card.id}-1`)
    assert.ok(calls[0].init.headers['user-agent'])
    assert.ok(calls[0].body.html.includes('Oi, Ana.') && !/mailto:/.test(calls[0].body.html))

    const event = { type: 'email.received', data: { email_id: 'in_1', to: [calls[0].body.reply_to] } }
    const deliver = (deliveryId, ev = event, mail = {}) => handleResendEvent(press, {
      tenant, settings, event: ev, deliveryId,
      fetchFn: async url => { assert.equal(url, 'https://api.resend.com/emails/receiving/in_1'); return jsonRes({ from: 'ana@ex.com', text: 'Pode ser qua 12h', message_id: '<m1@ex>', headers: {}, ...mail }) },
    })
    assert.equal(await deliver('d0', event, { headers: { 'Auto-Submitted': 'auto-replied' } }), 200)
    assert.equal((await store.getCard(tenant.id, card.id)).thread.wake, 'silence')
    await store.updateCard(tenant.id, card.id, { lane: 'doing' })
    assert.equal(await deliver('d1'), 503)
    await store.updateCard(tenant.id, card.id, { lane: 'waiting' })
    assert.equal(await deliver('d1'), 200)
    assert.equal(await deliver('d1'), 200)
    card = await store.getCard(tenant.id, card.id)
    assert.equal(card.thread.wake, 'reply')
    assert.ok(card.next_run_at <= utcStamp())
    assert.equal((await store.listCardEvents(tenant.id, card.id)).filter(e => e.kind === 'inbound').length, 2)
    const read = await run('meetings_thread')
    assert.deepEqual(read.messages.map(m => m.from), [RESEND.resend_from, 'ana@ex.com', 'ana@ex.com'])
    assert.equal(read.messages.at(-1).text, 'Pode ser qua 12h')

    // The reply started a new count of unanswered e-mails; the key and the total go on.
    assert.equal(card.emails_sent, 0)
    await store.updateCard(tenant.id, card.id, { lane: 'doing' })
    assert.equal((await run('meetings_send', { intro: 'De novo.', subject: 'Outro' })).sent, 2)
    assert.equal(calls[1].init.headers['idempotency-key'], `card-${card.id}-2`)
    assert.equal(calls[1].body.subject, 'Re: Conversa')
    assert.equal(calls[1].body.headers['In-Reply-To'], '<m1@ex>')

    await store.updateCard(tenant.id, card.id, { lane: 'failed', nextRunAt: null })
    assert.equal(await deliver('d2'), 200)
    const late = await store.getCard(tenant.id, card.id)
    assert.equal(late.lane, 'failed')
    assert.equal(late.next_run_at, null)
    assert.match(late.report, /respondeu depois/)

    await store.updateCard(tenant.id, card.id, { lane: 'waiting' })
    assert.equal(await deliver('d3', { type: 'email.bounced', data: { tags: { card: card.id }, bounce: { type: 'Permanent' } } }), 200)
    assert.equal((await store.getCard(tenant.id, card.id)).lane, 'failed')
    assert.match((await run('meetings_send', { intro: 'x' })).error, /não escreva/)

    // "Parar" through Resend needs no model either, and only counts from the person we wrote to.
    const reopen = async () => store.updateCard(tenant.id, card.id, { lane: 'waiting', thread: { ...(await store.getCard(tenant.id, card.id)).thread, blocked: undefined } })
    await reopen()
    assert.equal(await deliver('s1', event, { from: 'outro@ex.com', text: 'Parar' }), 200)
    assert.equal((await store.getCard(tenant.id, card.id)).thread.blocked, undefined)
    await reopen()
    assert.equal(await deliver('s2', event, { text: 'Parar, por favor' }), 200)
    assert.deepEqual([(await store.getCard(tenant.id, card.id)).lane, (await store.getCard(tenant.id, card.id)).next_run_at], ['failed', null])
    assert.match((await store.getCard(tenant.id, card.id)).thread.blocked, /não ser contatado/)

    const route = ctx.routes.find(r => r.path === '/press/channels/resend')
    const server = createServer((req, res) => route.handler(req, res))
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    try {
      const url = `http://127.0.0.1:${server.address().port}/press/channels/resend/resend`
      const body = JSON.stringify({ type: 'email.delivered', data: {} })
      assert.equal((await fetch(url, { method: 'POST', body })).status, 401)
      assert.equal((await fetch(url, { method: 'POST', body, headers: signed('m1', body) })).status, 200)
    } finally { server.closeAllConnections(); await new Promise(r => server.close(r)) }
  } finally { await close() }
})

test('resend: mail to the sender address is forwarded once, other mail and our own are not', async () => {
  const settings = { ...RESEND, resend_forward_to: 'dono@ex.com' }
  const sent = []
  let from = 'Bia <bia@ex.com>'
  const go = (to, set = settings) => handleResendEvent({ store: { getCard: async () => undefined } }, {
    tenant: { id: 't', slug: 'acme' }, settings: set, deliveryId: 'd', event: { type: 'email.received', data: { email_id: 'in_9', to: [to] } },
    fetchFn: async (url, init) => {
      if (init.method === 'POST') { sent.push(JSON.parse(init.body)); return sent.length > 1 ? jsonRes({ name: 'invalid_idempotent_request' }, 409) : jsonRes({ id: 'x' }) }
      if (url.includes('/attachments')) return jsonRes({ data: [{ filename: 'a.pdf', content_type: 'application/pdf', download_url: 'https://cdn/a' }] })
      return jsonRes({ from, subject: 'Proposta', text: 'Oi', html: '<p>Oi</p>', headers: {}, attachments: [{ id: 'a' }] })
    },
  })
  assert.equal(await go('ana@acme.com'), 200)
  assert.deepEqual(sent[0].to, ['dono@ex.com'])
  assert.equal(sent[0].reply_to, 'Bia <bia@ex.com>')
  assert.equal(sent[0].subject, 'Proposta')
  assert.equal(sent[0].attachments[0].path, 'https://cdn/a')
  assert.equal(await go('ana@acme.com'), 200)
  assert.equal(sent.length, 2)
  await go('spam@acme.com')
  await go('ana@acme.com', { ...RESEND, resend_forward_to: '' })
  from = 'ana@acme.com'
  await go('ana@acme.com')
  assert.equal(sent.length, 2)
})

test('resend: without Google the agent books with an e-mailed invitation, and old held cards wait for a person', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'invite', name: 'Acme', spec: { name: 'Acme', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] } })
    const settings = { ...RESEND, resend_forward_to: '' }
    const press = pressFor(store, { settings })
    await handleLead(press, { tenant, lead: { id: 1, name: 'Velho', email: 'velho@ex.com' } })
    assert.equal((await store.getCardByLead(tenant.id, 1)).thread.hold, 'google')
    settings.resend_forward_to = 'dono@ex.com'
    await releaseHeld(press, tenant)
    await releaseHeld(press, tenant)
    const old = await store.getCardByLead(tenant.id, 1)
    assert.equal(old.thread.hold, 'approval')
    assert.equal(old.next_run_at, null)
    await handleLead(press, { tenant, lead: { id: 2, name: 'Ana', email: 'ana@ex.com' } })
    const card = await store.getCardByLead(tenant.id, 2)
    assert.equal(card.thread.hold, null)
    assert.ok(card.next_run_at)

    const ctx = fakeCtx()
    ctx.press = press
    press.registry.onLead = () => () => {}
    press.registry.onCard = () => () => {}
    meetingsPlugin.pressPlugin.setup(ctx)
    const sent = []
    const spec = tenant.draft
    const book = (c, slotId) => bookSlot(press, { tenant, spec, settings, card: c, slotId, fetchFn: async (url, init) => { assert.equal(url, 'https://api.resend.com/emails'); sent.push(JSON.parse(init.body)); return jsonRes({ id: 'x' }) } })
    const open = await book(card, 'nope')
    assert.ok(open.slots.length > 20, 'two weeks of times, not three')
    assert.equal(sent.length, 0)
    const pick = open.slots[0]
    assert.equal(new Date(pick.end) - new Date(pick.start), 30 * 60_000)
    assert.equal((await book(card, pick.id)).booked.start, pick.start)
    assert.deepEqual(sent.map(m => m.to[0]), ['ana@ex.com', 'dono@ex.com'])
    const ics = Buffer.from(sent[0].attachments[0].content, 'base64').toString().replace(/\r\n /g, '')
    assert.match(ics, /METHOD:REQUEST/)
    assert.ok(!sent[0].html.includes('dono@') && !sent[0].html.includes('score'))
    assert.ok(sent[1].text.includes('score 5/100') && sent[1].text.includes('ana@ex.com'))
    assert.match(ics, /ORGANIZER:mailto:ana@acme.com/)
    assert.equal((await store.getCard(tenant.id, card.id)).lane, 'done')
    assert.ok(!(await book(old, 'nope')).slots.some(x => x.id === pick.id))
  } finally { await close() }
})

test('an invitation escapes text and folds long lines', () => {
  const ics = inviteIcs({ uid: 'u', start: '2026-12-03T15:00:00.000Z', end: '2026-12-03T15:30:00.000Z', summary: 'Reunião; a, b ' + 'ç'.repeat(90), organizer: 'A <a@b.c>', attendee: 'x@y.z' })
  assert.ok(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75))
  assert.ok(ics.includes('DTSTART:20261203T150000Z'))
  assert.ok(ics.includes('Reunião\\; a\\, b'))
})

test('what a person does to a lead card is the meetings plugin’s business, through the core’s route', async () => {
  const app = await startApp()
  try {
    const { store, api, registry } = app
    const t = await store.createTenant({ slug: 'acts', name: 'Acts', spec: { name: 'Acts', agents: [{ slug: 'agenda', name: 'SDR' }] } })
    const ctx = fakeCtx()
    ctx.press = { store, registry, publicUrl: 'http://test' }
    meetingsPlugin.pressPlugin.setup(ctx)
    const card = await store.addCard(t.id, { title: 'L', assigneeSlug: 'agenda', lane: 'backlog', nextRunAt: null, thread: { email: 'a@ex.com', hold: 'approval' } })
    const url = `/tenants/${t.id}/cards/${card.id}`
    assert.equal((await api('PUT', url, { body: { action: 'allow_call' } })).status, 400, 'plugin off for this client')
    registry.isEnabled = () => true
    assert.equal((await api('PUT', url, { body: { action: 'constructor' } })).status, 400)
    assert.equal((await api('PUT', url, { body: { action: 'allow_call', runNow: true } })).status, 200)
    const now = await store.getCard(t.id, card.id)
    assert.deepEqual([now.thread.callApproved, now.thread.hold, now.thread.wake], ['admin@agentpress.local', null, 'first'])
    kanbanPlugin.pressPlugin.setup(ctx)
    await store.updateCard(t.id, card.id, { lane: 'doing' })
    const move = lane => kanbanPlugin.pressPlugin.tools.find(x => x.name === 'kanban_move').execute({ lane }, { tenant: t, agentSlug: 'agenda', conversation: { channel: 'task', externalId: `card:${card.id}` } })
    assert.match((await move('done')).error, /marcar a conversa/)
    assert.equal((await move('waiting')).ok, true)
  } finally { await app.close() }
})
