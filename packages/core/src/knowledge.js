/**
 * The knowledge service: ONE entry point for everything retrieval.
 *
 *   own collections   Postgres + pgvector (hybrid dense + full-text, RRF)
 *   connectors        plugins that declare a `retriever` (Vertex AI Search,
 *                     Azure AI Search, Bedrock Knowledge Bases, Elasticsearch,
 *                     Pinecone, OpenAI vector stores, any HTTP retriever)
 *
 * An agent's `sources` (spec.agents[].sources) picks what it searches:
 * collection slugs and `plugin:<id>`; absent means "everything enabled".
 * Results from every source are fused with reciprocal rank fusion, so no
 * source's score scale has to be comparable with another's.
 *
 * @module
 */

import { BINARY_TYPES, extOf, extractBinary, fetchPages, fileToText, rrfFuse } from './ingest.js'
import { guardedFetch } from './plugins.js'
import { checkRetrieval, labelCandidates } from './retrieval.js'

export const COLLECTION_SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/
const CONNECTOR_TIMEOUT_MS = 8_000

const BACKEND_METHODS = ['init', 'listCollections', 'getCollection', 'upsertCollection', 'defaultCollection', 'deleteCollection', 'listDocs', 'getDoc', 'upsertDoc', 'deleteDoc', 'deleteTenant', 'reindex', 'search', 'corpus', 'stats', 'ping', 'close']

/**
 * A backend whose connection is still being opened (the pg driver loads
 * asynchronously while the host row applies synchronously). Every call waits
 * for it, so nothing is ever written to the wrong store; a failed connection
 * makes every call fail with that error instead of silently using another store.
 */
export function deferredBackend(promise, { kind, embedder }) {
  const out = { kind, embedder }
  for (const m of BACKEND_METHODS) out[m] = async (...args) => (await promise)[m](...args)
  return out
}

export class KnowledgeService {
  /**
   * @param {{ store: import('./pgstore.js').PgStore, registry: import('./plugins.js').PluginRegistry, backend: any, logger?: any }} o
   */
  constructor({ store, registry, backend, logger }) {
    this.store = store
    this.registry = registry
    if (!backend) throw new Error('KnowledgeService needs a backend (PgKnowledgeBackend): there is no default store')
    this.backend = backend
    this.logger = logger
  }

  get kind() { return this.backend.kind }

  // ── collections and documents ───────────────────────────────────────────
  listCollections(tenantId) { return this.backend.listCollections(tenantId) }
  getCollection(tenantId, idOrSlug) { return this.backend.getCollection(tenantId, idOrSlug) }
  defaultCollection(tenantId) { return this.backend.defaultCollection(tenantId) }

  async saveCollection(tenantId, { slug, name, description, chunkSize, chunkOverlap }) {
    const s = String(slug ?? '').trim().toLowerCase()
    if (!COLLECTION_SLUG.test(s)) throw new Error('identificador da coleção: letras minúsculas, números e hífen (até 41)')
    const cur = await this.backend.getCollection(tenantId, s)
    const size = chunkSize === undefined ? cur?.chunkSize ?? 900 : Number(chunkSize)
    const overlap = chunkOverlap === undefined ? cur?.chunkOverlap ?? 120 : Number(chunkOverlap)
    if (!Number.isInteger(size) || size < 200 || size > 4000) throw new Error('tamanho do trecho: inteiro entre 200 e 4000 caracteres')
    if (!Number.isInteger(overlap) || overlap < 0 || overlap > size / 2) throw new Error('sobreposição: inteiro entre 0 e metade do trecho')
    const col = await this.backend.upsertCollection(tenantId, {
      slug: s, name: String(name ?? cur?.name ?? s).slice(0, 120), description: String(description ?? cur?.description ?? '').slice(0, 1000), chunkSize: size, chunkOverlap: overlap,
    })
    // New chunking applies to existing documents too.
    if (cur && (cur.chunkSize !== size || cur.chunkOverlap !== overlap)) {
      for (const d of await this.backend.listDocs(tenantId, { collectionId: col.id })) {
        const full = await this.backend.getDoc(tenantId, d.id)
        await this.backend.upsertDoc(tenantId, { ...full, id: d.id, collectionId: col.id })
      }
    }
    return col
  }

  async deleteCollection(tenantId, idOrSlug) {
    const col = await this.backend.getCollection(tenantId, idOrSlug)
    if (!col) throw new Error('coleção não encontrada')
    await this.backend.deleteCollection(tenantId, col.id)
    return col
  }

  listDocs(tenantId, opts) { return this.backend.listDocs(tenantId, opts) }
  getDoc(tenantId, id) { return this.backend.getDoc(tenantId, id) }
  deleteDoc(tenantId, id) { return this.backend.deleteDoc(tenantId, id) }
  deleteTenant(tenantId) { return this.backend.deleteTenant(tenantId) }
  reindex(tenantId, opts) { return this.backend.reindex(tenantId, opts) }

