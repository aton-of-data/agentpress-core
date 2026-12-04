// Lead list: CSV, manual contact, removal that also silences the agent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeCsv, leadsFromCsv, parseCsv } from '../apps/studio/csv.js'
import { REMOVED } from '../packages/core/src/leads.js'
import { utcStamp } from '../packages/core/src/time.js'
import { startApp, testStore } from './helpers.mjs'

test('csv from Excel, Sheets and a CRM becomes leads', () => {
  const excel = Buffer.from('Nome;E-mail;Telefone;Razão Social\r\nJoão;joao@ex.com;(11) 98888-7777;"Padaria; Filhos ""SA"""\r\n;;;\r\n', 'latin1')
  const { leads, columns } = leadsFromCsv(decodeCsv(excel))
  assert.deepEqual(leads, [{ name: 'João', email: 'joao@ex.com', phone: '(11) 98888-7777', company: 'Padaria; Filhos "SA"', interest: '' }])
  assert.equal(columns.company, 'Razão Social')
  assert.equal(leadsFromCsv('﻿First Name,Last Name,Email\nAna,Lima,ana@ex.com').leads[0].name, 'Ana Lima')
  assert.deepEqual(parseCsv('a,b\n"x\ny",2'), [['a', 'b'], ['x\ny', '2']])
  assert.throws(() => leadsFromCsv('ana@ex.com,Ana\nb@ex.com,Bia'), /primeira linha/)
  assert.throws(() => leadsFromCsv(''), /vazio/)
})

test('adding skips invalid, repeated and removed contacts; roles and clients are separate', async () => {
  const app = await startApp()
  try {
    const { store, api } = app
    const t = await store.createTenant({ slug: 'ld', name: 'Ld', spec: { name: 'Ld', agents: [] } })
    const other = await store.createTenant({ slug: 'ld2', name: 'Ld2', spec: { name: 'Ld2', agents: [] } })
    const url = `/tenants/${t.id}/leads`
    const add = async (leads, source) => (await api('POST', url, { body: { leads, source } })).data
    const r = await add([{ name: '<b>Ana</b>', email: 'ANA@ex.com', company: 'Acme' }, { email: 'ana@ex.com' }, { name: 'x', email: 'ruim' }, { phone: '11 98888-7777' }], 'import')
    assert.deepEqual({ ...r, ids: r.ids.length }, { ids: 2, duplicates: 1, removed: 0, invalid: 1 })
    const list = (await api('GET', url)).data
    const ana = list.find(l => l.email === 'ana@ex.com')
    assert.equal(ana.source, 'import'); assert.equal(ana.company, 'Acme'); assert.doesNotMatch(ana.name, /[<>]/)

    const gone = await api('POST', `${url}/${ana.id}/remove`, { body: { reason: 'Empresa falsa' } })
    assert.equal(gone.status, 200)
    assert.equal((await api('GET', url)).data.length, 1)
    assert.equal((await api('GET', `${url}/removed`)).data[0].removed_reason, 'Empresa falsa')
    assert.equal((await add([{ email: 'ana@ex.com' }])).removed, 1)
    // The chat may capture it again: stored, still off the list.
    assert.ok((await store.addLead(t.id, { email: 'Ana@ex.com' })).removed_at)
    assert.equal((await api('GET', url)).data.length, 1)
    assert.equal(await store.contactBlocked(other.id, { email: 'ana@ex.com' }), undefined)
    assert.equal((await api('POST', `/tenants/${other.id}/leads/${ana.id}/remove`, { body: {} })).status, 404)
    assert.equal((await api('POST', `${url}/abc/remove`, { body: {} })).status, 404)
    await api('POST', `${url}/${ana.id}/restore`, { body: {} })
    assert.equal(await store.contactBlocked(t.id, { email: 'ana@ex.com' }), undefined)

    const uid = await store.upsertUser({ email: 'v@ex.com', name: 'V' })
    await store.setMembership(uid, t.id, 'viewer')
    const token = await store.issueToken(uid, 'test')
    assert.equal((await api('POST', url, { token, body: { leads: [{ email: 'z@ex.com' }] } })).status, 403)
    await store.setMembership(uid, t.id, 'attendant')
    assert.equal((await api('POST', url, { token, body: { leads: [{ email: 'z@ex.com' }] } })).status, 200)
  } finally { await app.close() }
})

test('contacting a list spaces the cards out', async () => {
  const app = await startApp()
  try {
    const { store, api, registry } = app
    const t = await store.createTenant({ slug: 'ct', name: 'Ct', spec: { name: 'Ct', agents: [] } })
    const url = `/tenants/${t.id}/leads`
    const ids = (await api('POST', url, { body: { leads: ['a@ex.com', 'b@ex.com', 'c@ex.com'].map(email => ({ email })).concat({ phone: '11988887777' }) } })).data.ids
    assert.equal((await api('POST', `${url}/contact`, { body: { ids } })).status, 409)
    registry.isEnabled = () => true
    registry.onLead(({ tenant, lead }) => store.addCard(tenant.id, { title: lead.email, leadId: lead.id, assigneeSlug: 'agenda', nextRunAt: utcStamp() }))
    const before = Date.now()
    assert.deepEqual((await api('POST', `${url}/contact`, { body: { ids: ids.slice(0, 2), perDay: 24 } })).data, { started: 2, skipped: 0 })
    assert.deepEqual((await api('POST', `${url}/contact`, { body: { ids, perDay: 24 } })).data, { started: 1, skipped: 3 })
    const hours = []
    for (const id of ids.slice(0, 3)) hours.push(Math.round((Date.parse(`${(await store.getCardByLead(t.id, id)).next_run_at}Z`) - before) / 3_600_000) || 0)
    assert.deepEqual(hours, [0, 1, 2])
  } finally { await app.close() }
})

test('a removed lead is never worked, even by the turn already running', async () => {
  const { store, close } = await testStore()
  try {
    const t = await store.createTenant({ slug: 'rm', name: 'Rm', spec: { name: 'Rm', agents: [] } })
    const lead = await store.addLead(t.id, { email: 'f@ex.com' })
    const card = await store.addCard(t.id, { title: 'f', leadId: lead.id, assigneeSlug: 'agenda', nextRunAt: '2000-01-01 00:00:00', thread: { email: 'f@ex.com' } })
    assert.equal((await store.claimDueCards())[0].id, card.id)
    const stale = await store.getCard(t.id, card.id)
    await store.removeLead(t.id, lead.id, { by: 'op@ex.com', reason: 'E-mail fraudulento' })
    assert.equal((await store.getCard(t.id, card.id)).lane, 'failed')
    // A tool of the running turn writes back what it read before the removal.
    await store.updateCard(t.id, card.id, { lane: 'waiting', nextRunAt: '2000-01-01 00:00:00', thread: { ...stale.thread, wake: 'silence' } })
    assert.equal((await store.getCard(t.id, card.id)).thread.blocked, REMOVED)
    assert.equal((await store.getCard(t.id, card.id)).lane, 'failed')
    assert.deepEqual(await store.claimDueCards(), [])
    await store.restoreLead(t.id, lead.id)
    const back = await store.getCard(t.id, card.id)
    assert.equal(back.thread.blocked, undefined)
    assert.equal(back.lane, 'failed')
  } finally { await close() }
})
