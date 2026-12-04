
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { utcStamp } from '../packages/core/src/time.js'
import { settleCard } from '../plugins/kanban/logic.js'
import { drain, runOnce } from '../plugins/kanban/logic.js'
import { startApp, testStore } from './helpers.mjs'

test('settleCard counts failures, not emails, and a budget wait is not a failure', () => {
  const now = Date.parse('2026-12-01T15:00:00Z')
  const base = { lane: 'doing', emails_sent: 0, max_attempts: 3, retry_minutes: 60, thread: {} }
  assert.equal(settleCard({ ...base, lane: 'waiting' }, { status: 'completed' }, now), null)
  const budget = settleCard(base, { status: 'refused', error: 'budget' }, now)
  assert.equal(budget.lane, 'waiting')
  assert.equal(budget.nextRunAt, utcStamp(now + 3_600_000))
  assert.equal(budget.thread.errorStreak, 0)
  const once = settleCard(base, { status: 'error', error: 'boom' }, now)
  assert.equal(once.lane, 'waiting')
  assert.equal(once.thread.errorStreak, 1)
  const third = settleCard({ ...base, thread: { errorStreak: 2 } }, { status: 'refused', error: 'nope' }, now)
  assert.equal(third.lane, 'failed')
  assert.equal(third.nextRunAt, null)
  const noEmail = settleCard({ ...base, thread: { noEmail: true }, report: 'Lead sem e-mail. O agente não insiste.' }, { status: 'completed' }, now)
  assert.equal(noEmail.lane, 'failed')
  const spent = settleCard({ ...base, emails_sent: 3 }, { status: 'completed' }, now)
  assert.equal(spent.lane, 'failed')
  const wait = settleCard(base, { status: 'completed' }, now)
  assert.equal(wait.lane, 'waiting')
  assert.equal(wait.nextRunAt, utcStamp(now + 60 * 60_000))
  assert.equal(wait.lockedUntil, null)
})

test('claim hands each due card to one worker', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'claim', name: 'Claim', spec: { name: 'Claim', agents: [{ slug: 'agenda', name: 'Agenda' }] } })
    const due = async (title, nextRunAt, extra = {}) => store.addCard(tenant.id, { title, assigneeSlug: 'agenda', nextRunAt, ...extra })
    const locked = await due('locked', '2000-01-01 00:00:00', { lane: 'waiting' })
    await store.updateCard(tenant.id, locked.id, { lockedUntil: utcStamp(Date.now() + 3_600_000) })
    await due('doing', '2000-01-01 00:00:00', { lane: 'doing' })
    const a = await due('a', '2000-01-01 00:00:01')
    const b = await due('b', '2000-01-01 00:00:02')
    const [first, second] = await Promise.all([store.claimDueCards({ limit: 1 }), store.claimDueCards({ limit: 1 })])
    const ids = [first[0]?.id, second[0]?.id].sort()
    assert.deepEqual(ids, [a.id, b.id].sort())
    assert.equal(first[0].lane, 'doing')
    assert.ok(first[0].locked_until)
    assert.deepEqual(await store.claimDueCards({ limit: 1 }), [])
    assert.equal((await store.getCard(tenant.id, locked.id)).lane, 'waiting')

    // A worker that died mid-turn leaves `doing` with an expired lock: the card is taken again.
    const stale = await due('stale', '2000-01-01 00:00:03', { lane: 'doing' })
    await store.updateCard(tenant.id, stale.id, { lockedUntil: '2000-01-01 00:00:00' })
    const [again] = await store.claimDueCards({ limit: 1 })
    assert.equal(again?.id, stale.id)
    assert.ok(again.locked_until > utcStamp())
  } finally { await close() }
})

test('a cron tick drains due cards and every turn is written on the card', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({ slug: 'drain', name: 'Drain', spec: { name: 'Drain', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] } })
    const conv = await store.getOrCreateConversation(tenant.id, 'task', 'card:x', 'x')
    let n = 0
    const press = {
      store,
      registry: { isEnabled: () => true, settingsFor: () => ({}) },
      runtime: { async runTurn() { n++; return { status: 'completed', runId: `run-${n}`, reply: `feito ${n}`, conversationId: conv.id } } },
    }
    for (const title of ['a', 'b', 'c']) await store.addCard(tenant.id, { title, assigneeSlug: 'agenda', lane: 'backlog', nextRunAt: '2000-01-01 00:00:00', thread: { wake: 'first' } })
    assert.deepEqual(await drain(press, { deadline: Date.now() + 120_000 }), { ran: 3 })
    assert.deepEqual(await drain(press, { deadline: Date.now() + 120_000 }), { ran: 0 })
    assert.deepEqual(await drain(press, { deadline: Date.now() + 10_000 }), { ran: 0 })
    const [card] = (await store.listCards(tenant.id)).filter(c => c.title === 'a')
    assert.equal(card.conversation_id, conv.id)
    const kinds = (await store.listCardEvents(tenant.id, card.id)).map(e => e.kind)
    assert.deepEqual(kinds, ['created', 'start', 'run', 'settle'])
    const run = (await store.listCardEvents(tenant.id, card.id)).find(e => e.kind === 'run')
    assert.match(run.detail.runId, /^run-/)
    assert.match(run.detail.reply, /^feito/)
    const start = (await store.listCardEvents(tenant.id, card.id)).find(e => e.kind === 'start')
    assert.equal(start.detail.why, 'primeira execução')
  } finally { await close() }
})

