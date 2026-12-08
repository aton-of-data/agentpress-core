// The SDR: score, the gate before a call, materials, and the booking page.
import { translator } from '../packages/core/src/i18n.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import meetings from '../plugins/meetings/index.js'
import { confidenceOf, domainIsCompany, domainLabel, isLarge, lookupCnpj, validCnpj } from '../plugins/meetings/company.js'
import { handleResendEvent, sendHuman } from '../plugins/meetings/index.js'
import { materialsOf, mergeProfile, missingOf, ownWords, PROFILE, routeOf, saidByLead, scoreOf } from '../plugins/meetings/sdr.js'
import { fakeCtx, testStore } from './helpers.mjs'

const FULL = { name: 'Ana', company: 'Clínica Sol', niche: 'odontologia', problem: 'agenda', channel: 'WhatsApp' }

test('the score is how much is known, and blanks neither score nor erase', () => {
  assert.equal(Object.values(PROFILE).reduce((a, f) => a + f.weight, 0), 100)
  assert.equal(scoreOf(FULL), 55)
  assert.equal(scoreOf(mergeProfile(FULL, { company: '', niche: 'não informado', role: 'N/A', volume: 'alto (não informou número)' })), 55)
  assert.equal(missingOf({ name: 'Ana' })[0], 'company')
})

test('a quote must be something the lead typed, not our own words quoted back', () => {
  const mail = 'Sim, quero implementar na clínica.\n\nEm qua., 2 de dez. de 2026 às 09:08, Ada <ada@a.b>\nescreveu:\n> Faz sentido colocar isso para rodar aí?'
  const said = [ownWords(mail)]
  assert.equal(said[0], 'Sim, quero implementar na clínica.')
  assert.ok(saidByLead('quero implementar na clinica', said))
  assert.ok(!saidByLead('Faz sentido colocar isso para rodar aí', said))
  assert.ok(!saidByLead('', said))
  assert.ok(!saidByLead('sim', ['Assim não dá']))
  assert.equal(ownWords('Em 2 semanas fale com ana@x.com\nObrigado'), 'Em 2 semanas fale com ana@x.com\nObrigado')
  assert.ok(saidByLead('Bora!', ['Oi Ada.\nBora!']))
})

const BIG = { cnpj: '12345678000195', name: 'ZEFIRO ENERGIA S A', trade: 'ZEFIRO - EDISE', active: true, status: 'ATIVA', size: 'DEMAIS', simples: false, capital: 2e11, activity: '', place: 'RIO/RJ' }
const LIMITS = { minScore: 75, minConfidence: 80, minCapital: 1e6 }
const READY = { profile: { ...FULL, company: 'Zefiro', cnpj: BIG.cnpj, volume: '9 mil', role: 'CIO' }, intent: 'implement', intentQuote: 'quero', company: BIG, senders: ['ana@zefiro.com.br'] }

test('only a large company, proven by its own mailbox, reaches the calendar', () => {
  assert.deepEqual([routeOf(READY, LIMITS).route, routeOf(READY, LIMITS).confidence], ['call', 100])
  const route = patch => routeOf({ ...READY, ...patch }, LIMITS).route
  assert.equal(route({ intent: 'interested' }), 'discover')
  assert.equal(route({ profile: { ...FULL, company: 'Zefiro' } }), 'discover', 'low score')
  assert.equal(route({ company: undefined }), 'discover', 'no CNPJ')
  // Anybody can type a public CNPJ.
  for (const senders of [[], ['ana@gmail.com'], ['ana@zefiro-contato.com'], ['ana@zefirovagas.com.br'], ['ana@zefiro.com.xyz'], ['ana@zefiro.shop'], ['ana@zefiro.com.golpe.com'], ['ana@zefiro.net.br'], ['ana@golpe.com.br']]) assert.equal(route({ senders }), 'discover', String(senders))
  // Calling the company by the attacker's own domain does not help either.
  assert.equal(route({ senders: ['ana@golpe.com.br'], profile: { ...READY.profile, company: 'Golpe' } }), 'discover')
  for (const company of [{ ...BIG, size: 'MICRO EMPRESA' }, { ...BIG, capital: 1000 }, { ...BIG, simples: true }, { ...BIG, active: false }]) assert.equal(route({ company }), 'quote')
  assert.equal(route({ senders: ['ana@gmail.com'], callApproved: 'dono@x.y' }), 'call', 'a person vouched')
})

