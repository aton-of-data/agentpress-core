// The director plugin: closed plays as data, answer contracts as data, no regex from settings.
// Settings come from test/fixtures/director.yaml, a fictional bike shop.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import director from '../plugins/director/index.js'
import { compilePlays, enforceContracts, LIMITS, matchPlay, rewritePhrases, stripOpening } from '../plugins/director/logic.js'
import { fakeCtx, testStore } from './helpers.mjs'

const yaml = createRequire(new URL('../packages/core/package.json', import.meta.url))('js-yaml')
const SETTINGS = yaml.load(readFileSync(new URL('./fixtures/director.yaml', import.meta.url), 'utf8'))
const PLAYS = SETTINGS.plays
const id = m => matchPlay(m, PLAYS)?.id ?? null

test('the fixture plays are all valid, and the plugin is off unless a client turns it on', () => {
  assert.equal(compilePlays(PLAYS).length, PLAYS.length, 'every play is valid')
  assert.equal(director.pressPlugin.defaultEnabled, undefined)
})

test('groups are AND, phrases inside a group are OR, folded and on word boundaries', () => {
  const plays = [{ id: 'p', all: [['alfa', 'beta gama'], ['delta*']], none: ['veto'], reply: 'ok' }]
  const m = s => matchPlay(s, plays)?.id ?? null
  assert.equal(m('ALFA e DÉLTA'), 'p')
  assert.equal(m('beta  gama, deltas'), 'p', 'prefix with *, any separator')
  assert.equal(m('betagama delta'), null)
  assert.equal(m('alfas delta'), null, 'no * means the whole word')
  assert.equal(m('alfa'), null, 'every group must hit')
  assert.equal(m('alfa delta veto'), null)
  assert.equal(m('alfa delta vetos'), 'p', 'a none phrase is a whole word too')
})

test('first match wins, in order', () => {
  const plays = [{ id: 'one', all: [['x']], reply: '1' }, { id: 'two', all: [['x']], reply: '2' }]
  assert.equal(matchPlay('x', plays).text, '1')
})

test('starts: the message begins with the phrase, not punctuation before it', () => {
  assert.equal(id('Hmm, not sure'), 'vague-resume')
  assert.equal(id('  hmm'), 'vague-resume')
  assert.equal(id('...hmm'), null)
  assert.equal(id('ok hmm'), null)
  assert.equal(id('hmmm'), null)
})

test('a contact, a request for a human (pt, en, es) or a long message belongs to the model', () => {
  assert.equal(id('Telegram'), 'telegram')
  assert.equal(id('Telegram, my e-mail is a@b.co'), null)
  assert.equal(id('Telegram, call me on 11 99999-8888'), null)
  assert.equal(id('Telegram, quero falar com uma pessoa'), null)
  assert.equal(id('Telegram, I want to talk to a person'), null)
  assert.equal(id('Telegram, can I get a real human'), null)
  assert.equal(id('Telegram, quiero hablar con una persona'), null)
  assert.equal(id(`Telegram ${'a '.repeat(120)}`), null)
  assert.equal(id(''), null)
  assert.equal(id(undefined), null)
})

test('the plays mean what they were written for', () => {
  assert.equal(id('Can I take an EBIKE for a test ride?'), 'ebike-pilot-en', 'case does not matter')
  assert.equal(id('E-bike with a carbon frame, test ride?'), 'ebike-carbon', 'a none phrase moves the message to the next play')
  assert.equal(id('how long does the repair take?'), 'repair-time')
  assert.equal(id('Quanto tempo leva o conserto?'), 'repair-time', 'accents and languages are phrases like any other')
  assert.equal(id('¿Puedo traer mis piezas propias?'), 'own-parts-es')
  assert.equal(id('Posso trazer minhas peças? ¿Puedo traer mis piezas? Você sabe?'), null, 'a Portuguese "você" vetoes the Spanish play')
  assert.equal(id('I want to book a service'), 'book-service')
  assert.equal(id('I want to book a service, my email is x'), null)
})

