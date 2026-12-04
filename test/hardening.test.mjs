// Regressions for the policy, blueprint, HTTP tool, WhatsApp and step-cap hardening.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PluginRegistry, checkEgress } from '../packages/core/src/plugins.js'
import { effectivePolicy, validateGlobalPolicy, validateLocalPolicy } from '../packages/core/src/policy.js'
import { importBlueprint, validateSpec } from '../packages/core/src/blueprints.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import httpTools from '../plugins/http_tools/index.js'
import { fakeCtx, startApp, testStore } from './helpers.mjs'

const BP = { slug: 'acme', spec: { name: 'Acme', agents: [{ slug: 'a', name: 'A', tools: ['knowledge_search'] }] }, knowledge: [] }

// ── policy ───────────────────────────────────────────────────────────────────

test('egress: a client allowlist can narrow the global one, never widen it', () => {
  const g = { egressAllowlist: ['api.good.com', 'api.other.com'] }
  const disjoint = effectivePolicy(g, { egressAllowlist: ['evil.example'] })
  assert.deepEqual(disjoint.egressAllowlist, g.egressAllowlist, 'no overlap falls back to the global list, not to "any host"')
  assert.match(checkEgress('https://evil.example/x', { permissions: ['network:*'], policy: disjoint }), /allowlist/)
  assert.deepEqual(effectivePolicy(g, { egressAllowlist: ['api.good.com'] }).egressAllowlist, ['api.good.com'])
  assert.deepEqual(validateLocalPolicy(g, { egressAllowlist: ['evil.example'] }), ['host evil.example fora da allowlist de egress global'])
})

test('reasoning effort: local may lower the global level, never raise it', () => {
  assert.equal(effectivePolicy({ reasoningEffort: 'low' }, { reasoningEffort: 'high' }).reasoningEffort, 'low')
  assert.equal(effectivePolicy({ reasoningEffort: 'high' }, { reasoningEffort: 'off' }).reasoningEffort, 'off')
  assert.equal(effectivePolicy({ reasoningEffort: 'low' }, { reasoningEffort: 'bogus' }).reasoningEffort, 'low')
  assert.match(validateLocalPolicy({ reasoningEffort: 'low' }, { reasoningEffort: 'high' })[0], /acima do nível global/)
})

test('local policy: shape is checked, and a model list with nothing allowed is refused', () => {
  assert.deepEqual(validateLocalPolicy({}, {}), [])
  assert.match(validateLocalPolicy({}, { monthlyBudgetUsd: '50' }).join(), /monthlyBudgetUsd/)
  assert.match(validateLocalPolicy({}, { deniedTools: 'x' }).join(), /deniedTools/)
  assert.match(validateLocalPolicy({}, { surprise: 1 }).join(), /desconhecido/)
  assert.match(validateLocalPolicy({}, { allowedModels: ['nope'] }).join(), /nenhum dos modelos/)
})

test('global policy: wrong types and unknown keys are refused', () => {
  assert.deepEqual(validateGlobalPolicy({ maxMonthlyBudgetUsd: 50, egressAllowlist: ['a.com'], reasoningEffort: 'high' }), [])
  assert.match(validateGlobalPolicy({ maxMonthlyBudgetUsd: '50' }).join(), /maxMonthlyBudgetUsd/)
  assert.match(validateGlobalPolicy({ egressAllowlist: 'a.com' }).join(), /egressAllowlist/)
  assert.match(validateGlobalPolicy({ allowedModels: [] }).join(), /pelo menos um/)
  assert.match(validateGlobalPolicy({ maxStepsPerTurn: 0 }).join(), /maxStepsPerTurn/)
  assert.match(validateGlobalPolicy({ typo: true }).join(), /desconhecido/)
})

test('HTTP: global and local policy saves are validated', async t => {
  const app = await startApp()
  t.after(app.close)
  const tenant = (await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify(BP) } })).data
  assert.equal((await app.api('PUT', '/global/policy', { body: { policy: { maxMonthlyBudgetUsd: 'lots' } } })).status, 422)
  assert.equal((await app.api('PUT', '/global/policy', { body: { policy: { egressAllowlist: ['api.good.com'] } } })).status, 200)
  const r = await app.api('PUT', `/tenants/${tenant.id}/policy`, { body: { policy: { egressAllowlist: ['evil.example'] } } })
  assert.equal(r.status, 422)
  assert.match(r.data.error, /evil\.example/)
})

