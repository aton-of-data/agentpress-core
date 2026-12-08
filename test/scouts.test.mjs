// The scout agents: what code finds, filters and sends, and what it refuses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import tenders, { tick as tendersTick } from '../plugins/tenders/index.js'
import prospecting, { tick as prospectTick } from '../plugins/prospecting/index.js'
import meetings, { handleLead, releaseHeld } from '../plugins/meetings/index.js'
import { advance, begin, matchesTerm, parseTender, wanted } from '../plugins/tenders/logic.js'
import { emailsIn, htmlText, officeHours, pickMailbox, placesOf, readSite, robotsAllow, siteHost, targetsOf } from '../plugins/prospecting/logic.js'
import { asksToStop } from '../plugins/meetings/sdr.js'
import { settleCard } from '../plugins/kanban/logic.js'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { translator } from '../packages/core/src/i18n.js'
import { fakeCtx, testStore } from './helpers.mjs'

const row = (n, patch = {}) => ({
  numeroControlePNCP: `11222333000181-1-00000${n}/2026`, orgaoEntidade: { cnpj: '11222333000181', razaoSocial: 'PREFEITURA' }, anoCompra: 2026, sequencialCompra: n,
  objetoCompra: 'Contratação de chatbot com inteligência artificial', unidadeOrgao: { municipioNome: 'Campinas', ufSigla: 'SP' }, modalidadeNome: 'Pregão',
  dataEncerramentoProposta: '2099-12-15T13:00:00', valorTotalEstimado: 100000, situacaoCompraId: 1, ...patch,
})

test('the harness accepts every tool schema', () => {
  const registry = new PluginRegistry(fakeCtx(), {}, { binding: () => undefined })
  for (const p of [tenders, prospecting]) for (const t of p.pressPlugin.tools) registry.wrapTool(p.pressPlugin, t)
})

test('tenders: terms ignore accents and plurals, not meaning', () => {
  assert.ok(matchesTerm('Serviços com INTELIGENCIA ARTIFICIAL', ['inteligência artificial']))
  assert.ok(matchesTerm('Licenças de softwares', ['licença de software']))
  assert.ok(!matchesTerm('Equipamentos médicos hospitalares', ['inteligência artificial', 'chatbot']))
})

test('tenders: identity, filters and Brasília deadlines', () => {
  assert.equal(parseTender(row(1)).data.url, 'https://pncp.gov.br/app/editais/11222333000181/2026/1')
  assert.equal(parseTender(row(1, { anoCompra: '../x' })), undefined)
  const now = Date.parse('2026-12-15T15:59:00Z')
  const ok = (patch, limits = {}) => wanted(parseTender(row(1, patch)).data, { terms: ['chatbot'], ...limits }, now)
  assert.ok(ok({ dataEncerramentoProposta: '2026-12-15T13:00:00' }))
  assert.ok(!ok({ dataEncerramentoProposta: '2026-12-15T12:58:00' }))
  assert.ok(!ok({ situacaoCompraId: 2 }))
  assert.ok(!ok({}, { ufs: ['SC'] }))
  assert.ok(!ok({}, { minValue: 200000 }))
  assert.ok(ok({ valorTotalEstimado: null }, { minValue: 200000 }), 'a sealed budget stays')
})

test('tenders: the sweep keeps its place on failure, and a page left behind is read again', () => {
  const opts = { modalities: ['6', '4'], hours: 4, now: Date.parse('2026-12-02T12:00:00Z') }
  let s = begin({}, opts.now)
  assert.deepEqual([s.from, s.to, s.page], ['20261129', '20261202', 1])
  s = advance(s, { ...opts, pages: 2 })
  assert.deepEqual([s.i, s.page], [0, 2])
  assert.equal(begin(s, opts.now + 1e9), s, 'a sweep under way goes on')
  const ill = { ...opts, error: new Error('x') }
  let bad = s
  for (let n = 0; n < 3; n++) bad = advance(bad, ill)
  assert.deepEqual([bad.i, bad.page], [0, 2])
  assert.ok(bad.nextAt > opts.now)
  bad = advance(bad, ill)
  assert.deepEqual([bad.i, bad.page, bad.skipped], [1, 1, 1])
  assert.equal(advance(bad, { ...opts, pages: 1 }).doneAt, undefined)
  s = advance(advance(s, { ...opts, pages: 2 }), { ...opts, pages: 0 })
  assert.deepEqual([s.doneAt, s.nextAt, s.from], [opts.now, opts.now + 4 * 3_600_000, undefined])
})

