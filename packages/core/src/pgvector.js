/**
 * Knowledge in Postgres + pgvector — the web-rag-folio pattern: dense cosine
 * (`<=>`) and full-text search (English + Portuguese stemmers over folded
 * text), fused with reciprocal rank fusion in ONE query. Works with any
 * managed Postgres that ships the `vector` extension (Neon / Vercel Postgres,
 * Supabase, RDS, Cloud SQL) and with `pgvector/pgvector` in docker compose.
 *
 * `embedding vector` has no fixed dimension: a client's corpus is small, an
 * exact scan per tenant is milliseconds, and changing the embedding model
 * needs no table rebuild (rows of another dimension are skipped until a
 * reindex). Every query filters by `tenant_id` in the SQL.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import { chunkText, contentHash, fold, searchTerms } from './ingest.js'
import { pgPoolFromEnv } from './db.js'

const RRF_K = 60

const DDL = `
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS press_kb_collections (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  chunk_size INT NOT NULL DEFAULT 900,
  chunk_overlap INT NOT NULL DEFAULT 120,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);
CREATE TABLE IF NOT EXISTS press_kb_docs (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  collection_id UUID NOT NULL REFERENCES press_kb_collections(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  url TEXT,
  content_hash TEXT NOT NULL,
  embed_model TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS press_kb_docs_tenant ON press_kb_docs (tenant_id, collection_id);
CREATE TABLE IF NOT EXISTS press_kb_chunks (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  collection_id UUID NOT NULL,
  doc_id UUID NOT NULL REFERENCES press_kb_docs(id) ON DELETE CASCADE,
  ix INT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  embedding vector,
  search_text TEXT NOT NULL DEFAULT '',
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', search_text) || to_tsvector('portuguese', search_text)) STORED
);
CREATE INDEX IF NOT EXISTS press_kb_chunks_tenant ON press_kb_chunks (tenant_id, collection_id);
CREATE INDEX IF NOT EXISTS press_kb_chunks_doc ON press_kb_chunks (doc_id);
CREATE INDEX IF NOT EXISTS press_kb_chunks_tsv ON press_kb_chunks USING GIN (tsv);
`

/** pgvector text literal. */
export const vec = v => `[${v.map(x => Number(x).toPrecision(7)).join(',')}]`