// ── blueprints ───────────────────────────────────────────────────────────────

function registryWith(store, ...plugins) {
  const reg = new PluginRegistry(fakeCtx(), store, { binding: () => undefined })
  for (const p of plugins) reg.registerPlugin(p.pressPlugin, { source: 'test' })
  return reg
}

test('import: the blueprint policy goes through the same check as a Studio save', async t => {
  const { store: s, close } = await testStore()
  t.after(close)
  const reg = registryWith(s)
  await assert.rejects(() => importBlueprint(s, reg, { ...BP, policy: { allowedModels: ['nope'] } }), /policy: nenhum dos modelos/)
  await s.setSetting('global_policy', { egressAllowlist: ['api.good.com'] })
  await assert.rejects(() => importBlueprint(s, reg, { ...BP, policy: { egressAllowlist: ['evil.example'] } }), /allowlist/)
  assert.equal(s.getTenantBySlug('acme'), undefined, 'nothing was created')
})

test('HTTP: the tenant view and draft saves never carry spec.plugins', async t => {
  const app = await startApp()
  t.after(app.close)
  const tenant = (await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify(BP) } })).data
  // A spec stored by an older version still has plugin settings in it.
  await app.store.updateDraft(tenant.id, { ...tenant.draft, plugins: { x: { api_key: 'LEGACY-SECRET' } } })
  const viewer = await app.api('POST', `/tenants/${tenant.id}/members`, { body: { email: 'v@acme.com', role: 'viewer', issueToken: true } })
  const view = await app.api('GET', `/tenants/${tenant.id}`, { token: viewer.data.token })
  assert.equal(view.status, 200)
  assert.doesNotMatch(JSON.stringify(view.data), /LEGACY-SECRET/)
  const saved = await app.api('PUT', `/tenants/${tenant.id}/draft`, { body: { spec: { ...view.data.draft, plugins: { y: { k: 'NEW-SECRET' } } } } })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  assert.equal(app.store.getTenant(tenant.id).draft.plugins, undefined)
})

// ── HTTP tools ───────────────────────────────────────────────────────────────

test('HTTP tools: placeholders may fill the path or query, never the host', () => {
  const spec = url => ({ name: 'X', tools: [{ name: 't', url }] })
  assert.deepEqual(validateSpec(spec('https://api.example.com/orders/{id}?q={q}')), [])
  for (const bad of ['https://{host}/x', 'https://api.{tld}/x', 'https://api.example.com:{port}/x', '{scheme}://api.example.com/x', 'https://{u}@api.example.com/x']) {
    assert.match(validateSpec(spec(bad)).join(), /nunca no host/, bad)
  }
  // A spec saved before the rule existed gets no tool for that entry.
  const tools = httpTools.pressPlugin.specTools({ tools: [{ name: 'old', url: 'https://{host}/x' }, { name: 'ok', url: 'https://api.example.com/{id}' }] })
  assert.deepEqual(tools.map(x => x.name), ['ok'])
})

test('HTTP tools: a placeholder value cannot move the request to another host', async () => {
  const [tool] = httpTools.pressPlugin.specTools({ tools: [{ name: 'ok', url: 'https://api.example.com/{id}' }] })
  const seen = []
  const ctx = { settings: {}, signal: undefined, fetch: async url => { seen.push(url); return new Response('{}') } }
  await tool.execute({ id: '../../evil.example/x' }, ctx)
  await tool.execute({ id: '@evil.example' }, ctx)
  for (const u of seen) assert.equal(new URL(u).host, 'api.example.com')
})

// ── step cap ─────────────────────────────────────────────────────────────────

