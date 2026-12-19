// RAG: chunking, extraction, fusion, sources per agent, connectors, the assistant's tools, HTTP routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createVerify } from 'node:crypto'
import { PluginRegistry } from '../packages/core/src/plugins.js'
import { KnowledgeService } from '../packages/core/src/knowledge.js'
import { KnowledgeAssistant } from '../packages/core/src/assistant.js'
import { readFileSync } from 'node:fs'
import { chunkText, extractBinary, fileToText, htmlToText, fetchPages, parseCsv, rrfFuse } from '../packages/core/src/ingest.js'
import { factForModel } from '../plugins/knowledge/index.js'
import { ApiEmbedder, LocalEmbedder, embedderFromEnv } from '../packages/core/src/embeddings.js'
import { signAwsRequest, googleAccessToken, getPath } from '../packages/core/src/connectors.js'
import { validateSpec } from '../packages/core/src/blueprints.js'
import { tsquery } from '../packages/core/src/pgvector.js'
import { fakeCtx, startApp, testStore } from './helpers.mjs'
import vertex, { vertexRequest, vertexHits } from '../plugins/vertex_ai_search/index.js'
import { azureRequest, azureHits } from '../plugins/azure_ai_search/index.js'
import { bedrockRequest, bedrockHits } from '../plugins/bedrock_knowledge_base/index.js'
import { esRequest, esHits } from '../plugins/elasticsearch/index.js'
import { pineconeRequest, pineconeHits } from '../plugins/pinecone/index.js'
import { fillTemplate, httpHits } from '../plugins/rag_http/index.js'
import knowledgePlugin from '../plugins/knowledge/index.js'

const tenantIn = (s, slug = 'acme') => s.createTenant({ slug, name: slug, spec: { name: slug, agents: [{ slug: 'a', name: 'A' }, { slug: 'b', name: 'B', sources: ['precos'] }] } })

test('chunking: size bound, overlap, heading carried into a chunk read alone', () => {
  const text = `# Horários\n\n${'Abrimos de segunda a sexta das 9h às 18h. '.repeat(30)}\n\n## Sábado\n\n${'No sábado abrimos das 9h às 13h. '.repeat(30)}`
  const chunks = chunkText(text, { size: 400, overlap: 80 })
  assert.ok(chunks.length > 3)
  for (const c of chunks) assert.ok(c.length <= 400 + 80 + 40, `chunk too big: ${c.length}`)
  assert.ok(chunks.some(c => c.startsWith('## Sábado') || c.includes('Sábado')), 'the heading travels with its text')
  assert.deepEqual(chunkText(''), [])
})