test('hostile settings never throw and never match everything', () => {
  const evil = '(a+)+$'
  const junk = [
    undefined, null, 7, 'x', true, {}, [], [null, 3, 'x', [], { reply: 5 }],
    [{ reply: 'r' }], [{ id: 'e', all: [], reply: 'r' }], [{ id: 'e', all: [[]], reply: 'r' }], [{ id: 'e', all: [['']], reply: 'r' }],
    [{ id: 'e', all: 'abc', reply: 'r' }], [{ id: 'e', all: [[{}]], reply: 'r' }], [{ id: 'e', all: [['a']], none: 'zzz', starts: 4, reply: 'r'.repeat(LIMITS.reply + 1) }],
  ]
  for (const j of junk) assert.equal(matchPlay('a abc x', j), null, JSON.stringify(j))
  // phrases that would be a catastrophic regex are only words here
  const plays = [{ id: 'e', all: [[evil, '.*', '[a-z]+', '\\d{1,99999}', 'a|b']], reply: 'r' }]
  const t0 = process.hrtime.bigint()
  assert.equal(matchPlay('a'.repeat(200) + '!', plays), null)
  assert.equal(matchPlay('aaaa a|b', plays)?.id, 'e', 'a| and b are just words')
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 200)
})

test('sizes are capped: plays, groups, phrases, reply', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, all: [[`w${i}`]], reply: 'r' }))
  assert.equal(compilePlays(many).length, LIMITS.plays)
  assert.equal(matchPlay('w4999', many), null, 'plays past the cap are ignored')
  assert.equal(matchPlay('w59', many)?.id, 'p59')
  const wide = [{ id: 'w', all: [Array.from({ length: 5000 }, (_, i) => `q${i}`)], reply: 'r' }]
  assert.equal(matchPlay('q4000', wide), null)
  assert.equal(matchPlay('q10', wide)?.id, 'w')
  assert.equal(compilePlays([{ id: 'b', all: [['x']], reply: 'r'.repeat(LIMITS.reply + 1) }]).length, 0)
  assert.equal(matchPlay('x', [{ id: 'b', all: [['x'.repeat(5000)]], reply: 'r' }]), null)
  const t0 = process.hrtime.bigint()
  for (let i = 0; i < 200; i++) matchPlay('a b c '.repeat(40), many)
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 2000)
})

test('contracts: opening, verb, contact line and the promised clause', () => {
  const run = (msg, reply) => enforceContracts(msg, reply, SETTINGS)
  assert.match(run('', 'Sure, a tune-up is the service for gears and brakes. Want to book one?'), /^A tune-up/)
  assert.equal(run('', 'Sure. Ok.'), 'Sure. Ok.', 'nothing left to say: keep it')
  assert.equal(run('', 'Sureness is what the plan gives you here.'), 'Sureness is what the plan gives you here.')
  assert.equal(run('', 'Great question! The workshop team fixing the brakes today.'), 'The workshop team fixes the brakes today.')
  assert.equal(run('', 'Who fixes it is the workshop team on Mondays.'), 'The workshop team fixes it on Mondays.')
  assert.equal(run('My e-mail is a@b.co', 'Noted your contact.'), 'Noted your contact. The team will call you.')
  assert.equal(run('My e-mail is a@b.co', 'The team noted your contact.'), 'The team noted your contact.')
  assert.equal(run('My carbon frame cracked', 'We can look at it. Want to book?'), 'We can look at it. The workshop team checks it before any repair. Want to book?')
  assert.equal(run('My carbon frame cracked', 'Bring it in.'), 'Bring it in. The workshop team checks it before any repair.')
  assert.equal(run('My carbon frame cracked', 'The workshop team checks it first.'), 'The workshop team checks it first.')
  assert.equal(run('My carbon frame cracked', 'It is checked by the workshop team.'), 'It is checked by the workshop team.')
  assert.equal(run('Our own mechanic looks at the frame', 'Fine, bring it.'), 'Fine, bring it.')
  assert.equal(run('Do you sell frames?', 'Yes. '.repeat(120)), 'Yes. '.repeat(120), 'long answers are left alone')
  assert.equal(run('My carbon frame cracked', 'Yes. The team, after a break. Ok.'), 'Yes. The team, after a break. Ok. The workshop team checks it before any repair.', 'a sentence break separates team and verb')
})