/** OR of the folded content words, so any term can match (recall over precision). */
export function tsquery(text) {
  const terms = searchTerms(text).map(t => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  return terms.length ? terms.join(' | ') : null
}

/** Folded title + body, punctuation as spaces: 'php-sdk' and 'v1.2' become matchable words. */
const searchText = (title, body) => fold(`${title} ${body}`).replace(/[^\p{L}\p{N}\s]+/gu, ' ')

// One query: the dense list and the lexical list, each capped at `k`, fused by RRF.
const HYBRID = `
WITH dense AS (
  SELECT id, row_number() OVER (ORDER BY embedding <=> $1::vector) AS r
  FROM press_kb_chunks
  WHERE tenant_id = $2 AND ($3::uuid[] IS NULL OR collection_id = ANY($3))
    AND embedding IS NOT NULL AND vector_dims(embedding) = $6
  ORDER BY embedding <=> $1::vector LIMIT $4
), lex AS (
  SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS r
  FROM press_kb_chunks, (SELECT to_tsquery('english', coalesce($5, '')) || to_tsquery('portuguese', coalesce($5, ''))) AS t(q)
  WHERE $5::text IS NOT NULL AND tenant_id = $2 AND ($3::uuid[] IS NULL OR collection_id = ANY($3)) AND tsv @@ q
  ORDER BY ts_rank_cd(tsv, q) DESC LIMIT $4
)
SELECT c.doc_id, c.title, c.body, c.collection_id, d.url,
       coalesce(1.0 / (${RRF_K} + dense.r), 0) + coalesce(1.0 / (${RRF_K} + lex.r), 0) AS rrf,
       dense.r AS dense_rank, lex.r AS lex_rank
FROM dense FULL OUTER JOIN lex ON dense.id = lex.id
JOIN press_kb_chunks c ON c.id = coalesce(dense.id, lex.id)
JOIN press_kb_docs d ON d.id = c.doc_id
WHERE c.tenant_id = $2
ORDER BY rrf DESC LIMIT $4`

const LEXICAL = `
SELECT c.doc_id, c.title, c.body, c.collection_id, d.url, ts_rank_cd(c.tsv, t.q) AS rrf
FROM press_kb_chunks c JOIN press_kb_docs d ON d.id = c.doc_id,
     (SELECT to_tsquery('english', $3) || to_tsquery('portuguese', $3)) AS t(q)
WHERE c.tenant_id = $1 AND ($2::uuid[] IS NULL OR c.collection_id = ANY($2)) AND c.tsv @@ t.q
ORDER BY rrf DESC LIMIT $4`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class PgKnowledgeBackend {
  /**
   * @param {{ pool: import('pg').Pool, embedder?: import('./embeddings.js').ApiEmbedder, logger?: any }} o
   */
  constructor({ pool, embedder, logger }) {
    this.kind = 'pgvector'
    this.pool = pool
    this.embedder = embedder
    this.logger = logger
    this.ready = undefined
  }

  /** Connect lazily and create the tables once. */
  async init() {
    this.ready ??= this.pool.query(DDL).catch(e => { this.ready = undefined; throw e })
    await this.ready
  }

  async q(sql, params) { await this.init(); return (await this.pool.query(sql, params)).rows }

  #col = r => r && { id: r.id, slug: r.slug, name: r.name, description: r.description, chunkSize: r.chunk_size, chunkOverlap: r.chunk_overlap, createdAt: r.created_at, docs: Number(r.docs ?? 0), chars: Number(r.chars ?? 0) }

  async listCollections(tenantId) {
    return (await this.q(`SELECT c.*, (SELECT count(*) FROM press_kb_docs d WHERE d.collection_id = c.id) AS docs,
      (SELECT coalesce(sum(length(text)), 0) FROM press_kb_docs d WHERE d.collection_id = c.id) AS chars
      FROM press_kb_collections c WHERE c.tenant_id = $1 ORDER BY c.created_at, c.slug`, [tenantId])).map(this.#col)
  }

  async getCollection(tenantId, idOrSlug) {
    const byId = UUID.test(String(idOrSlug))
    const [r] = await this.q(`SELECT * FROM press_kb_collections WHERE tenant_id = $1 AND ${byId ? 'id = $2::uuid' : 'slug = $2'}`, [tenantId, String(idOrSlug)])
    return this.#col(r)
  }

  async upsertCollection(tenantId, { slug, name, description = '', chunkSize = 900, chunkOverlap = 120 }) {
    const [r] = await this.q(`INSERT INTO press_kb_collections (id, tenant_id, slug, name, description, chunk_size, chunk_overlap)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
        chunk_size = EXCLUDED.chunk_size, chunk_overlap = EXCLUDED.chunk_overlap RETURNING *`,
    [randomUUID(), tenantId, slug, name ?? slug, description ?? '', chunkSize, chunkOverlap])
    return this.#col(r)
  }

  async defaultCollection(tenantId) {
    return (await this.getCollection(tenantId, 'geral')) ?? this.upsertCollection(tenantId, { slug: 'geral', name: 'Geral', description: 'Base de conhecimento principal' })
  }

  async deleteCollection(tenantId, id) {
    await this.q('DELETE FROM press_kb_chunks WHERE tenant_id = $1 AND collection_id = $2::uuid', [tenantId, id])
    await this.q('DELETE FROM press_kb_collections WHERE tenant_id = $1 AND id = $2::uuid', [tenantId, id])
  }

  async listDocs(tenantId, { collectionId } = {}) {
    const rows = await this.q(`SELECT id, title, tags, source, url, collection_id, length(text) AS size, updated_at, embed_model
      FROM press_kb_docs WHERE tenant_id = $1 AND ($2::uuid IS NULL OR collection_id = $2::uuid) ORDER BY title`, [tenantId, collectionId ?? null])
    return rows.map(r => ({ id: r.id, title: r.title, tags: r.tags, source: r.source, url: r.url, collectionId: r.collection_id, size: Number(r.size), updated_at: r.updated_at?.toISOString?.() ?? r.updated_at, embedModel: r.embed_model }))
  }

  async getDoc(tenantId, id) {
    if (!UUID.test(String(id))) return undefined
    const [r] = await this.q('SELECT * FROM press_kb_docs WHERE tenant_id = $1 AND id = $2::uuid', [tenantId, id])
    return r && { id: r.id, title: r.title, text: r.text, tags: r.tags, collectionId: r.collection_id, source: r.source, url: r.url, embedModel: r.embed_model }
  }

  /**
   * Write a document and its chunks. Unchanged text with the current
   * embedding model costs nothing; otherwise the chunks are re-embedded in
   * batches (embedding failures degrade to lexical-only chunks, logged).
   */
  async upsertDoc(tenantId, { id, title, text, tags = [], collectionId, source = 'manual', url = null }) {
    const existing = id ? await this.getDoc(tenantId, id) : undefined
    const col = (collectionId && await this.getCollection(tenantId, collectionId))
      || (existing && await this.getCollection(tenantId, existing.collectionId))
      || await this.defaultCollection(tenantId)
    const docId = existing?.id ?? (id && UUID.test(id) ? id : randomUUID())
    const hash = contentHash(`${col.chunkSize}|${col.chunkOverlap}|${title}\n${text}`)
    const model = this.embedder?.id ?? null
    const [cur] = await this.q('SELECT content_hash, embed_model, collection_id FROM press_kb_docs WHERE id = $1::uuid AND tenant_id = $2', [docId, tenantId])
    await this.q(`INSERT INTO press_kb_docs (id, tenant_id, collection_id, title, text, tags, source, url, content_hash, embed_model)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (id) DO UPDATE SET collection_id = EXCLUDED.collection_id, title = EXCLUDED.title, text = EXCLUDED.text, tags = EXCLUDED.tags,
        source = EXCLUDED.source, url = EXCLUDED.url, content_hash = EXCLUDED.content_hash, embed_model = EXCLUDED.embed_model, updated_at = now()
      WHERE press_kb_docs.tenant_id = EXCLUDED.tenant_id`,
    [docId, tenantId, col.id, title, text, JSON.stringify(tags), source, url, hash, model])
    if (cur && cur.content_hash === hash && cur.embed_model === model && cur.collection_id === col.id) return docId
    await this.#writeChunks(tenantId, col, docId, title, text)
    return docId
  }

  async #writeChunks(tenantId, col, docId, title, text) {
    const chunks = chunkText(text, { size: col.chunkSize, overlap: col.chunkOverlap })
    let vectors = []
    if (this.embedder && chunks.length) {
      try { vectors = await this.embedder.embedDocuments(chunks.map(c => `${title}\n${c}`)) } catch (e) {
        this.logger?.warn?.('press: embedding failed for doc %s (lexical only until reindex): %s', docId, e?.message ?? e)
        await this.q('UPDATE press_kb_docs SET embed_model = NULL WHERE id = $1::uuid', [docId])
      }
    }
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM press_kb_chunks WHERE doc_id = $1::uuid AND tenant_id = $2', [docId, tenantId])
      for (let i = 0; i < chunks.length; i++) {
        await client.query(`INSERT INTO press_kb_chunks (id, tenant_id, collection_id, doc_id, ix, title, body, embedding, search_text)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector, $9)`,
        [randomUUID(), tenantId, col.id, docId, i, title, chunks[i], vectors[i] ? vec(vectors[i]) : null, searchText(title, chunks[i])])
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally { client.release() }
  }

  async deleteDoc(tenantId, id) {
    if (!UUID.test(String(id))) return
    await this.q('DELETE FROM press_kb_docs WHERE tenant_id = $1 AND id = $2::uuid', [tenantId, id])
  }

  async deleteTenant(tenantId) {
    await this.q('DELETE FROM press_kb_chunks WHERE tenant_id = $1', [tenantId])
    await this.q('DELETE FROM press_kb_docs WHERE tenant_id = $1', [tenantId])
    await this.q('DELETE FROM press_kb_collections WHERE tenant_id = $1', [tenantId])
  }

  /** Re-embed every document whose vectors are missing or from another model. */
  async reindex(tenantId, { force = false } = {}) {
    const model = this.embedder?.id ?? null
    const docs = await this.q(`SELECT d.id, d.title, d.text, d.collection_id FROM press_kb_docs d
      WHERE d.tenant_id = $1 AND ($2 OR d.embed_model IS DISTINCT FROM $3)`, [tenantId, force, model])
    for (const d of docs) {
      const col = await this.getCollection(tenantId, d.collection_id)
      await this.q('UPDATE press_kb_docs SET embed_model = $2 WHERE id = $1::uuid', [d.id, model])
      await this.#writeChunks(tenantId, col, d.id, d.title, d.text)
    }
    return { reindexed: docs.length, model }
  }

  /** Hybrid when an embedder is configured, lexical otherwise. */
  async search(tenantId, query, k = 4, { collectionIds } = {}) {
    if (collectionIds && collectionIds.length === 0) return []
    const ids = collectionIds?.filter(x => UUID.test(x)) ?? null
    const tq = tsquery(query)
    let rows
    if (this.embedder) {
      let qv
      try { qv = await this.embedder.embedQuery(String(query).slice(0, 2000)) } catch (e) {
        this.logger?.warn?.('press: query embedding failed, lexical only: %s', e?.message ?? e)
      }
      if (qv) rows = await this.q(HYBRID, [vec(qv), tenantId, ids, k, tq, qv.length])
    }
    if (!rows) rows = tq ? await this.q(LEXICAL, [tenantId, ids, tq, k]) : []
    return rows.map(r => ({
      docId: r.doc_id, title: r.title, text: r.body, url: r.url ?? undefined, collectionId: r.collection_id,
      score: Math.round(Number(r.rrf) * 10000) / 10000,
      ...(r.dense_rank !== undefined ? { match: r.dense_rank && r.lex_rank ? 'hybrid' : r.dense_rank ? 'semantic' : 'lexical' } : { match: 'lexical' }),
    }))
  }

  async stats(tenantId) {
    const [r] = await this.q(`SELECT count(*) AS chunks, count(embedding) AS embedded FROM press_kb_chunks WHERE tenant_id = $1`, [tenantId])
    return { chunks: Number(r.chunks), embedded: Number(r.embedded) }
  }

  async ping() { await this.q('SELECT 1'); return true }

  /** The pool is shared (db.js); closing it is the process's job, not this backend's. */
  async close() {}
}

/** @returns {Promise<PgKnowledgeBackend | undefined>} */
export async function pgBackendFromEnv({ env = process.env, embedder, logger } = {}) {
  const pool = await pgPoolFromEnv({ env, logger })
  return pool ? new PgKnowledgeBackend({ pool, embedder, logger }) : undefined
}
