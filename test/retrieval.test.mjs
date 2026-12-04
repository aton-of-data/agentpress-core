// Retrieval evals: content-addressed chunk ids, chunk drift after a re-chunk or an edit,
// re-anchoring, scoring and gates, and the Studio routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KnowledgeService } from '../packages/core/src/knowledge.js'
import { CHUNKER_VERSION, checkRetrieval, chunkIdentity, chunkerFingerprint, docUri, readJudgments, writeJudgments } from '../packages/core/src/retrieval.js'
import { startApp, testStore } from './helpers.mjs'

const para = (topic, n) => `## ${topic}\n\n${Array.from({ length: n }, (_, i) => `${topic} rule ${i + 1}: the ${topic.toLowerCase()} policy covers case ${i + 1} only.`).join(' ')}`
const TEXT = [para('Shipping', 8), para('Returns', 8), para('Warranty', 8), para('Invoices', 8)].join('\n\n')

async function setup() {
  const { store, knowledgeBackend, close } = await testStore()
  const tenant = await store.createTenant({ slug: 'acme', name: 'Acme', spec: { name: 'Acme', agents: [{ slug: 'a', name: 'A' }] } })
  const knowledge = new KnowledgeService({ store, registry: { enabledPlugins: () => [] }, backend: knowledgeBackend })
  await knowledge.saveCollection(tenant.id, { slug: 'help', name: 'Help', chunkSize: 300, chunkOverlap: 0 })
  await knowledge.saveDoc(tenant.id, { collection: 'help', title: 'Policies', text: TEXT })
  return { store, tenant, knowledge, close }
}

/** Label the top hit of each query relevant, as a person would after reading it. */
async function labelled(knowledge, tenant) {
  const queries = [{ id: 'ship', query: 'shipping policy', stratum: 'logistics' }, { id: 'warranty', query: 'warranty policy', stratum: 'after-sales' }]
  const candidates = await knowledge.labelCandidates(tenant, queries, { k: 3 })
  assert.ok(candidates.length >= 2)
  for (const c of candidates) assert.match(c.chunk_id, /^c1:[0-9a-f]{32}$/)
  const firsts = new Set()
  return candidates.map(c => (firsts.has(c.query_id) ? c : (firsts.add(c.query_id), { ...c, relevance: 2 })))
}

test('chunk ids are derived from content, the chunker and the document, not from a position in a table', () => {
  const base = { docUri: 'kb:help/Policies', revision: 'r1', ordinal: 0, text: 'Shipping takes 5 days.', chunker: chunkerFingerprint({ chunkSize: 300, chunkOverlap: 0 }) }
  assert.equal(chunkIdentity(base).chunkId, chunkIdentity({ ...base }).chunkId)
  assert.notEqual(chunkIdentity(base).chunkId, chunkIdentity({ ...base, chunker: `${CHUNKER_VERSION}/400/0` }).chunkId)
  assert.equal(chunkIdentity(base).textSha, chunkIdentity({ ...base, ordinal: 4 }).textSha, 'the text hash ignores where the text sits')
  assert.equal(docUri({ url: 'https://x.test/a', collectionSlug: 'help', title: 'A' }), 'https://x.test/a')
  assert.equal(docUri({ collectionSlug: 'help', title: 'A' }), 'kb:help/A')
})

test('labels survive the round trip and a fresh corpus scores them as valid', async t => {
  const { tenant, knowledge, close } = await setup()
  t.after(close)
  const judgments = readJudgments(writeJudgments(await labelled(knowledge, tenant)))
  const corpus = await knowledge.corpus(tenant.id)
  assert.equal(corpus.corpus_fingerprint, `help=${CHUNKER_VERSION}/300/0`)
  assert.ok(corpus.chunks.every(c => c.chunk_id && c.doc_uri === 'kb:help/Policies'))
  const hits = (await knowledge.search(tenant, 'shipping policy', { k: 3 })).hits
  assert.ok(hits[0].chunkId && hits[0].docUri, 'search hits carry the id a label points at')

  const r = await knowledge.checkRetrieval(tenant, { judgments, k: 3, gates: ['recall@3:0.9', 'worst-stratum:recall@3:0.9'] })
  assert.equal(r.drift.before.valid, judgments.length)
  assert.equal(r.report.metrics['recall@3'].value, 1)
  assert.ok(r.report.per_stratum.logistics && r.report.per_stratum['after-sales'])
  assert.equal(r.status, 'PASS', r.reasons.join('; '))
})