test('the worker settles a turn without burning an email, and skips a held card', async () => {
  const { store, close } = await testStore()
  try {
    const tenant = await store.createTenant({
      slug: 'worker', name: 'Worker',
      spec: { name: 'Worker', agents: [{ slug: 'agenda', name: 'Agenda', internal: true }] },
    })
    const calls = []
    const scripted = []
    const flags = { kanban: true }
    const press = {
      store,
      flags,
      registry: {
        isEnabled: (_t, id) => id === 'kanban' ? flags.kanban : false,
        settingsFor: () => ({}),
      },
      runtime: { async runTurn(input) { calls.push(input); return scripted.shift() ?? { status: 'completed' } } },
    }
    const add = (title, extra = {}) => store.addCard(tenant.id, {
      title, assigneeSlug: 'agenda', lane: 'backlog', nextRunAt: '2000-01-01 00:00:00', retryMinutes: 1440, maxAttempts: 3, ...extra,
    })
    const only = async title => (await store.listCards(tenant.id)).find(c => c.title === title)

    await add('ok')
    await runOnce(press)
    const ok = await only('ok')
    assert.equal(ok.lane, 'waiting')
    assert.equal(ok.emails_sent, 0)
    assert.equal(calls.at(-1).channel, 'task')
    assert.equal(calls.at(-1).agentSlug, 'agenda')
    assert.equal(calls.at(-1).externalId, `card:${ok.id}`)

    scripted.push({ status: 'refused', error: 'budget' })
    await add('budget')
    await runOnce(press)
    const budget = await only('budget')
    assert.equal(budget.lane, 'waiting')
    assert.equal(budget.emails_sent, 0)
    const at = Date.parse(budget.next_run_at.replace(' ', 'T') + 'Z')
    assert.ok(Math.abs(at - (Date.now() + 3_600_000)) < 15_000)

    await add('bare', { thread: { noEmail: true }, maxAttempts: 1 })
    await runOnce(press)
    assert.equal((await only('bare')).lane, 'failed')

    const before = calls.length
    await add('hold', { thread: { hold: 'google', email: 'a@b.c' } })
    await runOnce(press)
    const held = await only('hold')
    assert.equal(held.lane, 'backlog')
    assert.equal(held.next_run_at, null)
    assert.equal(calls.length, before)

    await add('missing', { assigneeSlug: 'ninguém' })
    await runOnce(press)
    assert.equal((await only('missing')).lane, 'backlog')
    assert.equal(calls.length, before)

    flags.kanban = false
    await add('off')
    await runOnce(press)
    assert.equal((await only('off')).next_run_at, null)
    assert.equal(calls.length, before)

    flags.kanban = true
    press.tryAcquireTurn = () => undefined
    await add('busy')
    await runOnce(press)
    const busy = await only('busy')
    assert.equal(busy.lane, 'waiting')
    assert.equal(calls.length, before)
    const soon = Date.parse(busy.next_run_at.replace(' ', 'T') + 'Z')
    assert.ok(Math.abs(soon - (Date.now() + 30_000)) < 15_000)
  } finally { await close() }
})

test('the cron route runs the jobs only with the secret', async () => {
  const ran = []
  const jobs = new Map([['one', async ({ deadline }) => { ran.push(deadline); return { ran: 1 } }]])
  const app = await startApp({ jobs })
  const prev = process.env.CRON_SECRET
  try {
    delete process.env.CRON_SECRET
    assert.equal((await fetch(`${app.base}/press/cron/tick`)).status, 404)
    process.env.CRON_SECRET = 's3cret-for-test'
    assert.equal((await fetch(`${app.base}/press/cron/tick`, { headers: { authorization: 'Bearer nope' } })).status, 404)
    const ok = await fetch(`${app.base}/press/cron/tick`, { headers: { authorization: 'Bearer s3cret-for-test' } })
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.deepEqual(body.jobs.one.result, { ran: 1 })
    assert.equal(ran.length, 1)
    assert.ok(ran[0] > Date.now())
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prev
    await app.close()
  }
})