test('contracts do nothing without settings, and ignore malformed ones', () => {
  assert.equal(enforceContracts('a@b.co Instagram', 'Claro, tudo certo por aqui.'), 'Claro, tudo certo por aqui.')
  const junk = { openings: 'claro', rewrites: [null, { from: 1 }, { from: 'a' }], contact_line: 'x', promise: { when: 'instagram', add: 9, present: 4 } }
  assert.equal(enforceContracts('a@b.co Instagram', 'Claro, tudo certo por aqui.', junk), 'Claro, tudo certo por aqui.')
  assert.equal(stripOpening('Claro, tudo certo por aqui hoje.', [{}, 4, '*', '']), 'Claro, tudo certo por aqui hoje.')
  assert.equal(rewritePhrases('a b c', [{ from: 'b', to: 'x'.repeat(500) }]), 'a b c')
  const bomb = Array.from({ length: 5000 }, (_, i) => ({ from: `w${i}`, to: 'z' }))
  assert.equal(rewritePhrases('w1 w4000', bomb), 'z w4000')
  assert.equal(enforceContracts('Instagram', 'Dá, vai.', { promise: { when: ['instagram'], add: 'Feito.', present: [{ before: ['(a+)+$'], after: ['x'], within: 'NaN' }, { any: '.*' }] } }), 'Dá, vai. Feito.')
})

// The runtime end to end: the hook answers with no model, the same turn on the task channel does not.
test('runtime: a play answers as hook:director with no model call; a model answer is polished; task is untouched', async t0 => {
  const ctx = fakeCtx()
  const { store, close } = await testStore()
  t0.after(close)
  const reg = new PluginRegistry(ctx, store, { binding: () => undefined })
  reg.registerPlugin(director.pressPlugin, { source: 'test' })
  const rt = new TurnRuntime(ctx, store, reg, { llmMode: 'offline' })
  const spec = { name: 'dir', agents: [{ slug: 'desk', name: 'Desk', instructions: 'ok' }, { slug: 'workshop', name: 'Workshop', instructions: 'ok', keywords: ['spoke'] }] }
  const tenant = await store.createTenant({ slug: 'dir', name: 'dir', spec })
  await store.publish(tenant.id, { by: 'test' })
  await store.setTenantPlugin(tenant.id, 'director', { enabled: true, settings: SETTINGS })
  const turns = []
  rt.sessionFor = async () => ({ fresh: false, entry: { sessionId: 's', model: 'offline', agent: {} } })
  rt.drive = async () => {
    turns.push('model')
    return { status: 'completed', text: 'Sure, the workshop team fixing the brakes today.', sessionId: 's', model: 'offline', tools: [] }
  }
  const run = (channel, text) => rt.runTurn({ tenant: store.getTenant(tenant.id), channel, externalId: `v-${channel}`, text })

  const played = await run('web', 'Can I book on Telegram?')
  assert.equal(played.reply, PLAYS.find(p => p.id === 'telegram').reply)
  assert.equal(played.agentSlug, 'desk', 'the agent the router chose is credited')
  assert.deepEqual(turns, [], 'no model call')
  const conv = await store.getOrCreateConversation(tenant.id, 'web', 'v-web')
  const rows = await store.listMessages(tenant.id, conv.id)
  assert.deepEqual(rows.map(r => [r.role, r.agent_slug ?? null]), [['user', null], ['assistant', 'desk']])
  const [run1] = (await store.pool.query('SELECT route, status, llm_calls FROM press_runs WHERE tenant_id = $1', [tenant.id])).rows
  assert.deepEqual([run1.route, run1.status, Number(run1.llm_calls)], ['hook:director', 'completed', 0])

  const modelled = await run('web', 'What do you charge?')
  assert.equal(modelled.reply, 'The workshop team fixes the brakes today.', 'opening and verb fixed on the way out')
  assert.deepEqual(turns, ['model'])

  const task = await run('task', 'Can I book on Telegram?')
  assert.deepEqual(turns, ['model', 'model'], 'internal agents never get a play')
  assert.equal(task.reply, 'Sure, the workshop team fixing the brakes today.', 'nor a rewrite')
})
