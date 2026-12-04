// Committed retrieval labels (evals/<slug>.judgments.jsonl) must still point at the knowledge of
// the committed blueprint: a change of chunk size, overlap or text without re-anchoring fails here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { KnowledgeService } from '../packages/core/src/knowledge.js'
import { exportBlueprint, importBlueprint } from '../packages/core/src/blueprints.js'
import { blueprintCorpus, checkRetrieval, readJudgments } from '../packages/core/src/retrieval.js'
import { fakeCtx, testStore } from './helpers.mjs'

const yaml = createRequire(new URL('../packages/core/package.json', import.meta.url))('js-yaml')
const blueprintOf = slug => [`blueprints/${slug}.yaml`, `blueprints/examples/${slug}.yaml`].find(f => existsSync(f))
const files = existsSync('evals') ? readdirSync('evals').filter(f => f.endsWith('.judgments.jsonl')) : []

for (const f of files) {
  const slug = f.replace(/\.judgments\.jsonl$/, '')
  test(`evals/${f} has no drift against its blueprint`, async () => {
    const file = blueprintOf(slug)
    assert.ok(file, `no blueprint for ${slug} in blueprints/ or blueprints/examples/`)
    const judgments = readJudgments(readFileSync(`evals/${f}`, 'utf8'))
    const r = await checkRetrieval({ judgments, corpus: blueprintCorpus(yaml.load(readFileSync(file, 'utf8'))) })
    const off = r.drift.findings.filter(x => x.status !== 'VALID').map(x => `${x.query_id}: ${x.status}`)
    assert.deepEqual(off, [], `run: pnpm eval:retrieval check evals/${f} --blueprint ${file} --fix`)
    assert.equal(r.status, 'PASS', r.reasons.join('; '))
  })
}

test('a blueprint imported into the database has the chunk ids computed from the file', async t => {
  const { store, knowledgeBackend, close } = await testStore()
  t.after(close)
  const registry = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  registry.knowledge = new KnowledgeService({ store, registry, backend: knowledgeBackend })
  const bp = yaml.load(readFileSync('blueprints/starter.yaml', 'utf8'))
  const { tenant } = await importBlueprint(store, registry, bp, { knowledge: registry.knowledge })
  const live = await registry.knowledge.corpus(tenant.id)
  const offline = blueprintCorpus(bp)
  const ids = c => c.chunks.map(x => x.chunk_id).sort()
  assert.deepEqual(ids(live), ids(offline))
  assert.equal(live.corpus_fingerprint, offline.corpus_fingerprint)
  // Export and import again: same documents in the same collection, so not one label drifts.
  await importBlueprint(store, registry, await exportBlueprint(store, registry, tenant.id), { knowledge: registry.knowledge })
  assert.deepEqual(ids(await registry.knowledge.corpus(tenant.id)), ids(offline))
})

test('changing the chunk size of a blueprint shows up as drift of its labels', async () => {
  const bp = yaml.load(readFileSync('blueprints/starter.yaml', 'utf8'))
  const judgments = readJudgments(readFileSync('evals/starter.judgments.jsonl', 'utf8'))
  bp.collections[0].chunk_size = 900
  const r = await checkRetrieval({ judgments, corpus: blueprintCorpus(bp), fix: true })
  assert.equal(r.drift.before.valid, 0)
  assert.equal(r.status, 'PASS', 'every label is recoverable: the bigger chunks contain the labelled text')
  assert.equal(r.drift.after.valid, r.judgments.length)
})