test('extraction: html, csv rows as self-contained blocks, json, unsupported types', () => {
  const h = htmlToText('<html><head><title>FAQ &amp; Preços</title><script>evil()</script></head><body><nav>menu</nav><h2>Entrega</h2><p>Grátis acima de R$ 200.</p><ul><li>SP</li><li>RJ</li></ul><a href="/b">b</a></body></html>', 'https://x.com/a/')
  assert.equal(h.title, 'FAQ & Preços')
  assert.match(h.text, /## Entrega/)
  assert.doesNotMatch(h.text, /evil|menu/)
  assert.deepEqual(h.links, ['https://x.com/b'])
  assert.deepEqual(parseCsv('a;b\n"x;1";"di""z"\n'), [['a', 'b'], ['x;1', 'di"z']])
  const csv = fileToText('produtos.csv', 'Produto,Preço\nCamiseta,R$ 50\nBoné,R$ 30\n')
  assert.equal(csv.text, 'Produto: Camiseta\nPreço: R$ 50\n\nProduto: Boné\nPreço: R$ 30')
  assert.match(fileToText('x.json', '[{"a":{"b":1}}]').text, /a\.b: 1/)
  assert.throws(() => fileToText('contrato.pdf', '%PDF'), /não suportado/)
})

/** A one-page PDF with a real text layer, built by hand (xref offsets computed). */
function tinyPdf(line) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = `BT /F1 12 Tf 10 50 Td (${line}) Tj ET`
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'
  const offs = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

test('extraction: PDF and Word files become text', async () => {
  const pdf = await extractBinary('Frete.pdf', tinyPdf('Frete gratis acima de 200 reais'))
  assert.equal(pdf.title, 'Frete')
  assert.match(pdf.text, /Frete gratis acima de 200 reais/)
  await assert.rejects(extractBinary('scan.pdf', tinyPdf('')), /escaneado/)
  const docx = await extractBinary('trocas.docx', readFileSync(new URL('./fixtures/trocas.docx', import.meta.url)))
  assert.match(docx.text, /Trocas em ate 30 dias/)
})

test('built-in embedder: default without a key, e5 prefixes, loaded once, query cache, off switch', async () => {
  assert.ok(embedderFromEnv({}) instanceof LocalEmbedder)
  assert.equal(embedderFromEnv({ PRESS_DATA_DIR: '/d' }).cacheDir, '/d/models')
  assert.ok(embedderFromEnv({ EMBED_API_KEY: 'k' }) instanceof ApiEmbedder)
  assert.ok(embedderFromEnv({ EMBED_API_KEY: 'k', EMBED_PROVIDER: 'local' }) instanceof LocalEmbedder)
  assert.equal(embedderFromEnv({ EMBED_PROVIDER: 'off' }), undefined)
  let loads = 0
  const seen = []
  const e = new LocalEmbedder({ load: async () => { loads++; return async texts => { seen.push(...texts); return texts.map(t => [t.length, 1]) } } })
  assert.equal(e.id, 'local:Xenova/multilingual-e5-small')
  assert.equal(e.state, 'idle')
  const docs = await e.embedDocuments(Array.from({ length: 20 }, (_, i) => `doc ${i}`))
  assert.equal(docs.length, 20)
  await e.embedQuery('oi?'); await e.embedQuery('oi?')
  assert.equal(loads, 1)
  assert.equal(e.state, 'ready')
  assert.equal(seen[0], 'passage: doc 0')
  assert.equal(seen.at(-1), 'query: oi?')
  assert.equal(seen.filter(t => t === 'query: oi?').length, 1, 'a repeated question is cached')
  const bad = new LocalEmbedder({ load: async () => { throw new Error('sem rede') } })
  await assert.rejects(bad.embedQuery('x'), /sem rede/)
  assert.equal(bad.state, 'error')
})

test('crawler: same site and section only, redirects re-checked, failures reported', async () => {
  const pages = {
    'https://s.com/docs/': '<title>Início</title><p>' + 'texto da página inicial '.repeat(10) + '</p><a href="/docs/a">a</a><a href="https://evil.com/x">x</a><a href="/blog/z">z</a><a href="/docs/old">old</a>',
    'https://s.com/docs/a': '<title>A</title><p>' + 'conteúdo da página A '.repeat(10) + '</p>',
  }
  const fetchFn = async url => {
    if (url === 'https://s.com/docs/old') return new Response(null, { status: 301, headers: { location: 'https://other.com/' } })
    if (!pages[url]) return new Response('nope', { status: 404 })
    return new Response(pages[url], { headers: { 'content-type': 'text/html' } })
  }
  const r = await fetchPages('https://s.com/docs/', { maxPages: 10, fetchFn })
  assert.deepEqual(r.pages.map(p => p.title), ['Início', 'A'])
  assert.ok(r.skipped.some(s => /outro site/.test(s.reason)))
})

test('rrf fusion and tsquery sanitising', () => {
  const s = rrfFuse([['a', 'b'], ['b', 'c']])
  assert.ok(s.get('b') > s.get('a') && s.get('a') > s.get('c'))
  assert.equal(tsquery("qual o horário de sábado? ' | ! (x)"), 'horario | sabado')
  assert.equal(tsquery('de o a'), null)
})

test('embedder: OpenAI-compatible body, input_type, retry on 429, query memo', async () => {
  const calls = []
  let fail = true
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    if (fail) { fail = false; return new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) }
    const { input } = JSON.parse(init.body)
    return Response.json({ data: input.map((_, i) => ({ index: i, embedding: [i, 1, 0] })).reverse() })
  }
  const e = new ApiEmbedder({ baseURL: 'https://api.x.com/v1/', apiKey: 'k', model: 'm', dim: 3, inputType: true, fetch, sleep: async () => {} })
  assert.deepEqual(await e.embedDocuments(['a', 'b']), [[0, 1, 0], [1, 1, 0]])
  assert.equal(calls[0].url, 'https://api.x.com/v1/embeddings')
  assert.deepEqual(calls[1].body, { model: 'm', input: ['a', 'b'], dimensions: 3, input_type: 'passage' })
  await e.embedQuery('q'); await e.embedQuery('q')
  assert.equal(calls.length, 3, 'the second identical query is served from memory')
  assert.equal(calls[2].body.input_type, 'query')
  assert.equal(e.id, 'm@3')
})

