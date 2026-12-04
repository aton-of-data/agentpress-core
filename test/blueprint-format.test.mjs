// Blueprint format 1: written by export, strict on import, retired keys refused, old drafts still readable.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { KnowledgeService } from '../packages/core/src/knowledge.js'
import { BLUEPRINT_KEYS, blueprintProblems, exportBlueprint, importBlueprint, storedSpec, validateSpec } from '../packages/core/src/blueprints.js'
import { fakeCtx, testStore } from './helpers.mjs'

const yaml = createRequire(new URL('../packages/core/package.json', import.meta.url))('js-yaml')
const BP = () => ({
  slug: 'acme', spec: { name: 'Acme', language: 'pt-BR', agents: [{ slug: 'a', name: 'A', instructions: 'Oi', tools: ['knowledge_search'] }], theme: { title: 'Acme' } },
  knowledge: [{ title: 'Horário', text: 'Abrimos às 9h.' }],
})

async function platform() {
  const { store, knowledgeBackend, close } = await testStore()
  const registry = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  registry.knowledge = new KnowledgeService({ store, registry, backend: knowledgeBackend })
  return { store, registry, close }
}
const refused = (p, bp, re) => assert.rejects(() => importBlueprint(p.store, p.registry, bp), re)

test('export writes format 1; import accepts it, a missing format, and nothing else', async () => {
  const p = await platform()
  try {
    const { tenant } = await importBlueprint(p.store, p.registry, BP())
    const out = await exportBlueprint(p.store, p.registry, tenant.id)
    assert.equal(yaml.load(out).format, 1)
    assert.equal(out.split('\n')[0], 'format: 1')
    await importBlueprint(p.store, p.registry, out)
    await importBlueprint(p.store, p.registry, { ...BP(), format: 1 })
    for (const format of [2, '1', 0, null, 'x']) await refused(p, { ...BP(), format }, /format .* não é suportado/)
  } finally { await p.close() }
})

test('import is strict: unknown keys at the top, in spec and in an agent are listed', async () => {
  const p = await platform()
  try {
    await refused(p, { ...BP(), extra: 1, other: 2 }, /blueprint: chaves desconhecidas: extra, other/)
    const bp = BP(); bp.spec.mood = 'x'
    await refused(p, bp, /spec: chaves desconhecidas: mood/)
    const ag = BP(); ag.spec.agents[0].color = 'red'; ag.spec.agents[0].mood = 'x'
    await refused(p, ag, /spec\.agents\[a\]: chaves desconhecidas: color, mood/)
    assert.equal(p.store.getTenantBySlug('acme'), undefined, 'nothing was created')
    // theme, channels and plugins stay open: plugins add their own keys.
    const open = BP(); open.spec.theme.radius = 'lg'; open.spec.theme.email = { footer: 'x' }; open.spec.channels = { web: { enabled: true, custom: 1 } }
    await importBlueprint(p.store, p.registry, open)
  } finally { await p.close() }
})

test('every key the platform reads is allowed', () => {
  const full = {
    format: 1, slug: 'x-y', managed: true, version: 1, evals_file: 'e.yaml', policy: {}, collections: [], knowledge: [], evals: {},
    spec: {
      name: 'X', description: 'd', language: 'pt-BR', persona: 'p', rules: ['r'], skills: [], tools: [], theme: {}, channels: {}, plugins: {},
      agents: [{ slug: 'a', name: 'A', description: 'd', keywords: ['k'], instructions: 'i', tier: 'small', model: 'm', failover: true, effort: 'low', tools: [], max_steps: 3, max_tokens: 400, reminder: 'r', theme: {}, internal: false, sources: [] }],
    },
  }
  assert.deepEqual(blueprintProblems(full), [])
  const same = (a, b) => assert.deepEqual([...a].sort(), [...b].sort())
  same(Object.keys(full), BLUEPRINT_KEYS.top)
  same(Object.keys(full.spec), BLUEPRINT_KEYS.spec)
  same(Object.keys(full.spec.agents[0]), BLUEPRINT_KEYS.agent)
})

test('retired keys are refused with what to do instead', async () => {
  const p = await platform()
  try {
    const a = BP(); a.spec.policy = { triage: true }
    await refused(p, a, /spec\.policy foi removido: remova a chave/)
    const b = BP(); b.spec.director = true
    await refused(p, b, /spec\.director foi removido.*Respostas fechadas/)
    const c = BP(); c.spec.agents[0].knowledge = ['x']; c.spec.agents[0].temperature = 0.2
    await refused(p, c, /spec\.agents\[a\]\.knowledge foi removido.*temperature foi removido/)
    const d = BP(); d.spec.theme.show_trace = true
    await refused(p, d, /spec\.theme\.show_trace foi removido: remova a chave/)
    const only = blueprintProblems({ ...BP(), spec: { ...BP().spec, director: true } })
    assert.equal(only.length, 1, 'a retired key is not also reported as unknown')
  } finally { await p.close() }
})

test('storedSpec drops the retired keys, so an old draft still reads and saves', async () => {
  const old = { name: 'Old', director: true, policy: { triage: true }, plugins: { x: {} }, agents: [{ slug: 'a', name: 'A', knowledge: ['k'], temperature: 0.3, instructions: 'i' }], theme: { title: 'Old', show_trace: true, radius: 'lg' } }
  const kept = storedSpec(old)
  assert.deepEqual(kept, { name: 'Old', agents: [{ slug: 'a', name: 'A', instructions: 'i' }], theme: { title: 'Old', radius: 'lg' } })
  assert.deepEqual(validateSpec(kept), [])
  assert.equal(old.director, true, 'the input is not changed')
  assert.deepEqual(storedSpec(undefined), {})
  assert.deepEqual(storedSpec({ name: 'N', agents: 'oops', theme: null }), { name: 'N', agents: 'oops', theme: null })
})

test('the blueprints of the repository follow the format', () => {
  for (const d of ['blueprints', 'blueprints/examples']) {
    for (const f of readdirSync(d).filter(x => x.endsWith('.yaml'))) {
      const bp = yaml.load(readFileSync(`${d}/${f}`, 'utf8'))
      assert.deepEqual(blueprintProblems(bp), [], `${d}/${f}`)
    }
  }
})
