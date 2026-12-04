// Postgres + pgvector backend against the test database (see scripts/test.mjs).
// It uses the backend's own tables with throwaway tenant ids, deleted afterwards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PgKnowledgeBackend } from '../packages/core/src/pgvector.js'
import { pgPoolFromEnv, closePools } from '../packages/core/src/db.js'
import { fold } from '../packages/core/src/ingest.js'
import { TEST_DATABASE_URL as url } from './helpers.mjs'

/** Deterministic "semantic" embedder: synonyms share a dimension, so 'valor' finds 'preço'. */
class FakeEmbedder {
  constructor(id = 'fake@8') { this.id = id; this.calls = 0 }
  static GROUPS = [['preco', 'precos', 'valor', 'custa', 'custo', 'quanto'], ['horario', 'abre', 'abrimos', 'funcionamento', 'hora'], ['entrega', 'frete', 'envio'], ['troca', 'devolucao'], ['pix', 'cartao', 'pagamento'], ['corte', 'cabelo'], ['sabado', 'domingo'], ['sp', 'paulo']]
  vec(t) {
    const words = fold(t).match(/[a-z0-9]+/g) ?? []
    const v = FakeEmbedder.GROUPS.map(g => words.filter(w => g.includes(w)).length)
    return v.some(Boolean) ? v : [0, 0, 0, 0, 0, 0, 0, 0.01]
  }
  async embedDocuments(texts) { this.calls++; return texts.map(t => this.vec(t)) }
  async embedQuery(t) { this.calls++; return this.vec(t) }
}

test('pgvector backend', async t => {
  const pool = await pgPoolFromEnv({ env: { DATABASE_URL: url } })
  const embedder = new FakeEmbedder()
  const kb = new PgKnowledgeBackend({ pool, embedder })
  await kb.init()
  const A = `test-${randomUUID()}`, B = `test-${randomUUID()}`
  t.after(async () => { await kb.deleteTenant(A); await kb.deleteTenant(B); await closePools() })

  const precos = await kb.upsertCollection(A, { slug: 'precos', name: 'Preços' })
  const geral = await kb.defaultCollection(A)
  assert.equal(geral.slug, 'geral')
  const d1 = await kb.upsertDoc(A, { collectionId: precos.id, title: 'Tabela', text: 'O corte de cabelo custa R$ 50.' })
  await kb.upsertDoc(A, { title: 'Horários', text: 'Abrimos de segunda a sábado, das 9h às 19h.' })
  await kb.upsertDoc(B, { title: 'Tabela B', text: 'O corte custa R$ 999 no cliente B.' })

  await t.test('semantic match with no shared word ("valor" ~ "custa")', async () => {
    const hits = await kb.search(A, 'qual o valor?', 3)
    assert.equal(hits[0].title, 'Tabela')
    assert.equal(hits[0].match, 'semantic')
  })
  await t.test('hybrid when both lists agree; tenant isolation inside the SQL', async () => {
    const hits = await kb.search(A, 'quanto custa o corte', 5)
    assert.equal(hits[0].match, 'hybrid')
    assert.ok(!hits.some(h => /999/.test(h.text)), 'never another tenant')
  })
  await t.test('collection filter; empty list finds nothing', async () => {
    assert.deepEqual((await kb.search(A, 'abrimos sábado', 5, { collectionIds: [precos.id] })).map(h => h.title).filter(x => x === 'Horários'), [])
    assert.deepEqual(await kb.search(A, 'corte', 5, { collectionIds: [] }), [])
  })
  await t.test('unchanged doc is not re-embedded; changed one is', async () => {
    const before = embedder.calls
    await kb.upsertDoc(A, { id: d1, collectionId: precos.id, title: 'Tabela', text: 'O corte de cabelo custa R$ 50.' })
    assert.equal(embedder.calls, before)
    await kb.upsertDoc(A, { id: d1, collectionId: precos.id, title: 'Tabela', text: 'O corte de cabelo custa R$ 60.' })
    assert.equal(embedder.calls, before + 1)
    assert.match((await kb.search(A, 'valor do corte', 1))[0].text, /60/)
  })
  await t.test('a new embedding model: old vectors are skipped (lexical still works) until reindex', async () => {
    const other = new PgKnowledgeBackend({ pool, embedder: new FakeEmbedder('fake-v2@8') })
    // Different dimension stored by a third model must not break the query.
    const odd = new PgKnowledgeBackend({ pool, embedder: { id: 'odd@3', embedDocuments: async x => x.map(() => [1, 0, 0]), embedQuery: async () => [1, 0, 0] } })
    await odd.upsertDoc(A, { title: 'Dim 3', text: 'documento com outra dimensão de vetor' })
    assert.ok((await other.search(A, 'corte', 3)).length > 0)
    const r = await other.reindex(A)
    assert.ok(r.reindexed >= 2)
    assert.equal((await other.stats(A)).embedded, (await other.stats(A)).chunks)
  })
  await t.test('listing, delete and tenant wipe', async () => {
    const cols = await kb.listCollections(A)
    assert.deepEqual(cols.map(c => c.slug).sort(), ['geral', 'precos'])
    assert.equal(cols.find(c => c.slug === 'precos').docs, 1)
    await kb.deleteCollection(A, precos.id)
    assert.equal((await kb.listDocs(A)).filter(d => d.title === 'Tabela').length, 0)
    assert.equal(await kb.getDoc(A, 'not-a-uuid'), undefined)
    await kb.deleteTenant(B)
    assert.equal((await kb.listDocs(B)).length, 0)
  })
})