test('AWS SigV4 matches the official get-vanilla test vector', () => {
  const h = signAwsRequest({
    method: 'GET', url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', date: new Date('2015-08-30T12:36:00Z'),
  })
  assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31')
})

test('Google service account: RS256 JWT bearer grant, token cached', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const sa = { client_email: 'bot@p.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }
  let n = 0
  const fetchFn = async (url, init) => {
    n++
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    const jwt = new URLSearchParams(init.body).get('assertion')
    const [h, p, sig] = jwt.split('.')
    assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, sig, 'base64url'))
    assert.equal(JSON.parse(Buffer.from(p, 'base64url')).iss, sa.client_email)
    return Response.json({ access_token: 'ya29.tok', expires_in: 3600 })
  }
  assert.equal(await googleAccessToken(JSON.stringify(sa), { fetchFn }), 'ya29.tok')
  assert.equal(await googleAccessToken(sa, { fetchFn }), 'ya29.tok')
  assert.equal(n, 1)
})

test('connectors: request shapes and response mapping', () => {
  const v = vertexRequest({ project_id: 'p1', location: 'eu', resource_id: 'app_1', content_mode: 'extractive' }, 'frete', 3)
  assert.equal(v.url, 'https://eu-discoveryengine.googleapis.com/v1/projects/p1/locations/eu/collections/default_collection/engines/app_1/servingConfigs/default_search:search')
  assert.equal(v.body.pageSize, 3)
  assert.ok(v.body.contentSearchSpec.extractiveContentSpec)
  assert.throws(() => vertexRequest({ project_id: 'p/../x', resource_id: 'a' }, 'q', 1), /project_id/)
  assert.deepEqual(vertexHits({ results: [{ document: { id: 'd', derivedStructData: { title: 'Frete', link: 'gs://b/f.pdf', snippets: [{ snippet: 'grátis <b>acima</b> de 200' }] } } }] }),
    [{ id: 'd', title: 'Frete', text: 'grátis acima de 200', url: 'gs://b/f.pdf' }])

  const az = azureRequest({ endpoint: 'https://svc.search.windows.net', index: 'kb', mode: 'semantic', semantic_config: 'sc' }, 'q', 2)
  assert.match(az.url, /^https:\/\/svc\.search\.windows\.net\/indexes\/kb\/docs\/search\?api-version=/)
  assert.equal(az.body.queryType, 'semantic')
  assert.equal(azureHits({ value: [{ id: '1', title: 'T', content: 'long', '@search.captions': [{ text: 'cap' }], '@search.rerankerScore': 2.1 }] }, {})[0].text, 'cap')

  const br = bedrockRequest({ region: 'sa-east-1', knowledge_base_id: 'KB123', search_type: 'HYBRID' }, 'q', 4)
  assert.equal(br.url, 'https://bedrock-agent-runtime.sa-east-1.amazonaws.com/knowledgebases/KB123/retrieve')
  assert.equal(br.body.retrievalConfiguration.vectorSearchConfiguration.overrideSearchType, 'HYBRID')
  assert.throws(() => bedrockRequest({ region: 'evil.com/', knowledge_base_id: 'K' }, 'q', 1), /região/)
  assert.equal(bedrockHits({ retrievalResults: [{ content: { text: 'x' }, location: { s3Location: { uri: 's3://b/k' } }, score: 0.5 }] })[0].url, 's3://b/k')

  const es = esRequest({ url: 'https://es.example:9243', index: 'docs' }, 'q', 5)
  assert.equal(es.url, 'https://es.example:9243/docs/_search')
  assert.equal(esHits({ hits: { hits: [{ _id: '1', _score: 3, _source: { title: 'T', content: 'C' }, highlight: { content: ['<em>C</em>'] } }] } }, {})[0].text, 'C')

  assert.throws(() => pineconeRequest({ index_host: 'evil.com' }, 'q', 1), /host/)
  const pc = pineconeRequest({ index_host: 'https://kb-abc.svc.aped-1.pinecone.io/' }, 'q', 2)
  assert.equal(pc.url, 'https://kb-abc.svc.aped-1.pinecone.io/records/namespaces/__default__/search')
  assert.equal(pineconeHits({ result: { hits: [{ _id: 'r', _score: 0.9, fields: { text: 'T' } }] } }, {})[0].text, 'T')

  assert.deepEqual(fillTemplate({ q: '{{query}}', n: '{{k}}', s: 'x {{query}}' }, { query: 'oi', k: 3 }), { q: 'oi', n: 3, s: 'x oi' })
  assert.equal(httpHits({ data: { hits: [{ payload: { text: 'ok' } }] } }, { results_path: 'data.hits', text_field: 'payload.text' })[0].text, 'ok')
  assert.equal(getPath({ a: [{ b: 1 }] }, 'a[0].b'), 1)
  assert.ok(vertex.pressPlugin.retriever)
})