test('re-chunking a collection moves every id: the check fails until the labels are re-anchored', async t => {
  const { tenant, knowledge, close } = await setup()
  t.after(close)
  const judgments = await labelled(knowledge, tenant)
  await knowledge.saveCollection(tenant.id, { slug: 'help', chunkSize: 900, chunkOverlap: 0 })

  const stale = await knowledge.checkRetrieval(tenant, { judgments, k: 3, gates: ['recall@3:0.9'] })
  assert.equal(stale.drift.before.valid, 0, 'no label still points at a live chunk')
  assert.equal(stale.status, 'FAIL', 'a score over drifted labels is never a pass')
  assert.ok(stale.reasons.some(x => /rótulos não batem/.test(x)))

  const fixed = await knowledge.checkRetrieval(tenant, { judgments, k: 3, gates: ['recall@3:0.9'], fix: true })
  assert.ok(fixed.reanchored > 0)
  assert.equal(fixed.drift.before.merged + fixed.drift.before.re_anchorable, fixed.reanchored, 'bigger chunks absorb the labelled text: MERGED')
  assert.equal(fixed.drift.after.valid, fixed.judgments.length - fixed.needsReview.length)
  assert.ok(fixed.judgments.length < judgments.length, 'labels of one query merged into one chunk become one label')
  for (const q of ['ship', 'warranty']) assert.equal(Math.max(...fixed.judgments.filter(j => j.query_id === q).map(j => j.relevance)), 2, 'the merged label keeps the highest relevance')
  const live = new Set((await knowledge.corpus(tenant.id)).chunks.map(c => c.chunk_id))
  for (const j of fixed.judgments.filter(j => j.relevance > 0)) assert.ok(live.has(j.chunk_id), 'fixed labels point at live chunks')
  if (!fixed.needsReview.length) assert.equal(fixed.status, 'PASS', fixed.reasons.join('; '))

  // Back to the old size: the labels still hold the text a person read, so they re-anchor exactly.
  await knowledge.saveCollection(tenant.id, { slug: 'help', chunkSize: 300, chunkOverlap: 0 })
  const back = await knowledge.checkRetrieval(tenant, { judgments: fixed.judgments, score: false })
  assert.equal(back.drift.before.re_anchorable, fixed.judgments.length, JSON.stringify(back.drift.before))
})

test('a label over a big chunk that is split into small ones needs a person: --fix leaves it alone', async t => {
  const { tenant, knowledge, close } = await setup()
  t.after(close)
  await knowledge.saveCollection(tenant.id, { slug: 'help', chunkSize: 900, chunkOverlap: 0 })
  const judgments = await labelled(knowledge, tenant)
  await knowledge.saveCollection(tenant.id, { slug: 'help', chunkSize: 300, chunkOverlap: 0 })
  const r = await knowledge.checkRetrieval(tenant, { judgments, k: 3, fix: true })
  assert.ok(r.drift.before.split > 0, JSON.stringify(r.drift.before))
  assert.ok(r.needsReview.some(f => f.status === 'SPLIT' && f.split_into.length >= 2))
  assert.equal(r.status, 'FAIL')
})

test('editing a document keeps unchanged paragraphs recoverable and drops the removed ones', async t => {
  const { tenant, knowledge, close } = await setup()
  t.after(close)
  const judgments = await labelled(knowledge, tenant)
  const [doc] = await knowledge.listDocs(tenant.id)
  await knowledge.saveDoc(tenant.id, { id: doc.id, collection: 'help', title: 'Policies', text: TEXT.replace(para('Warranty', 8), '## Warranty\n\nNo warranty is offered.') })
  const r = await checkRetrieval({ judgments, corpus: await knowledge.corpus(tenant.id) })
  const byQuery = q => r.drift.findings.filter(f => f.query_id === q).map(f => f.status)
  assert.ok(byQuery('ship').includes('RE_ANCHORABLE'), 'the shipping text did not change, only the revision did')
  assert.ok(byQuery('warranty').includes('ORPHANED'), 'the warranty text is gone')
  assert.equal(r.status, 'FAIL')
})

test('Studio routes: corpus, candidates and check, with the tenant permission', async t => {
  const app = await startApp()
  t.after(app.close)
  const tenant = await app.store.createTenant({ slug: 'bolt', name: 'Bolt', spec: { name: 'Bolt', agents: [{ slug: 'a', name: 'A' }] } })
  await app.registry.knowledge.saveDoc(tenant.id, { title: 'Hours', text: 'We open from 9 to 18 on weekdays. On Saturday we open from 9 to 13.' })
  const corpus = await app.api('GET', '/tenants/bolt/knowledge/corpus')
  assert.equal(corpus.status, 200)
  assert.ok(corpus.data.chunks.length >= 1)
  const cand = await app.api('POST', '/tenants/bolt/knowledge/retrieval/candidates', { body: { queries: ['saturday hours'], k: 2 } })
  assert.equal(cand.status, 200)
  const labels = cand.data.judgments.map((j, i) => ({ ...j, relevance: i === 0 ? 1 : 0 }))
  const check = await app.api('POST', '/tenants/bolt/knowledge/retrieval/check', { body: { judgments: writeJudgments(labels), k: 2, gates: ['recall@2:1'] } })
  assert.equal(check.status, 200)
  assert.equal(check.data.status, 'PASS', JSON.stringify(check.data.reasons))
  const bad = await app.api('POST', '/tenants/bolt/knowledge/retrieval/check', { body: { judgments: '{"query_id": 1}\n' } })
  assert.equal(bad.status, 400)
  const anon = await app.api('GET', '/tenants/bolt/knowledge/corpus', { token: null })
  assert.equal(anon.status, 401)
})

test('chunks stored before content ids existed get them at the next boot', async t => {
  const { tenant, knowledge, close } = await setup()
  t.after(close)
  const before = (await knowledge.corpus(tenant.id)).chunks.map(c => c.chunk_id)
  const { PgKnowledgeBackend } = await import('../packages/core/src/pgvector.js')
  const pool = knowledge.backend.pool
  await pool.query('UPDATE press_kb_chunks SET chunk_id = NULL, text_sha = NULL, doc_uri = NULL')
  const rebooted = new PgKnowledgeBackend({ pool })
  assert.deepEqual((await rebooted.corpus(tenant.id)).chunks.map(c => c.chunk_id), before)
})