test('cnpj digits in both formats, and the registry answer is checked', async () => {
  for (const ok of ['00.000.000/0001-91', '11222333000181', '12.ABC.345/01DE-35']) assert.ok(validCnpj(ok), ok)
  for (const bad of ['00.000.000/0001-92', '11111111111111', '', '123']) assert.ok(!validCnpj(bad), bad)
  const answer = (status, d) => async () => ({ ok: status < 400, status, json: async () => d })
  const got = await lookupCnpj(answer(200, { cnpj: '11222333000181', razao_social: 'X', situacao_cadastral: 2, porte: 'DEMAIS', capital_social: 5e6, qsa: [{ nome_socio: 'Fulano' }] }), '11222333000181')
  assert.ok(isLarge(got, 1e6) && !JSON.stringify(got).includes('Fulano'))
  assert.equal(await lookupCnpj(answer(404, {}), '11222333000181'), null)
  await assert.rejects(lookupCnpj(answer(200, { cnpj: '00000000000191' }), '11222333000181'), /fora do ar/)
  assert.ok(domainIsCompany(domainLabel('a@bq.com.br'), ['BANCO DO QUARTZO SA']))
  assert.ok(!domainIsCompany(domainLabel('a@banco.com.br'), ['BANCO DO QUARTZO SA']))
  assert.equal(confidenceOf({}).confidence, 0)
})

test('materials keep only web addresses', () => {
  assert.deepEqual(materialsOf({ materials: [{ id: 'a', title: 'A', url: 'javascript:1' }, { id: 'b', title: 'B', url: '//e.vil' }] }, 'https://x.y'), [])
  assert.equal(materialsOf({ materials: [{ id: 'a', title: 'A', url: '/guia/' }] }, 'https://x.y')[0].url, 'https://x.y/guia/')
})

