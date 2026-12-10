import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { paletteFrom, extractBrand, visibleText } from '../packages/core/src/brand.js'
import { validateSpec } from '../packages/core/src/blueprints.js'
import { TurnRuntime } from '../packages/core/src/runtime.js'
import { effectivePolicy } from '../packages/core/src/policy.js'
import { testStore } from './helpers.mjs'

const { loadCatalog, piAiProviders } = createRequire(import.meta.url)('../packages/core/src/providers.cjs')

test('catalog: a provider turns on only with its key, tiers fall through to what is on', () => {
  const none = loadCatalog({ env: {} })
  assert.equal(none.available.length, 0)
  const c = loadCatalog({ env: { ANTHROPIC_API_KEY: 'x' } })
  assert.deepEqual(c.available.map(m => m.provider), ['anthropic', 'anthropic'])
  assert.equal(c.tiers.small, 'claude-haiku-5-5')
  assert.equal(c.tiers.large, 'claude-sonnet-5-5')
})

test('catalog: the pi-ai config carries key references, never key values', () => {
  const cfg = piAiProviders({ env: { OPENAI_API_KEY: 'sk-secret-value', DEEPSEEK_API_KEY: 'sk-ds' } })
  // DeepSeek stays on its native row. A provider without a key yet still gets its route, so a key pasted
  // in Studio later switches it on without a restart; the catalog decides which models are picked.
  assert.deepEqual(Object.keys(cfg).sort(), ['anthropic', 'google', 'local', 'openai', 'openrouter'])
  assert.equal(cfg.openai.apiKeyEnv, 'OPENAI_API_KEY')
  assert.equal(cfg.anthropic.apiKeyEnv, 'ANTHROPIC_API_KEY')
  assert.doesNotMatch(JSON.stringify(cfg), /sk-/)
})

test('catalog: duplicate model ids are refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'press-prov-'))
  const file = join(dir, 'p.yaml')
  writeFileSync(file, 'providers:\n  a: { apiKeyEnv: A, models: [{ id: m }] }\n  b: { apiKeyEnv: B, models: [{ id: m }] }\n')
  assert.throws(() => loadCatalog({ file, env: {} }), /declared twice/)
})