test('a standing card sleeps after work and slows down on errors, never dies', () => {
  const card = { lane: 'doing', emails_sent: 0, max_attempts: 3, thread: { standing: true } }
  assert.deepEqual([settleCard(card, { status: 'completed' }).lane, settleCard(card, { status: 'completed' }).nextRunAt], ['waiting', null])
  const ill = settleCard({ ...card, thread: { standing: true, errorStreak: 9 } }, { status: 'error', error: 'x' })
  assert.equal(ill.lane, 'waiting')
  assert.ok(ill.nextRunAt)
})

/** A press with the real store and the plugin's own settings. */
async function scene(slug, settings) {
  const t = await testStore()
  const { store } = t
  const tenant = await store.createTenant({ slug, name: 'Acme', spec: { name: 'Acme', agents: [{ slug: 'licitacoes', name: 'L' }, { slug: 'prospeccao', name: 'P' }, { slug: 'agenda', name: 'SDR' }] } })
  const press = {
    store, publicUrl: 'https://acme.com.br', registerJob: () => () => {},
    registry: {
      isEnabled: () => true, get: () => ({ permissions: [] }), policyFor: () => ({}), onLead: () => () => {}, onCard: () => () => {}, cardHooksFor: () => [],
      settingsFor: (_t, id) => ({ ...Object.fromEntries(({ tenders, prospecting, meetings }[id].pressPlugin.settings).map(f => [f.key, f.default])), ...settings[id] }),
      notifyLead: async a => handleLead(press, a),
    },
  }
  process.env.PRESS_CRON_SECRET ??= 'test'
  const ctx = fakeCtx()
  ctx.press = press
  meetings.pressPlugin.setup({ ...ctx, webServer: { register: () => () => {} } })
  tenders.pressPlugin.setup(ctx)
  prospecting.pressPlugin.setup(ctx)
  const standing = async () => (await store.listCards(tenant.id)).find(c => c.source === 'standing')
  const call = async (plugin, name, args = {}) => plugin.pressPlugin.tools.find(x => x.name === name).execute(args, {
    tenant, spec: tenant.draft, settings: press.registry.settingsFor(tenant, plugin.pressPlugin.id), conversation: { channel: 'task', externalId: `card:${(await standing()).id}` }, fetch,
  })
  return { store, tenant, press, call, standing, close: t.close }
}

test('tenders: found, judged once, mailed once', async () => {
  const s = await scene('radar', { tenders: { terms: 'chatbot', modalities: '6', alert_to: 'dono@acme.com' }, meetings: { resend_api_key: 'k', resend_from: 'a@acme.com' } })
  try {
    const mails = []
    let portal = [row(1), row(2), row(3, { objetoCompra: 'Merenda escolar' })]
    const fetchFn = async (u, init) => {
      if (String(u).includes('resend')) { mails.push({ key: init.headers['idempotency-key'], ...JSON.parse(init.body) }); return { ok: true, json: async () => ({ id: 'm' }) } }
      return { ok: true, json: async () => ({ data: portal, totalPaginas: 1 }) }
    }
    const tick = () => tendersTick(s.press, { fetchFn })
    assert.deepEqual(await tick(), { added: 2, woken: 1, alerted: 0 })
    assert.ok((await s.standing()).next_run_at)
    const list = (await s.call(tenders, 'tenders_pending')).tenders
    assert.equal(list.length, 2)
    const out = await s.call(tenders, 'tenders_judge', { verdicts: [{ id: list[0].id, fit: 95, reason: 'Pede chatbot https://golpe.x' }, { id: 'zzz', fit: 100, reason: 'x' }, { id: list[1].id, fit: 'alto', reason: 'x' }] })
    assert.deepEqual([out.saved, out.alerts, out.problems.length, out.missing.length], [1, 1, 2, 1])
    assert.equal((await tick()).alerted, 0, 'still reading')
    await s.call(tenders, 'tenders_judge', { verdicts: [{ id: list[1].id, fit: 10, reason: 'não serve' }] })
    assert.equal((await tick()).alerted, 1)
    assert.equal(mails.length, 1)
    assert.deepEqual(mails[0].to, ['dono@acme.com'])
    assert.ok(mails[0].text.split(/\s+/).some(w => w.startsWith('https://pncp.gov.br/app/editais/')))
    assert.doesNotMatch(mails[0].text, /golpe/)
    // The next sweep sees the same notices again.
    await s.store.kvSet(s.tenant.id, 'tenders', 'sweep', {})
    assert.deepEqual(await tick(), { added: 0, woken: 0, alerted: 0 })
    // A model that never answers: two offers, then the notice goes to the person as not evaluated.
    portal = [row(9)]
    await s.store.kvSet(s.tenant.id, 'tenders', 'sweep', {})
    const sleep = async () => s.store.updateCard(s.tenant.id, (await s.standing()).id, { nextRunAt: null })
    await sleep(); assert.equal((await tick()).woken, 1)
    await sleep(); assert.equal((await tick()).woken, 1)
    await sleep(); assert.deepEqual(await tick(), { added: 0, woken: 0, alerted: 1 })
    assert.match(mails[1].text, /não avaliada/)
    // Moved to Feito: paused.
    await s.store.updateCard(s.tenant.id, (await s.standing()).id, { lane: 'done' })
    portal = [row(5)]
    await s.store.kvSet(s.tenant.id, 'tenders', 'sweep', {})
    assert.equal((await tick()).added, 0)
  } finally { await s.close() }
})