test('from first e-mail to a booked call, with a real calendar behind the page', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'sdr', name: 'Acme', spec: { name: 'Acme', agents: [{ slug: 'agenda', name: 'SDR', internal: true }] } })
    const settings = {
      resend_api_key: 'test', resend_from: 'Ada <ada@acme.com>', resend_reply_domain: 'r.acme.com', resend_webhook_secret: 'x',
      materials: [{ id: 'guia', title: 'Guia', url: '/materiais/guia/' }],
    }
    const booked = []
    const busy = []
    const channels = {}
    const press = {
      store, publicUrl: 'https://p.example', registerChannel: (id, c) => { channels[id] = c; return () => {} },
      registry: { isEnabled: () => true, settingsFor: () => settings, onLead: () => () => {}, onCard: () => () => {}, cardHooksFor: () => [], get: () => ({ permissions: [] }), policyFor: () => ({}) },
      calendar: { connected: () => true, busy: async () => busy, book: async (_t, _f, event) => { booked.push(event); return { id: event.id, hangoutLink: 'https://meet.google.com/abc' } } },
    }
    const ctx = fakeCtx()
    ctx.press = press
    meetings.pressPlugin.setup(ctx)
    const chat = await store.getOrCreateConversation(tenant.id, 'web', 'v1', 'Ana')
    await store.addMessage(tenant.id, chat.id, 'user', 'Tenho uma clínica e quero contratar agora')
    const card = await store.addCard(tenant.id, { title: 'Contato: Ana', assigneeSlug: 'agenda', lane: 'doing', thread: { email: 'ana@zefiro.com.br', wake: 'first', chat: chat.id, profile: { name: 'Ana' } } })
    const mails = []
    const run = (name, args = {}) => meetings.pressPlugin.tools.find(t => t.name === name).execute(args, {
      tenant, settings, agentSlug: 'agenda', t: translator(), conversation: { channel: 'task', externalId: `card:${card.id}` },
      fetch: async (u, init) => {
        if (String(u).includes('/cnpj/')) return { ok: true, status: 200, json: async () => ({ cnpj: BIG.cnpj, razao_social: BIG.name, nome_fantasia: BIG.trade, situacao_cadastral: 2, descricao_situacao_cadastral: 'ATIVA', porte: 'DEMAIS', capital_social: 2e11 }) }
        mails.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ id: `m${mails.length}` }) }
      },
    })
    const now = () => store.getCard(tenant.id, card.id)

    const seen = await run('meetings_thread')
    assert.equal(seen.chat[0].from, 'lead')
    assert.equal(seen.route, 'discover')
    assert.deepEqual(seen.materials.map(m => m.id), ['guia'])

    // The model cannot skip the gate, invent a quote, or write its own link.
    assert.match((await run('meetings_send', { intro: 'Vamos marcar?', invite_call: true })).error, /não é para este lead/)
    assert.match((await run('meetings_send', { intro: 'Veja https://x.y' })).error, /links/)
    for (const intro of ['Sai por R$ 900', 'Dou 50% de desconto', 'São 2 mil reais']) assert.match((await run('meetings_send', { intro })).error, /valores/)
    assert.ok((await run('meetings_profile', { company: 'Zefiro', niche: 'energia', problem: 'fila', channel: 'WhatsApp', role: 'CIO', volume: '9 mil', cnpj: BIG.cnpj, intent: 'implement', intent_quote: 'quero contratar agora' })).note)
    assert.equal((await now()).thread.company, undefined, 'a CNPJ the lead never wrote')
    assert.equal((await now()).thread.intent, undefined)
    assert.equal((await run('meetings_send', { intro: 'Oi, Ana.', subject: 'Clínica', material: 'guia' })).sent, 1)
    const links = mails[0].html.match(/https:\/\/[^"'\s<>]+/g) ?? []
    assert.ok(links.some(u => u.startsWith('https://p.example/materiais/guia/')) && !links.some(u => u.includes('/press/agendar/')))
    assert.match((await run('meetings_send', { intro: 'De novo' })).error, /um e-mail por execução/)

    const route = ctx.routes.find(r => r.path === '/press/agendar')
    const server = createServer((req, res) => route.handler(req, res))
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    try {
      const url = `http://127.0.0.1:${server.address().port}/press/agendar/sdr/${card.id}`
      assert.equal((await fetch(url)).status, 404, 'closed until the agent may invite')

      const reply = (id, text, extra = {}) => handleResendEvent(press, {
        tenant, settings, deliveryId: id, event: { type: 'email.received', data: { email_id: id, to: [`card-${card.id}@r.acme.com`] } },
        fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ from: 'Ana <ana@zefiro.com.br>', text, headers: {}, ...extra }) }),
      })
      assert.equal(await reply('r1', 'Quero implementar sim. CNPJ 12.345.678/0001-95', { }), 200)
      assert.equal(await reply('r2', 'sou o presidente', { from: 'ceo@bq.com.br', authentication: { dmarc: 'fail' } }), 200)
      assert.deepEqual((await now()).thread.senders, ['ana@zefiro.com.br'], 'a forged From is not a sender')

      // A person steps into the same thread: the agent stays out until it is given back.
      const conv = (await store.listConversations(tenant.id)).find(c => c.channel === 'email')
      assert.deepEqual((await store.listMessages(tenant.id, conv.id)).map(m => m.role), ['assistant', 'user', 'user'])
      const sentByPerson = []
      await sendHuman(press, { tenant, conversation: conv, text: 'Segue a cotação.', user: { name: 'Léo' }, fetchFn: async (_u, init) => { sentByPerson.push({ key: init.headers['idempotency-key'], ...JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ id: 'h1' }) } } })
      assert.match(sentByPerson[0].subject, /^Re: Clínica/)
      assert.ok(sentByPerson[0].text.includes('Léo') && sentByPerson[0].reply_to.includes(card.id) && sentByPerson[0].key.endsWith('-2'))
      assert.equal((await now()).next_run_at, null)
      assert.equal(await reply('r3', 'Recebi'), 200)
      assert.equal((await now()).next_run_at, null, 'a reply does not wake the agent')
      await store.updateCard(tenant.id, card.id, { lane: 'doing' })
      assert.match((await run('meetings_send', { intro: 'Oi' })).error, /uma pessoa assumiu/)
      await store.updateCard(tenant.id, card.id, { lane: 'waiting' })
      await store.setConversation(tenant.id, conv.id, { status: 'bot' })
      await channels.email.onStatus({ tenant, conversation: conv, status: 'bot', user: { name: 'Léo' } })
      assert.ok((await now()).next_run_at)

      await store.updateCard(tenant.id, card.id, { lane: 'doing' })
      const ready = await run('meetings_profile', { cnpj: '12.345.678/0001-95', intent: 'implement', intent_quote: 'Quero implementar sim' })
      assert.deepEqual([ready.route, ready.company.size, ready.company.confidence], ['call', 'large', 100])
      assert.match((await run('meetings_send', { intro: 'Oi', material: 'guia' })).error, /já foi enviado/)
      assert.equal((await run('meetings_send', { intro: 'Combinado, Ana.' })).sent, 3)
      assert.ok(mails[1].html.includes(`https://p.example/press/agendar/sdr/${card.id}`))

      const page = await (await fetch(url)).text()
      const ids = [...page.matchAll(/name="slot" value="(\w+)"/g)].map(m => m[1])
      assert.ok(ids.length > 20)
      assert.equal(booked.length, 0, 'opening the page books nothing')
      const post = slot => fetch(url, { method: 'POST', body: new URLSearchParams({ slot }) })
      assert.equal((await post('forged')).status, 409)
      // Somebody took the first time after the page was opened.
      const gap = { start: '2000-01-01T00:00:00Z', end: '2999-01-01T00:00:00Z' }
      busy.push(gap)
      assert.equal((await post(ids[0])).status, 409)
      busy.pop()
      const done = await post(ids[1])
      assert.equal(done.status, 200)
      assert.match(await done.text(), /Conversa marcada/)
      assert.equal(booked.length, 1)
      assert.equal(new Date(booked[0].end) - new Date(booked[0].start), 30 * 60_000)
      assert.equal(booked[0].meet, true)
      assert.match(booked[0].id, /^[a-v0-9]{5,}$/)
      await post(ids[2])
      assert.equal(booked.length, 1, 'one call per lead')
      assert.equal((await now()).lane, 'done')
      assert.equal((await now()).thread.booked.link, 'https://meet.google.com/abc')
    } finally { server.closeAllConnections(); await new Promise(r => server.close(r)) }

    // A request to stop takes the contact off the list, for every future list and chat; a person can undo it.
    for (const how of ['reply', 'spam']) {
      const email = `${how}@ex.com`
      const lead = await store.addLead(tenant.id, { name: how, email, source: 'import' })
      const stop = await store.addCard(tenant.id, { title: how, assigneeSlug: 'agenda', lane: 'doing', leadId: lead.id, thread: { email } })
      const other = (name, args) => meetings.pressPlugin.tools.find(t => t.name === name).execute(args, { tenant, settings, agentSlug: 'agenda', t: translator(), conversation: { channel: 'task', externalId: `card:${stop.id}` } })
      if (how === 'reply') await other('meetings_profile', { intent: 'no' })
      else {
        await store.updateCard(tenant.id, stop.id, { lane: 'waiting' })
        await handleResendEvent(press, { tenant, settings, deliveryId: 's1', event: { type: 'email.complained', data: { tags: { card: stop.id } } } })
      }
      assert.ok((await store.contactBlocked(tenant.id, { email })).removed_reason)
      assert.ok((await store.addLead(tenant.id, { email, source: 'chat' })).removed_at, 'comes back removed')
      assert.equal((await store.getCard(tenant.id, stop.id)).lane, 'failed')
      await store.updateCard(tenant.id, stop.id, { lane: 'doing' })
      assert.match((await other('meetings_send', { intro: 'oi' })).error, /não escreva mais/)
      await store.restoreLead(tenant.id, lead.id)
      assert.equal(await store.contactBlocked(tenant.id, { email }), undefined)
      assert.equal((await store.getCard(tenant.id, stop.id)).thread.blocked, undefined, 'the person who restored it may reopen the card')
    }
    const bare = await store.addCard(tenant.id, { title: 'x', assigneeSlug: 'agenda', lane: 'doing', thread: { email: 'b@ex.com' } })
    const alone = (name, args) => meetings.pressPlugin.tools.find(t => t.name === name).execute(args, { tenant, settings, agentSlug: 'agenda', t: translator(), conversation: { channel: 'task', externalId: `card:${bare.id}` } })
    await alone('meetings_profile', { intent: 'no' })
    assert.match((await alone('meetings_send', { intro: 'oi' })).error, /não escreva mais/)
  } finally { await close() }
})
