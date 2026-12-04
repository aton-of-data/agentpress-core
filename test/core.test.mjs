// node --test test/  — unit tests for the multi-client guarantees. No harness, no network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { can, effectivePolicy, validateLocalPolicy, DEFAULT_GLOBAL_POLICY } from '../packages/core/src/policy.js'
import { checkEgress, PluginRegistry } from '../packages/core/src/plugins.js'
import { lexicalRoute } from '../packages/core/src/runtime.js'
import { installGuard } from '../packages/core/src/guard.js'
import { importBlueprint, exportBlueprint } from '../packages/core/src/blueprints.js'
import { KnowledgeService } from '../packages/core/src/knowledge.js'
import { fakeCtx, testStore } from './helpers.mjs'
import { evaluate } from '../plugins/calculator/index.js'
import { redact } from '../plugins/pii_redact/index.js'

/** The platform pieces a test needs on a throwaway Postgres schema: store, registry, knowledge service. */
async function platform() {
  const { store, knowledgeBackend, close } = await testStore()
  const ctx = fakeCtx()
  const registry = new PluginRegistry(ctx, store, { binding: () => undefined })
  const knowledge = new KnowledgeService({ store, registry, backend: knowledgeBackend })
  registry.knowledge = knowledge
  return { store, registry, knowledge, ctx, close }
}

test('knowledge search never crosses clients', async () => {
  const { store, knowledge, close } = await platform()
  try {
    const a = await store.createTenant({ slug: 'a-client', name: 'A', spec: { name: 'A' } })
    const b = await store.createTenant({ slug: 'b-client', name: 'B', spec: { name: 'B' } })
    await knowledge.saveDoc(a.id, { title: 'Horário', text: 'Abrimos às 9h, segredo do cliente A' })
    await knowledge.saveDoc(b.id, { title: 'Horário', text: 'Abrimos às 7h no cliente B' })
    const hitsA = (await knowledge.search(a, 'horário abrimos')).hits
    assert.equal(hitsA.length, 1)
    assert.match(hitsA[0].text, /cliente A/)
    assert.equal((await knowledge.search(b, 'segredo')).hits.length, 0)
  } finally { await close() }
})

test('local policy can only narrow the global one', () => {
  const g = { ...DEFAULT_GLOBAL_POLICY, maxMonthlyBudgetUsd: 50, allowPrivateUrls: false, deniedTools: ['danger_*'] }
  const e = effectivePolicy(g, { monthlyBudgetUsd: 500, allowedModels: ['deepseek-flash', 'gpt-x'], allowPrivateUrls: true, maxStepsPerTurn: 99, deniedTools: ['calculate'] })
  assert.equal(e.monthlyBudgetUsd, 50)
  assert.deepEqual(e.allowedModels, ['deepseek-flash'])
  assert.equal(e.allowPrivateUrls, false)
  assert.equal(e.maxStepsPerTurn, g.maxStepsPerTurn)
  assert.deepEqual(e.deniedTools.sort(), ['calculate', 'danger_*'])
  assert.equal(e.tiers.large, 'deepseek-flash', 'a tier whose model was removed falls back to an allowed one')
  assert.equal(validateLocalPolicy(g, { monthlyBudgetUsd: 500 }).length, 1)
})

test('RBAC: local roles stay inside their client; global roles span all', () => {
  const editorA = { globalRole: null, memberships: { A: 'editor' } }
  assert.ok(can(editorA, 'agents.edit', 'A'))
  assert.ok(!can(editorA, 'agents.edit', 'B'))
  assert.ok(!can(editorA, 'users.tenant.manage', 'A'))
  const attendant = { memberships: { A: 'attendant' } }
  assert.ok(can(attendant, 'inbox.reply', 'A'))
  assert.ok(!can(attendant, 'tenant.publish', 'A'))
  const manager = { globalRole: 'agency_manager', memberships: {} }
  assert.ok(can(manager, 'tenant.publish', 'B'))
  assert.ok(!can(manager, 'policy.global.edit'))
  assert.ok(can({ globalRole: 'platform_admin', memberships: {} }, 'policy.global.edit'))
  assert.ok(!can({ globalRole: 'auditor', memberships: {} }, 'tenant.edit', 'A'))
})