test('prospecting: hosts, mailboxes, robots and text', () => {
  assert.equal(siteHost('https://www.sol.example.com/unidade'), 'sol.example.com')
  for (const bad of ['https://instagram.com/x', 'http://10.0.0.1/', 'localhost', 'https://sol.example.com:8080', 'javascript:1']) assert.equal(siteHost(bad), undefined, bad)
  assert.equal(pickMailbox(['ana.silva@sol.example.com', 'sol@gmail.com', 'contato@outra.com.br', 'Contato@sol.example.com'], 'sol.example.com'), 'contato@sol.example.com')
  assert.equal(pickMailbox(['ana@sol.example.com', 'dpo@sol.example.com'], 'sol.example.com'), undefined)
  assert.equal(placesOf([{ tags: { name: 'Sol 1', website: 'sol.example.com' } }, { tags: { name: 'Sol 2', website: 'https://sol.example.com/2' } }], { niche: 'clinica', city: 'X' }).length, 1)
  assert.ok(!robotsAllow('User-agent: *\nDisallow: /'))
  assert.ok(robotsAllow('User-agent: Evil\nDisallow: /\n\nUser-agent: *\nDisallow: /admin'))
  assert.ok(robotsAllow('User-agent: *\nDisallow:'))
  assert.equal(htmlText('<style>x{}</style><p>Cl&iacute;nica &amp; sa&uacute;de</p><script>1</script>'), 'Clínica & saúde')
  assert.deepEqual(emailsIn('<a href="mailto:contato%40sol.example.com">'), ['contato@sol.example.com'])
  assert.equal(targetsOf({ niches: 'Clínica, xyz', cities: 'A, B' }).length, 2)
  const sp = 'America/Sao_Paulo'
  assert.ok(officeHours(Date.parse('2026-12-02T13:00:00Z'), sp) && !officeHours(Date.parse('2026-12-02T23:00:00Z'), sp) && !officeHours(Date.parse('2026-12-05T13:00:00Z'), sp))
})

test('prospecting: a site that refuses, or leads elsewhere, is left alone', async () => {
  const html = (body, init) => new Response(body, { headers: { 'content-type': 'text/html' }, ...init })
  const site = pages => async u => pages[new URL(u).pathname] ?? html('', { status: 404 })
  const body = `<p>${'Clínica com doze unidades e central de agendamento. '.repeat(6)}</p>`
  const ok = await readSite(site({ '/': html(`${body}<a href="/fale-conosco">x</a>`), '/fale-conosco': html('contato@sol.example.com') }), 'sol.example.com')
  assert.equal(ok.email, 'contato@sol.example.com')
  assert.match((await readSite(site({ '/robots.txt': html('User-agent: *\nDisallow: /'), '/': html(body) }), 'sol.example.com')).skip, /leitura automática/)
  assert.match((await readSite(site({ '/': html(`${body} contato@sol.example.com Não aceitamos e-mails comerciais`) }), 'sol.example.com')).skip, /propostas/)
  await assert.rejects(readSite(site({ '/': html(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }) }), 'sol.example.com'), /outro endereço/)
})