test('step cap: a model that ignores tool refusals is cancelled', async t => {
  const handlers = {}
  const ctx = { ...fakeCtx(), on: (name, fn) => { handlers[name] = fn; return () => {} } }
  const { store, close } = await testStore()
  t.after(close)
  const rt = new TurnRuntime(ctx, store, {}, { llmMode: 'offline', idleMs: 60_000, historyTurns: 2 })
  rt.install()
  const cancels = []
  const agent = { session: { id: 'press-x' }, cancel: why => cancels.push(why) }
  const entry = { steps: 0, maxSteps: 2, agent, run: { t0: Date.now(), llmCalls: 0, tools: [] } }
  rt.live.set('press-x', entry)
  const start = () => handlers['agent/assistant-stream']({ agent, frame: { type: 'start' } })
  start(); start(); start() // maxSteps + 1: the answer step is still allowed
  await Promise.resolve()
  assert.equal(cancels.length, 0)
  start(); start()
  await Promise.resolve()
  assert.equal(cancels.length, 1, 'cancelled once, on the first step past the cap')
  assert.equal(cancels[0].reason, 'press:step-cap')
  assert.equal(entry.run.capped, true)
})

test('stream hold: text before a tool call is dropped; text without tools is flushed', async t => {
  const handlers = {}
  const ctx = { ...fakeCtx(), on: (name, fn) => { handlers[name] = fn; return () => {} } }
  const { store, close } = await testStore()
  t.after(close)
  const rt = new TurnRuntime(ctx, store, {}, { llmMode: 'offline', idleMs: 60_000, historyTurns: 2 })
  rt.install()
  const agent = { session: { id: 'press-hold' } }
  const deltas = []
  const run = { t0: Date.now(), llmCalls: 0, tools: [], onEvent: e => { if (e.type === 'delta') deltas.push(e.text) } }
  const entry = { steps: 0, maxSteps: 4, agent, run }
  rt.live.set('press-hold', entry)

  const stream = frame => handlers['agent/assistant-stream']({ agent, frame })
  const chunk = (text, id = 'a1') => stream({ type: 'chunk', attemptId: id, chunk: { type: 'text-delta', text } })

  stream({ type: 'start', attemptId: 'a1', turn: 1, step: 1 })
  chunk("I'll check the knowledge base first.")
  handlers['session/event']({ id: 'press-hold' }, { type: 'tool/call', data: { name: 'knowledge_search', callId: 'c1', arguments: '{}' } })
  assert.deepEqual(deltas, [], 'narration before the tool never reaches the client')
  stream({ type: 'end', attemptId: 'a1', index: 1, outcome: { kind: 'ok' } })

  stream({ type: 'start', attemptId: 'a2', turn: 1, step: 2 })
  chunk('Resposta final limpa.', 'a2')
  stream({ type: 'end', attemptId: 'a2', index: 2, outcome: { kind: 'ok' } })
  assert.equal(deltas.join(''), 'Resposta final limpa.')

  // Timer must not open the gate while the buffer is still tool-narration.
  deltas.length = 0
  stream({ type: 'start', attemptId: 'a3', turn: 1, step: 3 })
  chunk("I'll check the knowledge base on infrastructure.", 'a3')
  await new Promise(r => setTimeout(r, 180))
  assert.deepEqual(deltas, [], 'narration stays held past the open-gate timer')
  handlers['session/event']({ id: 'press-hold' }, { type: 'tool/call', data: { name: 'knowledge_search', callId: 'c2', arguments: '{}' } })
  stream({ type: 'end', attemptId: 'a3', index: 3, outcome: { kind: 'ok' } })
  assert.deepEqual(deltas, [])
})

// ── playground ───────────────────────────────────────────────────────────────

test('playground reset clears the same thread the playground wrote, even with a long thread name', async t => {
  const app = await startApp()
  t.after(app.close)
  const tenant = (await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify(BP) } })).data
  const thread = 'x'.repeat(50)
  const c = await app.store.getOrCreateConversation(tenant.id, 'web', `playground:${app.adminId}:${thread.slice(0, 40)}`)
  assert.equal((await app.api('POST', `/tenants/${tenant.id}/playground/reset`, { body: { thread } })).status, 200)
  assert.equal(await app.store.getConversation(tenant.id, c.id), undefined)
})