test('egress: declared hosts only, private addresses blocked', () => {
  const policy = effectivePolicy({}, {})
  assert.match(checkEgress('https://evil.example/x', { permissions: ['network:api.ok.com'], policy }), /não declarou/)
  assert.equal(checkEgress('https://api.ok.com/x', { permissions: ['network:api.ok.com'], policy }), undefined)
  assert.match(checkEgress('http://127.0.0.1:8000/x', { permissions: ['network:*'], policy }), /privado/)
  assert.match(checkEgress('http://169.254.169.254/latest', { permissions: ['network:*'], policy }), /privado/)
  assert.match(checkEgress('file:///etc/passwd', { permissions: ['network:*'], policy }), /protocolo/)
})

test('guard: default-deny outside the roster, exact tool set inside it', async () => {
  const { store: s, ctx, close } = await platform()
  const t = await s.createTenant({ slug: 'g-client', name: 'G', spec: { name: 'G' } })
  const entry = { tenantId: t.id, agentSlug: 'a', tools: new Set(['knowledge_search']), steps: 1, maxSteps: 4 }
  const runtime = { binding: sid => (sid === 'press-g' ? entry : undefined) }
  const registry = new PluginRegistry(ctx, s, runtime)
  installGuard(ctx, { runtime, registry, store: s, killFile: '/nonexistent/KILL' })
  const g = ctx.guardFn
  const exec = (name, sid) => ({ name, agent: { id: sid, session: { id: sid } } })
  assert.match(g(exec('knowledge_search', 'someone-else')), /fora de uma conversa/)
  assert.equal(g(exec('knowledge_search', 'press-g')), undefined)
  assert.match(g(exec('lead_capture_save', 'press-g')), /não faz parte/)
  assert.equal(g(exec('transfer_to_agent', 'press-g')), undefined)
  entry.steps = 9
  assert.match(g(exec('knowledge_search', 'press-g')), /limite/)
  entry.steps = 1
  await s.setTenantStatus(t.id, 'paused')
  assert.match(g(exec('knowledge_search', 'press-g')), /pausado/)
  await close()
})

test('lexical routing picks the specialist without a model call', () => {
  const agents = [
    { slug: 'recepcao', name: 'Recepção', description: 'Dúvidas gerais, endereço, convênios' },
    { slug: 'agendamento', name: 'Agendamento', description: 'Marcar, remarcar ou consultar horários livres de consulta' },
    { slug: 'orcamento', name: 'Orçamento', description: 'Preços, parcelamento, quanto custa' },
  ]
  assert.equal(lexicalRoute(agents, 'quero agendar uma limpeza').slug, 'agendamento')
  assert.equal(lexicalRoute(agents, 'quanto custa um implante parcelado?').slug, 'orcamento')
  assert.equal(lexicalRoute(agents, 'vocês aceitam o convênio X?').slug, 'recepcao')
})

test('every blueprint of the repository imports and round-trips', async () => {
  const { store: s, registry: reg, knowledge, close } = await platform()
  try {
    const files = ['blueprints', 'blueprints/examples'].flatMap(d => readdirSync(d).filter(x => x.endsWith('.yaml')).map(f => `${d}/${f}`))
    assert.ok(files.length > 0)
    for (const f of files) {
      const r = await importBlueprint(s, reg, readFileSync(f, 'utf8'))
      assert.equal(r.tenant.publishedVersion, 1, f)
      const out = await exportBlueprint(s, reg, r.tenant.id)
      assert.match(out, /^format: 1$/m)
      const again = await importBlueprint(s, reg, out)
      assert.equal(again.created, false)
      assert.equal(again.docs, r.docs, `${f}: the export carries every document`)
      assert.equal((await knowledge.listDocs(r.tenant.id)).length, r.docs, 'reimport updates docs in place')
    }
  } finally { await close() }
})

test('calculator and PII plugins', () => {
  assert.equal(evaluate('1200*0.95'), 1140)
  assert.equal(Math.round(evaluate('4800*0.0199/(1-(1+0.0199)**-12)') * 100) / 100, 453.61)
  assert.throws(() => evaluate('process.exit()'))
  assert.equal(redact('meu cpf é 123.456.789-09'), 'meu cpf é [CPF removido]')
  assert.match(redact('cartão 4111 1111 1111 1111'), /cartão removido/)
  assert.equal(redact('minha chave é sk-proj-AbC123xyz987TESTKEY0000.'), 'minha chave é [chave removida].')
  assert.equal(redact('AKIAIOSFODNN7EXAMPLE e ghp_0123456789abcdefghijABCDEFGHIJ0123'), '[chave removida] e [chave removida]')
  assert.equal(redact('o plano sk-8 e o task-runner seguem'), 'o plano sk-8 e o task-runner seguem')
})