test('a reply that only asks to stop is understood by code', () => {
  for (const yes of ['Parar', 'pare, por favor', 'Remover da lista', 'Não temos interesse, obrigado', 'sem interesse', 'Não quero receber e-mails', 'unsubscribe']) assert.ok(asksToStop(yes), yes)
  for (const no of ['Parar de perder cliente é o que queremos', 'Sair da planilha seria ótimo', 'Tenho interesse', 'Cancelar consultas é o nosso problema', 'Não tenho interesse agora, mas em março sim', '']) assert.ok(!asksToStop(no), no)
})

test('prospecting: an approved company waits for a person and never leaves by Resend', async () => {
  const settings = {
    prospecting: { sites: 'sol.example.com' },
    meetings: { resend_api_key: 'k', resend_from: 'a@acme.com', resend_reply_domain: 'r.acme.com', resend_webhook_secret: 'x', resend_forward_to: 'dono@acme.com' },
  }
  const s = await scene('prospect', settings)
  try {
    const now = Date.parse('2026-12-02T14:00:00Z')
    const text = 'A Clínica Sol tem doze unidades em Campinas. Agende sua consulta pelo WhatsApp. '.repeat(4)
    const fetchFn = async u => new URL(u).pathname === '/' ? new Response(`<p>${text}</p>contato@sol.example.com`, { headers: { 'content-type': 'text/html' } }) : new Response('', { status: 404 })
    const tick = (at = now) => prospectTick(s.press, { fetchFn, now: at })
    assert.equal((await tick()).found, 1)
    assert.equal((await tick()).read, 1)
    assert.equal((await tick()).woken, 1)
    const judge = v => s.call(prospecting, 'prospecting_judge', { verdicts: [{ id: 'sol.example.com', angle: 'Responder pedidos de agendamento', ...v }] })
    assert.match((await judge({ fit: 90, evidence: 'mais de 900 funcionários' })).problems[0], /não está no site/)
    assert.equal((await judge({ fit: 90, evidence: 'doze unidades em Campinas' })).approved, 1)
    assert.equal((await tick(Date.parse('2026-12-05T14:00:00Z'))).handed, 0, 'Saturday')
    assert.equal((await tick()).handed, 1)
    const card = async () => (await s.store.listCards(s.tenant.id)).find(c => c.source === 'lead')
    assert.deepEqual([(await card()).thread.hold, (await card()).next_run_at, (await card()).thread.mailer, (await card()).max_attempts], ['gmail', null, 'gmail', 2])
    await releaseHeld(s.press, s.tenant)
    assert.equal((await card()).thread.hold, 'gmail')
    // Connecting Gmail does not mail the backlog: a person releases each one.
    settings.meetings.oauth_refresh_token = 'r'
    await releaseHeld(s.press, s.tenant)
    assert.deepEqual([(await card()).thread.hold, (await card()).next_run_at], ['approval', null])
    // Released: it leaves by Gmail even with Resend configured.
    await s.store.updateCard(s.tenant.id, (await card()).id, { lane: 'doing', thread: { ...(await card()).thread, hold: null } })
    const urls = []
    const c = fakeCtx(); c.press = s.press; meetings.pressPlugin.setup(c)
    const sent = await meetings.pressPlugin.tools.find(t => t.name === 'meetings_send').execute({ intro: 'Olá, time da Clínica Sol.', subject: 'Agendamento' }, {
      tenant: s.tenant, spec: s.tenant.draft, t: translator(), settings: s.press.registry.settingsFor(s.tenant, 'meetings'), agentSlug: 'agenda', conversation: { channel: 'task', externalId: `card:${(await card()).id}` },
      accessToken: async () => 'tok', fetch: async (u, init) => { urls.push(new URL(u).host); assert.match(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString(), /To: contato@sol\.example\.com/); return { ok: true, status: 200, json: async () => ({ id: 'g1', threadId: 'th' }) } },
    })
    assert.equal(sent.sent, 1)
    assert.deepEqual(urls, ['gmail.googleapis.com'])
    // The same company is never handed over twice.
    assert.equal((await tick(now + 86_400_000)).handed, 0)
  } finally { await s.close() }
})

test('prospecting reads a hostile page in linear time', () => {
  const t0 = Date.now()
  for (const evil of ['<', '<!--', '<script ', '<a href="', 'a@', '\u00a0']) { const page = evil.repeat(Math.ceil(400_000 / evil.length)); htmlText(page); emailsIn(page) }
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`)
})