async function setup(tc, { connectors = [] } = {}) {
  const { store, knowledgeBackend, close } = await testStore()
  tc.after(close)
  const ctx = fakeCtx()
  const registry = new PluginRegistry(ctx, store, { binding: () => undefined })
  for (const def of connectors) registry.registerPlugin(def, { source: 'test' })
  registry.registerPlugin(knowledgePlugin.pressPlugin, { source: 'test' })
  const knowledge = new KnowledgeService({ store, registry, backend: knowledgeBackend })
  registry.knowledge = knowledge
  return { store, registry, knowledge, ctx }
}

const fakeConnector = (id, hits, opts = {}) => ({
  id, name: id, description: id, version: '1', permissions: [], defaultEnabled: true,
  retriever: { label: id, async search(q, { k }, ctx) { opts.seen?.push({ q, k, tenant: ctx.tenant.slug }); if (opts.fail) throw new Error('boom'); return hits.slice(0, k) } },
})

test('collections are per client; an agent searches only its sources; connectors are fused', async tc => {
  const seen = []
  const { store, knowledge } = await setup(tc, { connectors: [fakeConnector('ext', [{ title: 'Externo', text: 'frete grátis vindo do índice externo', url: 'https://x' }], { seen }), fakeConnector('broken', [], { fail: true })] })
  const a = await tenantIn(store, 'acme')
  const b = await tenantIn(store, 'beta')
  await knowledge.saveCollection(a.id, { slug: 'precos', name: 'Preços' })
  await knowledge.saveDoc(a.id, { collection: 'precos', title: 'Tabela', text: 'Frete custa R$ 20 para todo o Brasil.' })
  await knowledge.saveDoc(a.id, { title: 'Horário', text: 'Frete sai às 14h. Abrimos às 9h.' })
  await knowledge.saveDoc(b.id, { title: 'Segredo', text: 'frete do cliente beta' })
  assert.deepEqual((await knowledge.listCollections(a.id)).map(c => c.slug).sort(), ['geral', 'precos'])

  const all = await knowledge.search(a, 'frete')
  assert.deepEqual(new Set(all.hits.map(h => h.source)), new Set(['precos', 'geral', 'ext']))
  assert.ok(!all.hits.some(h => /beta/.test(h.text)), 'never another client')
  assert.deepEqual(all.errors, [{ source: 'broken', error: 'boom' }], 'a failing connector is reported, not fatal')
  assert.equal(seen[0].tenant, 'acme', 'the connector runs with the calling client as context')

  const onlyPrices = await knowledge.search(a, 'frete', { sources: KnowledgeService.agentSources(a.draft, 'b') })
  assert.deepEqual(onlyPrices.hits.map(h => h.title), ['Tabela'])
  assert.deepEqual(onlyPrices.searched, ['precos'])
  assert.deepEqual((await knowledge.search(a, 'frete', { sources: ['plugin:ext'] })).hits.map(h => h.source), ['ext'])
  assert.deepEqual((await knowledge.search(a, 'frete', { sources: ['nao-existe'] })).hits, [])
})