test('runtime: an agent model routes to its provider; an unusable one falls back to the tier', () => {
  const catalog = loadCatalog({ env: { OPENROUTER_API_KEY: 'x', GEMINI_API_KEY: 'y' } })
  const rt = new TurnRuntime({}, {}, {}, { llmMode: 'online', catalog })
  const policy = effectivePolicy({ allowedModels: catalog.available.map(m => m.id), tiers: catalog.tiers })
  assert.deepEqual(rt.modelFor({ model: 'or-deepseek-v4-flash' }, policy),
    { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash', catalogId: 'or-deepseek-v4-flash', reasoningEffort: 'off' })
  const fallback = rt.modelFor({ model: 'gpt-5.5', tier: 'small' }, policy)   // no OpenAI key
  assert.equal(fallback.catalogId, catalog.tiers.small)
})

test('runtime: failover false stays on the pinned model while other agents still walk the chain', () => {
  const catalog = loadCatalog({ env: { DEEPSEEK_API_KEY: 'x', GEMINI_API_KEY: 'y', OPENROUTER_API_KEY: 'z' } })
  const rt = new TurnRuntime({}, {}, {}, { llmMode: 'online', catalog })
  const policy = effectivePolicy({ allowedModels: catalog.available.map(m => m.id), tiers: catalog.tiers })
  rt.coolDown('deepseek-flash', '429 rate limit')
  const locked = rt.modelFor({ model: 'deepseek-flash', failover: false, tier: 'small' }, policy)
  assert.equal(locked.catalogId, 'deepseek-flash')
  const quiet = rt.modelFor({ model: 'deepseek-flash', failover: false, effort: 'off', tier: 'small' }, policy)
  assert.equal(quiet.reasoningEffort, 'off', 'o agente pode desligar o raciocínio sem trocar de modelo')
  const raised = rt.modelFor({ model: 'deepseek-flash', failover: false, effort: 'high', tier: 'small' }, policy)
  assert.equal(raised.reasoningEffort, 'low', 'o agente não sobe o esforço acima da política')
  const open = rt.modelFor({ model: 'deepseek-flash', tier: 'small' }, policy)
  assert.notEqual(open.catalogId, 'deepseek-flash')
  assert.ok(catalog.byId.has('gemini-3.5-flash'), 'os outros modelos continuam no catálogo')
})

test('runtime: a failing model cools down and the turn runs on the next one, unless it already wrote something', async () => {
  const { store, close } = await testStore()
  try {
    const catalog = loadCatalog({ env: { DEEPSEEK_API_KEY: 'x', GEMINI_API_KEY: 'y' } })
    const policy = effectivePolicy({ allowedModels: catalog.available.map(m => m.id), tiers: catalog.tiers })
    const rt = new TurnRuntime({ logger: {} }, store, { toolName: n => n, currentNames: s => s, enabledPlugins: () => [], policyFor: () => policy }, { llmMode: 'online', catalog })
    const { id } = await store.createTenant({ slug: 'failover', name: 'F', spec: { name: 'F', agents: [{ slug: 'a', name: 'A' }] } })
    await store.publish(id, { note: 'v1', by: 'test' })
    const [first, second] = catalog.chains.small
    const tried = []
    let failure
    rt.sessionFor = async ({ agent }) => ({ entry: { model: rt.modelFor(agent, policy).catalogId, sessionId: 's' }, fresh: false })
    rt.drive = async ({ model }) => {
      tried.push(model)
      if (model !== first) return { status: 'completed', text: 'ok', model, tools: [] }
      if (failure.throws) throw Object.assign(new Error('socket closed'), { pressTools: failure.tools })
      return { status: 'error', text: '', error: '429 rate limit', model, ...failure }
    }
    const turn = async (visitor, f) => {
      failure = f
      tried.length = 0
      return rt.runTurn({ tenant: store.getTenant(id), channel: 'web', externalId: visitor, text: 'oi' })
    }

    assert.equal((await turn('v1', { tools: ['knowledge_search'] })).reply, 'ok')
    assert.deepEqual(tried, [first, second])
    await turn('v2', { tools: [] })
    assert.deepEqual(tried, [second], 'a cooling model is skipped')

    for (const [visitor, f, why] of [
      ['v3', { tools: ['lead_capture_save'] }, 'a turn that saved a lead is not repeated'],
      ['v4', { throws: true, tools: ['human_handoff_request'] }, 'nor one that threw after a handoff'],
      ['v5', { tools: [], capped: true }, 'a step-capped turn is not the model being down'],
    ]) {
      rt.cooldown.clear()
      assert.equal((await turn(visitor, f)).status, 'error', why)
      assert.deepEqual(tried, [first], why)
    }
    assert.equal(rt.cooling(first), false, 'the step cap leaves the model in service')
  } finally { await close() }
})

test('runtime: a daily free quota cools every free model and a 429 aborts the turn for failover', async () => {
  const handlers = new Map()
  const ctx = {
    on(ev, fn) { const a = handlers.get(ev) ?? []; a.push(fn); handlers.set(ev, a); return () => {} },
    emit(ev, ...args) { for (const fn of handlers.get(ev) ?? []) fn(...args) },
    effect(fn) { fn() },
  }
  const catalog = loadCatalog({ env: { OPENROUTER_API_KEY: 'x', DEEPSEEK_API_KEY: 'y' } })
  const rt = new TurnRuntime(ctx, { getSetting: () => ({}) }, { toolName: n => n, currentNames: s => s, enabledPlugins: () => [] }, { llmMode: 'online', catalog })
  const daily = 'RATE_LIMIT 429: free-models-per-day'
  rt.coolDown('or-nemotron-ultra-free', daily)
  for (const m of catalog.available.filter(m => m.free)) assert.equal(rt.cooling(m.id), true, m.id)
  assert.ok(rt.cooldown.get('or-nemotron-ultra-free') - Date.now() > 60 * 60 * 1000, 'cota diária espera horas, não dois minutos')
  rt.cooldown.clear()
  rt.coolDown('or-nemotron-ultra-free', '429 rate limit')
  assert.equal(rt.cooling('or-nemotron-super-free'), false, 'um 429 comum não aposenta os outros grátis')
  assert.ok(rt.cooldown.get('or-nemotron-ultra-free') - Date.now() < 180_000)

  rt.install()
  const agent = { id: 's1', cancel(reason) { agent.cancelled = reason } }
  rt.live.set('s1', { agent, model: 'or-nemotron-ultra-free', maxSteps: 3, run: { llmCalls: 0, tools: [] } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } })
  ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429 free-models-per-day' } } } } })
  await new Promise(r => setImmediate(r))
  assert.match(rt.live.get('s1').run.providerError, /429/)
  assert.equal(agent.cancelled.reason, 'press:provider')
  assert.equal(rt.live.get('s1').run.capped, undefined, 'a cota não vira teto de passos')
})

test('brand: palette prefers brand variables and theme-color, second colour is a different hue', () => {
  const p = paletteFrom(':root{--color-primary:#e11d48} .btn{background:#e11d48} .x{color:#0ea5a4} body{color:#111;background:#fff}', '')
  assert.equal(p.accent, '#e11d48')
  assert.equal(p.accent_2, '#0ea5a4')
})

test('brand: extraction from a page (fetch stubbed)', async () => {
  const html = `<!doctype html><html lang="pt-BR"><head><title>Início | Padaria Pão Bom</title>
    <meta name="description" content="Pães artesanais em Campinas desde 1990.">
    <meta name="theme-color" content="#c2410c">
    <link rel="apple-touch-icon" sizes="180x180" href="/icon.png">
    <link href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;700&display=swap" rel="stylesheet">
    <style>body{background:#fffaf5;color:#1c1917;font-family:Nunito,sans-serif} .btn{background:#c2410c}</style></head>
    <body><nav><a href="/">Início</a><a href="/cardapio">Cardápio</a><a href="/encomendas">Encomendas</a></nav>
    <main><h1>Padaria Pão Bom</h1><p>${'Pão de fermentação natural, bolos e cafés. '.repeat(10)}</p></main></body></html>`
  const deps = {
    resolve: async () => ['93.184.216.34'],
    fetch: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
  }
  const b = await extractBrand('paopbom.com.br', { policy: { allowPrivateUrls: false }, deps })
  assert.equal(b.name, 'Padaria Pão Bom')
  assert.equal(b.theme.accent, '#c2410c')
  assert.equal(b.theme.font, 'rounded')
  assert.equal(b.theme.font_family, 'Nunito')
  assert.equal(b.theme.logo_url, 'https://paopbom.com.br/icon.png')
  assert.deepEqual(b.theme.starters, ['Cardápio', 'Encomendas'])
  assert.match(b.knowledge.text, /fermentação natural/)
  assert.deepEqual(validateSpec({ name: b.name, theme: b.theme }), [])
})

test('brand: private addresses are refused unless the policy allows them', async () => {
  await assert.rejects(extractBrand('http://127.0.0.1:9/', { policy: { allowPrivateUrls: false } }), /privado/)
})

test('runtime: max_tokens on an agent caps each completion', async () => {
  const { store, close } = await testStore()
  try {
    const rt = new TurnRuntime({ logger: {} }, store, { toolName: n => n, currentNames: s => s, enabledPlugins: () => [] }, { llmMode: 'offline' })
    let cap
    rt.createSession = async (entry, opts) => { cap = opts.maxTokens; return entry }
    await rt.sessionFor({
      tenant: { id: 't', slug: 't', name: 'T' },
      spec: { name: 'T', persona: 'p', rules: [], agents: [] },
      specKey: 'k',
      conversation: { id: 'c', channel: 'web' },
      agent: { slug: 'a', name: 'A', instructions: 'i', tools: [], max_tokens: 400 },
      channel: 'web',
      policy: { allowedModels: [], tiers: {}, deniedTools: [], maxStepsPerTurn: 4 },
    })
    assert.equal(cap, 400)
    assert.equal(rt.outputCap({ max_tokens: 32 }), undefined)
    assert.equal(rt.outputCap({}), undefined)
    assert.match(validateSpec({ name: 'x', agents: [{ slug: 'a', name: 'A', max_tokens: 10 }] }).join('\n'), /max_tokens/)
  } finally { await close() }
})

test('spec: agent and site themes are shape-checked', () => {
  const bad = validateSpec({ name: 'x', theme: { accent: 'red', font_url: 'https://evil.example/x.css' }, agents: [{ slug: 'a', name: 'A', theme: { color: 'blue', avatar: 'javascript:alert(1)' } }] })
  assert.equal(bad.length, 4)
  assert.deepEqual(validateSpec({ name: 'x', agents: [{ slug: 'a', name: 'A', theme: { color: '#112233', avatar: '🙂', display_name: 'Ana' } }] }), [])
})

test('brand: visible text drops scripts and styles', () => {
  assert.equal(visibleText('<p>Oi</p><script>x()</script><style>.a{}</style><p>tudo bem</p>'), 'Oi\ntudo bem')
})

test('brand: entities decode once, and only a Google Fonts address names the font', async () => {
  assert.equal(visibleText('<p>&amp;lt;b&amp;gt; &lt;i&gt; &#x41;&#66; &#99999999999;</p>'), '&lt;b&gt; <i> AB &#99999999999;')
  const html = `<!doctype html><html><head><title>Loja</title>
    <link href="https://evil.example/x?fonts.googleapis.com/css2?family=Evil" rel="stylesheet">
    <link href="https://fonts.googleapis.com/css2?family=Nunito:wght@400" rel="stylesheet">
    </head><body><main><h1>Loja</h1><p>${'Texto da loja. '.repeat(20)}</p></main></body></html>`
  const deps = { resolve: async () => ['93.184.216.34'], fetch: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }) }
  const b = await extractBrand('loja.example', { policy: { allowPrivateUrls: false }, deps })
  assert.equal(b.theme.font_family, 'Nunito')
})

test('runtime: failover false never routes to a model that is not usable (not allowed, or its provider off)', () => {
  const catalog = loadCatalog({ env: { DEEPSEEK_API_KEY: 'x' } })   // OpenAI has no key: gpt-5.5 is unusable
  const rt = new TurnRuntime({}, {}, {}, { llmMode: 'online', catalog })
  const policy = effectivePolicy({ allowedModels: ['gpt-5.5'], tiers: { small: 'gpt-5.5', large: 'gpt-5.5' } })
  const r = rt.modelFor({ model: 'gpt-5.5', failover: false, tier: 'small' }, policy)
  assert.notEqual(r.catalogId, 'gpt-5.5', 'an unusable pin is never routed')
  assert.notEqual(r.provider, 'openai')
  const outside = rt.modelFor({ model: 'deepseek-v4-pro', failover: false, tier: 'small' }, effectivePolicy({ allowedModels: ['deepseek-flash'], tiers: { small: 'deepseek-flash', large: 'deepseek-flash' } }))
  assert.equal(outside.catalogId, 'deepseek-flash', 'a pin outside the allowed models is not routed either')
})
