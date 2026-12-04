// PgStore against a real Postgres (TEST_DATABASE_URL), in a throwaway schema.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testStore } from './helpers.mjs'

test('PgStore', async t => {
  const { store, close } = await testStore()
  t.after(close)

  await t.test('audit chain stays intact under concurrent writers and detects tampering', async () => {
    await Promise.all(Array.from({ length: 40 }, (_, i) => store.audit(`actor-${i % 3}`, 'test.event', { detail: { i } })))
    assert.equal(await store.verifyAudit(), null)
    assert.equal((await store.listAudit(null, 100)).length, 40)
    await store.pool.query("UPDATE press_audit_log SET detail = '{\"i\":999}' WHERE seq = (SELECT min(seq) + 5 FROM press_audit_log)")
    assert.notEqual(await store.verifyAudit(), null)
  })

  await t.test('cached reads are copies, written through, and survive a reload', async () => {
    const tnt = await store.createTenant({ slug: 'acme', name: 'Acme', spec: { name: 'Acme', agents: [] } })
    const copy = store.getTenant(tnt.id)
    copy.draft.name = 'mutated'
    assert.equal(store.getTenant(tnt.id).draft.name, 'Acme', 'a caller mutating a result never changes the cache')
    await store.setTenantPlugin(tnt.id, 'knowledge', { enabled: true, settings: { top_k: 3 } })
    await store.setSetting('global_policy', { maxStepsPerTurn: 3 })
    const v = await store.publish(tnt.id, { note: 'n', by: 'me' })
    assert.equal(v, 1)
    const { PgStore } = await import('../packages/core/src/pgstore.js')
    const fresh = new PgStore({ pool: store.pool })
    await fresh.init()
    assert.equal(fresh.getTenantBySlug('acme').publishedVersion, 1)
    assert.deepEqual(fresh.getTenantPlugin(tnt.id, 'knowledge'), { enabled: true, settings: { top_k: 3 } })
    assert.equal(fresh.getSetting('global_policy').maxStepsPerTurn, 3)
    assert.deepEqual((await fresh.listVersions(tnt.id)).map(x => x.version), [1])
  })

  await t.test('conversations, runs, usage and tenant wipe', async () => {
    const tnt = store.getTenantBySlug('acme')
    const c1 = await store.getOrCreateConversation(tnt.id, 'web', 'v1', 'Ana')
    const c2 = await store.getOrCreateConversation(tnt.id, 'web', 'v1')
    assert.equal(c1.id, c2.id, 'idempotent')
    await store.addMessage(tnt.id, c1.id, 'user', 'oi')
    await store.addMessage(tnt.id, c1.id, 'assistant', 'olá', 'a')
    assert.deepEqual((await store.listMessages(tnt.id, c1.id)).map(m => m.text), ['oi', 'olá'])
    const [conv] = await store.listConversations(tnt.id)
    assert.equal(conv.message_count, 2)
    assert.equal(conv.last_text, 'olá')
    await store.recordRun({ id: 'r1', tenantId: tnt.id, status: 'completed', costUsd: 0.25, llmCalls: 2, latencyMs: 120.7, tools: ['knowledge_search'] })
    const u = await store.usage(tnt.id)
    assert.equal(u.runs, 1)
    assert.equal(u.cost_usd, 0.25)
    assert.deepEqual((await store.listRuns(tnt.id))[0].tools, ['knowledge_search'])
    const uid = await store.upsertUser({ email: 'Ed@Acme.com', name: 'Ed' })
    await store.setMembership(uid, tnt.id, 'editor')
    const token = await store.issueToken(uid, 'x')
    assert.equal((await store.userForToken(token)).memberships[tnt.id], 'editor')
    await store.kvSet(tnt.id, 'p', 'k', { a: 1 })
    assert.deepEqual(await store.kvGet(tnt.id, 'p', 'k'), { a: 1 })
    await store.deleteTenant(tnt.id)
    assert.equal(store.getTenant(tnt.id), undefined)
    assert.equal(await store.getConversation(tnt.id, c1.id), undefined)
    assert.equal((await store.usage(tnt.id)).runs, 0)
    assert.equal(await store.kvGet(tnt.id, 'p', 'k'), undefined)
    assert.deepEqual((await store.getUser(uid)).memberships, {})
  })
})