test('factForModel keeps the matching sentence when a prefix clip would drop it', () => {
  const intro = 'O estúdio mostra clientes, tema e conversas. '.repeat(12)
  const text = `${intro}O time de implementação cria o plugin da segunda via do boleto.`
  const out = factForModel(text, 160, 'segunda via do boleto')
  assert.ok(out.length <= 160)
  assert.match(out, /time de implementação cria o plugin/)
  assert.doesNotMatch(out, /clientes, tema/)
})

test('knowledge_search drops markdown bold and clips each hit when max_chars is set', async tc => {
  const { store, registry, knowledge } = await setup(tc)
  const t = await tenantIn(store)
  await store.setTenantPlugin(t.id, 'knowledge', { enabled: true, settings: { max_chars: 80, top_k: 2 } })
  await knowledge.saveDoc(t.id, { title: 'Release', text: `**Release canário** com rollback. ${'palavra '.repeat(40)}` })
  const def = registry.get('knowledge')
  const out = await def.tools[0].execute({ query: 'release' }, registry.toolContext(def, { tenantId: t.id, agentSlug: 'a', spec: t.draft }))
  assert.equal(out.hits.length, 1)
  assert.ok(out.hits[0].text.length <= 80)
  assert.doesNotMatch(out.hits[0].text, /\*\*/)
  assert.match(out.hits[0].text, /rollback/)
})

test('the knowledge_search tool honours the calling agent’s sources', async tc => {
  const { store, registry, knowledge } = await setup(tc)
  const t = await tenantIn(store)
  await knowledge.saveCollection(t.id, { slug: 'precos', name: 'Preços' })
  await knowledge.saveDoc(t.id, { collection: 'precos', title: 'Preço', text: 'O corte custa R$ 50.' })
  await knowledge.saveDoc(t.id, { title: 'Outro', text: 'O corte demora 30 minutos.' })
  const def = registry.get('knowledge')
  const run = agentSlug => def.tools[0].execute({ query: 'corte' }, registry.toolContext(def, { tenantId: t.id, agentSlug, spec: t.draft }))
  assert.equal((await run('a')).hits.length, 2)
  assert.deepEqual((await run('b')).hits.map(h => h.title), ['Preço'])
})