  /** Resolve a collection reference (id or slug); undefined → the default one. */
  async #collection(tenantId, ref) {
    if (ref === undefined || ref === null || ref === '') return this.backend.defaultCollection(tenantId)
    const col = await this.backend.getCollection(tenantId, ref)
    if (!col) throw new Error(`coleção não encontrada: ${ref}`)
    return col
  }

  async saveDoc(tenantId, { id, collection, title, text, tags = [], source = 'manual', url = null }) {
    const t = String(title ?? '').trim().slice(0, 300)
    const body = String(text ?? '')
    if (!t || !body.trim()) throw new Error('título e texto são obrigatórios')
    if (body.length > 400_000) throw new Error('documento acima de 400 mil caracteres; divida em partes')
    const col = await this.#collection(tenantId, collection)
    const docId = await this.backend.upsertDoc(tenantId, { id, collectionId: col.id, title: t, text: body, tags: Array.isArray(tags) ? tags.map(String).slice(0, 20) : [], source, url })
    return { id: docId, collection: col.slug }
  }

  /**
   * Import a public page (and optionally same-site pages it links to). A page
   * imported before (same URL in the collection) is updated in place.
   */
  async importUrl(tenantId, { collection, url, maxPages = 1 }, { policy, signal } = {}) {
    let start
    try { start = new URL(String(url ?? '').trim()) } catch { throw new Error('endereço inválido') }
    if (!['http:', 'https:'].includes(start.protocol)) throw new Error('só endereços http(s)')
    const col = await this.#collection(tenantId, collection)
    const fetchFn = (u, init) => guardedFetch(u, init, { permissions: ['network:*'], policy, signal })
    const { pages, skipped } = await fetchPages(start.href, { maxPages, fetchFn, signal })
    const byUrl = new Map((await this.backend.listDocs(tenantId, { collectionId: col.id })).filter(d => d.url).map(d => [d.url, d.id]))
    const saved = []
    for (const p of pages) {
      const r = await this.saveDoc(tenantId, { id: byUrl.get(p.url), collection: col.id, title: p.title || p.url, text: p.text, source: 'url', url: p.url })
      saved.push({ id: r.id, title: p.title, url: p.url, chars: p.text.length, updated: byUrl.has(p.url) })
    }
    return { collection: col.slug, saved, skipped }
  }

  /** Import an uploaded file (txt, md, csv, json, html, pdf, docx). `content` is text or base64 (`encoding: 'base64'`, required for pdf/docx). */
  async importFile(tenantId, { collection, filename, content, encoding }) {
    const bytes = encoding === 'base64' ? Buffer.from(String(content ?? ''), 'base64') : undefined
    const { title, text } = BINARY_TYPES.includes(extOf(filename))
      ? await extractBinary(filename, bytes ?? Buffer.from(String(content ?? ''), 'latin1'))
      : fileToText(filename, bytes ? bytes.toString('utf8') : String(content ?? ''))
    if (!text.trim()) throw new Error('o arquivo não tem texto')
    return this.saveDoc(tenantId, { collection, title, text, source: 'file' })
  }

  // ── sources and search ──────────────────────────────────────────────────

  /** Connector plugins enabled for this client. */
  connectors(tenant) {
    return this.registry.enabledPlugins(tenant).filter(p => typeof p.retriever?.search === 'function')
  }

  /**
   * What an agent searches. `sources` entries: a collection slug, `plugin:<id>`,
   * `collections:*`, `plugins:*` or `*`. Undefined/empty → everything enabled.
   */
  async resolveSources(tenant, sources) {
    const cols = await this.backend.listCollections(tenant.id)
    const conns = this.connectors(tenant)
    const list = Array.isArray(sources) && sources.length ? sources.map(String) : ['*']
    const all = list.includes('*')
    const collections = all || list.includes('collections:*') ? cols : cols.filter(c => list.includes(c.slug))
    const plugins = all || list.includes('plugins:*') ? conns : conns.filter(p => list.includes(`plugin:${p.id}`))
    return { collections, plugins }
  }

  /**
   * Search an agent's sources. Never throws for a failing connector: its
   * error is returned next to the other sources' hits.
   * @param {object} tenant
   * @param {string} query
   * @param {{ k?: number, sources?: string[], binding?: object, signal?: AbortSignal }} [o]
   * @returns {Promise<{ hits: object[], errors: { source: string, error: string }[], searched: string[] }>}
   */
  async search(tenant, query, { k = 4, sources, binding, signal } = {}) {
    k = Math.min(Math.max(1, k | 0), 10)
    const q = String(query ?? '').slice(0, 1000)
    const { collections, plugins } = await this.resolveSources(tenant, sources)
    const labels = new Map(collections.map(c => [c.id, c.slug]))
    const lists = []
    const errors = []
    const searched = []
    const jobs = []
    if (collections.length) {
      searched.push(...collections.map(c => c.slug))
      jobs.push(this.backend.search(tenant.id, q, k, { collectionIds: collections.map(c => c.id) })
        .then(hits => lists.push(hits.map(h => ({ ...h, source: labels.get(h.collectionId) ?? 'conhecimento' }))))
        .catch(e => { errors.push({ source: 'coleções', error: String(e?.message ?? e).slice(0, 300) }) }))
    }
    for (const p of plugins) {
      searched.push(`plugin:${p.id}`)
      const ctx = this.registry.toolContext(p, { tenantId: tenant.id, agentSlug: binding?.agentSlug, conversationId: binding?.conversationId, spec: binding?.spec }, signal)
      const timeout = AbortSignal.timeout(CONNECTOR_TIMEOUT_MS)
      ctx.signal = signal ? AbortSignal.any([signal, timeout]) : timeout
      jobs.push(Promise.race([
        Promise.resolve().then(() => p.retriever.search(q, { k }, ctx)),
        new Promise((_r, rej) => timeout.addEventListener('abort', () => rej(new Error('tempo esgotado')), { once: true })),
      ]).then(hits => {
        if (!Array.isArray(hits)) throw new Error('o conector não devolveu uma lista')
        lists.push(hits.slice(0, k).filter(h => h && (h.text || h.title)).map((h, i) => ({
          docId: `${p.id}:${h.id ?? h.url ?? i}`, title: String(h.title ?? '').slice(0, 300), text: String(h.text ?? '').slice(0, 4000),
          url: h.url ? String(h.url) : undefined, docUri: h.url ? String(h.url) : h.id !== undefined ? `${p.id}:${h.id}` : undefined,
          score: typeof h.score === 'number' ? h.score : undefined, source: p.retriever.label ?? p.name, match: 'external',
        })))
      }).catch(e => { errors.push({ source: p.retriever.label ?? p.name, error: String(e?.message ?? e).replace(/^egress bloqueado: /, '').slice(0, 300) }) }))
    }
    await Promise.all(jobs)
    if (lists.length <= 1) return { hits: (lists[0] ?? []).slice(0, k), errors, searched }
    const key = h => `${h.source}|${h.docId}|${h.text.slice(0, 80)}`
    const byKey = new Map(lists.flat().map(h => [key(h), h]))
    const fused = rrfFuse(lists.map(l => l.map(key)))
    const hits = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([id, s]) => ({ ...byKey.get(id), rrf: Math.round(s * 10000) / 10000 }))
    return { hits, errors, searched }
  }

  // ── retrieval evals (retrieval.js) ──────────────────────────────────────

  /**
   * The live corpus of a client's collections, in the retrieval-eval format.
   * @param {string} tenantId
   * @param {{ collections?: string[] }} [o] slugs or ids; omitted → every collection
   */
  async corpus(tenantId, { collections } = {}) {
    let ids
    if (collections?.length) ids = (await Promise.all(collections.map(c => this.backend.getCollection(tenantId, c)))).filter(Boolean).map(c => c.id)
    return this.backend.corpus(tenantId, { collectionIds: ids })
  }

  /** A `{ search(query, k) }` over the same sources an agent searches. */
  retriever(tenant, { sources } = {}) {
    return { search: async (query, k) => (await this.search(tenant, query, { k, sources })).hits }
  }

  /**
   * Check a judgment set against this client: drift of every label first, then
   * the retrieval score and gates. See `checkRetrieval` in retrieval.js.
   * @param {object} tenant
   * @param {{ judgments: any[], sources?: string[], collections?: string[], k?: number, gates?: string[], baseline?: any, fix?: boolean, maxDrift?: number, score?: boolean }} o
   */
  async checkRetrieval(tenant, { judgments, sources, collections, score = true, ...rest }) {
    const corpus = await this.corpus(tenant.id, { collections: collections ?? sources?.filter(s => !String(s).startsWith('plugin:')) })
    return checkRetrieval({ judgments, corpus, retriever: score ? this.retriever(tenant, { sources }) : undefined, ...rest })
  }

  /** Judgment candidates for people to label (`relevance: 0` until they set it). */
  async labelCandidates(tenant, queries, { sources, k = 5, labeledBy } = {}) {
    const corpus = await this.corpus(tenant.id)
    return labelCandidates(this.retriever(tenant, { sources }), queries, { k, labeledBy, corpus, fingerprint: corpus.corpus_fingerprint ?? undefined })
  }

  /** The `sources` of an agent in a spec. */
  static agentSources(spec, agentSlug) {
    const a = (spec?.agents ?? []).find(x => x.slug === agentSlug)
    return Array.isArray(a?.sources) ? a.sources : undefined
  }

  async status(tenant) {
    const [collections, stats] = await Promise.all([this.backend.listCollections(tenant.id), this.backend.stats(tenant.id).catch(() => ({ chunks: 0, embedded: 0 }))])
    return {
      backend: this.backend.kind,
      embeddings: this.backend.embedder ? { model: this.backend.embedder.id, builtIn: !!this.backend.embedder.builtIn, state: this.backend.embedder.state ?? 'ready', error: this.backend.embedder.error } : null,
      collections, stats,
      connectors: this.registry.catalog().filter(p => p.retriever).map(p => ({ id: p.id, name: p.name, label: p.retriever.label, enabled: this.registry.isEnabled(tenant, p.id) })),
    }
  }
}