test('saveCollection validates, rechunks existing docs, and deleteCollection removes its docs', async tc => {
  const { store, knowledge } = await setup(tc)
  const t = await tenantIn(store)
  await assert.rejects(knowledge.saveCollection(t.id, { slug: 'Bad Slug' }), /identificador/)
  await assert.rejects(knowledge.saveCollection(t.id, { slug: 'x', chunkSize: 100 }), /200 e 4000/)
  await knowledge.saveCollection(t.id, { slug: 'faq', name: 'FAQ', chunkSize: 2000 })
  await knowledge.saveDoc(t.id, { collection: 'faq', title: 'Longo', text: Array.from({ length: 40 }, (_, i) => `Parágrafo ${i} sobre entregas e trocas.`).join('\n\n') })
  const count = async () => (await knowledge.backend.stats(t.id)).chunks
  const before = await count()
  await knowledge.saveCollection(t.id, { slug: 'faq', chunkSize: 300, chunkOverlap: 0 })
  assert.ok(await count() > before, 'smaller chunks after the change')
  await knowledge.deleteCollection(t.id, 'faq')
  assert.equal(await count(), 0)
  assert.equal((await knowledge.listDocs(t.id)).length, 0)
})

test('spec: agents[].sources is validated', () => {
  assert.deepEqual(validateSpec({ name: 'x', agents: [{ slug: 'a', name: 'A', sources: ['faq', 'plugin:vertex_ai_search', '*'] }] }), [])
  assert.match(validateSpec({ name: 'x', agents: [{ slug: 'a', name: 'A', sources: ['DROP TABLE'] }] }).join(), /sources/)
})

test('assistant tools: roster-bound, permission-checked, never touch secrets', async tc => {
  const conn = { ...fakeConnector('ext', []), settings: [{ key: 'index', label: 'Índice', type: 'string' }, { key: 'api_key', label: 'Chave', type: 'secret' }] }
  const { store, registry, knowledge, ctx } = await setup(tc, { connectors: [conn] })
  const t = await tenantIn(store)
  const live = new Map()
  const runtime = { live, byKey: new Map(), binding: sid => live.get(sid), invalidate() {}, killed: () => false }
  const assistant = new KnowledgeAssistant({ ctx, store, registry, runtime, knowledge })
  const tools = Object.fromEntries(assistant.tools().map(x => [x.name, x]))
  const editor = await store.upsertUser({ email: 'ed@acme.com', name: 'Ed' }); await store.setMembership(editor, t.id, 'editor')
  const viewer = await store.upsertUser({ email: 'v@acme.com', name: 'V' }); await store.setMembership(viewer, t.id, 'viewer')
  live.set('as-ed', { kind: 'assistant', tenantId: t.id, userId: editor })
  live.set('as-v', { kind: 'assistant', tenantId: t.id, userId: viewer })
  live.set('cust', { kind: 'customer', tenantId: t.id, agentSlug: 'a' })
  const call = (name, args, sid) => tools[name].execute(args, { agent: { session: { id: sid } } })

  assert.match((await call('kb_overview', {}, 'cust')).error, /só roda no assistente/)
  assert.match((await call('kb_add_text', { title: 'x', text: 'y' }, 'as-v')).error, /knowledge\.edit/)
  assert.equal((await call('kb_save_collection', { slug: 'faq', name: 'FAQ' }, 'as-ed')).ok, true)
  const added = await call('kb_add_text', { collection: 'faq', title: 'Trocas', text: 'Trocas em até 7 dias.' }, 'as-ed')
  assert.equal(added.ok, true)
  assert.equal((await call('kb_add_text', { collection: 'faq', title: 'Trocas', text: 'Trocas em até 30 dias.' }, 'as-ed')).replaced, true)
  assert.match((await call('kb_search', { query: 'trocas' }, 'as-ed')).hits[0].text, /30 dias/)
  assert.match((await call('kb_delete', { id: added.id, confirmed: false }, 'as-ed')).error, /não confirmada/)

  const src = await call('kb_set_agent_sources', { agent: 'a', sources: ['faq', 'plugin:ext'] }, 'as-ed')
  assert.equal(src.ok, true)
  assert.deepEqual(store.getTenant(t.id).draft.agents[0].sources, ['faq', 'plugin:ext'])
  assert.match((await call('kb_set_agent_sources', { agent: 'a', sources: ['inexistente'] }, 'as-ed')).error, /desconhecidas/)

  const cfg = await call('kb_configure_connector', { plugin: 'ext', settings: { index: 'docs', api_key: 'sk-LEAK' } }, 'as-ed')
  assert.deepEqual(cfg.changed, ['index'])
  assert.match(cfg.refused.join(), /api_key \(secreto/)
  assert.equal(store.getTenantPlugin(t.id, 'ext').settings.api_key, undefined, 'a secret typed in the chat is never stored')
  assert.match((await call('kb_configure_connector', { plugin: 'ext', enabled: false }, 'as-ed')).error, /ligar\/desligar/, 'an editor cannot toggle plugins')
  await store.auditQueue
  assert.ok((await store.listAudit(t.id)).some(a => a.action === 'knowledge.create' && a.detail.via === 'assistant'))
})

test('HTTP: collections, upload, search with sources and errors, assistant needs knowledge.edit', async t => {
  const app = await startApp()
  t.after(app.close)
  const r = await app.api('POST', '/tenants/import', { body: { yaml: JSON.stringify({ slug: 'acme', spec: { name: 'Acme', agents: [{ slug: 'a', name: 'A' }] }, collections: [{ slug: 'faq', name: 'FAQ' }], knowledge: [{ title: 'Pix', collection: 'faq', text: 'Aceitamos Pix e cartão.' }] }) } })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  const id = r.data.id
  const st = await app.api('GET', `/tenants/${id}/knowledge/status`)
  assert.equal(st.data.backend, 'pgvector')
  assert.deepEqual(st.data.collections.map(c => [c.slug, c.docs]), [['faq', 1]])
  assert.equal((await app.api('POST', `/tenants/${id}/knowledge/collections`, { body: { slug: 'produtos', name: 'Produtos' } })).status, 200)
  assert.equal((await app.api('POST', `/tenants/${id}/knowledge/collections`, { body: { slug: 'Bad!' } })).status, 400)
  const up = await app.api('POST', `/tenants/${id}/knowledge/upload`, { body: { collection: 'produtos', filename: 'tabela.csv', content: 'Produto,Preço\nCaneca,R$ 40\n' } })
  assert.equal(up.status, 200, JSON.stringify(up.data))
  assert.equal((await app.api('POST', `/tenants/${id}/knowledge/upload`, { body: { filename: 'x.pdf', content: '%PDF' } })).status, 400)
  const s = await app.api('POST', `/tenants/${id}/knowledge/search`, { body: { q: 'caneca preço', sources: ['produtos'] } })
  assert.equal(s.data.hits[0].source, 'produtos')
  assert.deepEqual(s.data.searched, ['produtos'])
  assert.equal((await app.api('GET', `/tenants/${id}/knowledge?collection=faq`)).data.length, 1)
  const exp = await app.api('GET', `/tenants/${id}/export`)
  assert.match(exp.data.yaml, /collections:/)
  assert.match(exp.data.yaml, /collection: produtos/)
  const viewer = await app.api('POST', `/tenants/${id}/members`, { body: { email: 'v@acme.com', role: 'viewer', issueToken: true } })
  assert.equal((await app.api('POST', `/tenants/${id}/assistant`, { token: viewer.data.token, body: { text: 'oi' } })).status, 403)
  assert.equal((await app.api('POST', `/tenants/${id}/knowledge/import-url`, { token: viewer.data.token, body: { url: 'https://x.com' } })).status, 403)
  assert.equal((await app.api('POST', `/tenants/${id}/assistant`, { body: { text: 'oi' } })).status, 503, 'no assistant in a bare test host')
  // Private addresses are refused by the egress check.
  const priv = await app.api('POST', `/tenants/${id}/knowledge/import-url`, { body: { url: 'http://127.0.0.1:1/' } })
  assert.equal(priv.status, 200)
  assert.match(priv.data.skipped[0].reason, /privado/)
})
